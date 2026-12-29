import { Agent } from "@atproto/api";
import {
  OAuthCallbackError,
  OAuthResolverError,
  TokenInvalidError,
  TokenRefreshError,
  TokenRevokedError,
  type OAuthSession,
} from "@atproto/oauth-client-node";
import {
  defineErrorCodes,
  type AuthContext,
  type BetterAuthPlugin,
  type GenericEndpointContext,
} from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  getSessionFromCtx,
  isAPIError,
  isStateful,
  sensitiveSessionMiddleware,
  sessionMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { generateState, handleOAuthUserInfo, linkOAuthAccount, parseState } from "better-auth/oauth2";
import { z } from "zod";

import {
  createOAuthClient,
  createPendingSessionStore,
  createSessionStore,
  describeError,
  readAppState,
  saveSession,
} from "./oauth.js";
import { atprotoSchema } from "./schema.js";
import type { AtprotoAuthOptions, AtprotoProfile, AtprotoSessionInfo } from "./types.js";
import { DEFAULT_ATPROTO_SCOPES } from "./utils.js";

const PROVIDER_ID = "atproto";

const ERROR_CODES = defineErrorCodes({
  ATPROTO_ACCOUNT_NOT_FOUND: "That account could not be found. Check the handle and try again.",
  ATPROTO_UNAVAILABLE: "Could not start the sign-in. Please try again later.",
  ATPROTO_NOT_CONNECTED: "No Bluesky account is connected. Sign in with Bluesky again.",
});

const startSchema = z.object({
  /** A handle such as `alice.bsky.social`, or a DID. */
  handle: z.string().trim().min(1),
  callbackURL: z.string().optional(),
  errorCallbackURL: z.string().optional(),
  /** Return the URL without sending the browser there. */
  disableRedirect: z.boolean().optional(),
});

const signInSchema = startSchema.extend({
  /** Where to send people who are new. Defaults to `callbackURL`. */
  newUserCallbackURL: z.string().optional(),
});

const callbackSchema = z.object({
  code: z.string().optional(),
  state: z.string().optional(),
  iss: z.string().optional(),
  error: z.string().optional(),
  error_description: z.string().optional(),
});

/**
 * Sign in with Bluesky and other ATProto servers.
 *
 * ATProto's OAuth needs its own client library, so this cannot be a normal Better Auth provider. The
 * library handles the protocol, and Better Auth handles everything around it: which browser started the
 * sign-in, where it may return to, sign-up, linking and sessions.
 */
export const atprotoAuth = (options: AtprotoAuthOptions) => {
  /** Starts a sign-in and returns the page to approve it on. */
  async function start(
    ctx: GenericEndpointContext,
    handle: string,
    link?: { userId: string; email: string },
  ): Promise<URL> {
    const { state } = await generateState(ctx, { link });
    try {
      const client = await createOAuthClient(options, ctx.context, createPendingSessionStore());
      return await client.authorize(handle, { state });
    } catch (error) {
      if (error instanceof OAuthResolverError) {
        throw APIError.from("BAD_REQUEST", ERROR_CODES.ATPROTO_ACCOUNT_NOT_FOUND);
      }
      // Often a server that cannot read this app's client metadata.
      ctx.context.logger.error(`Could not start ATProto sign-in: ${describeError(error)}`);
      throw APIError.from("SERVICE_UNAVAILABLE", ERROR_CODES.ATPROTO_UNAVAILABLE);
    }
  }

  /** The signed-in user's connection to their server, or `null` if they have to sign in again. */
  async function restore(ctx: AuthContext, userId: string): Promise<OAuthSession | null> {
    const accounts = await ctx.internalAdapter.findAccounts(userId);
    const [account] = accounts
      .filter(({ providerId }) => providerId === PROVIDER_ID)
      .toSorted((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
    if (!account) return null;
    try {
      const client = await createOAuthClient(options, ctx, createSessionStore(ctx));
      return await client.restore(account.accountId);
    } catch (error) {
      const signedOut = [TokenRefreshError, TokenRevokedError, TokenInvalidError];
      if (signedOut.some((type) => error instanceof type)) return null;
      throw error;
    }
  }

  return {
    id: PROVIDER_ID,
    schema: atprotoSchema,
    $ERROR_CODES: ERROR_CODES,

    endpoints: {
      signInAtproto: createAuthEndpoint(
        "/sign-in/atproto",
        { method: "POST", body: signInSchema },
        async (ctx) => {
          const url = await start(ctx, ctx.body.handle);
          return ctx.json({ url: url.href, redirect: !ctx.body.disableRedirect });
        },
      ),

      /** Connects a Bluesky account to the user who is signed in. */
      linkAtproto: createAuthEndpoint(
        "/atproto/link",
        { method: "POST", body: startSchema, use: [sensitiveSessionMiddleware] },
        async (ctx) => {
          const { user } = ctx.context.session;
          const url = await start(ctx, ctx.body.handle, { userId: user.id, email: user.email });
          return ctx.json({ url: url.href, redirect: !ctx.body.disableRedirect });
        },
      ),

      callbackAtproto: createAuthEndpoint(
        "/callback/atproto",
        { method: "GET", query: callbackSchema },
        async (ctx) => {
          const { logger, options: authOptions, baseURL } = ctx.context;
          const defaultErrorURL = authOptions.onAPIError?.errorURL ?? `${baseURL}/error`;

          // Check that this browser started the sign-in before the code is used for anything. This
          // also recovers the return URLs, which were checked against `trustedOrigins` at the start.
          const appState = ctx.query.state ? await readAppState(ctx.context, ctx.query.state) : null;
          if (!appState) throw ctx.redirect(withError(defaultErrorURL, "state_mismatch"));
          const attempt = await parseState({ ...ctx, query: { state: appState } });
          const { callbackURL, link, newUserURL } = attempt;
          const fail = (code: string) =>
            ctx.redirect(withError(attempt.errorURL ?? defaultErrorURL, code));

          const pending = createPendingSessionStore();
          let session: OAuthSession;
          try {
            const client = await createOAuthClient(options, ctx.context, pending);
            const params = new URLSearchParams(
              Object.entries(ctx.query).filter((entry): entry is [string, string] => !!entry[1]),
            );
            ({ session } = await client.callback(params));
          } catch (error) {
            const denied =
              error instanceof OAuthCallbackError && error.params.get("error") === "access_denied";
            if (!denied) logger.error(`ATProto sign-in failed: ${describeError(error)}`);
            throw fail(denied ? "access_denied" : "invalid_code");
          }

          /** Give the tokens back when the sign-in does not go through. */
          const refuse = async (code: string) => {
            await session.signOut().catch(() => undefined);
            return fail(code);
          };

          const profile = await readProfile(session).catch((error: unknown) => {
            logger.error(`Could not read the ATProto profile: ${describeError(error)}`);
            return null;
          });
          const saved = pending.get(session.did);
          if (!profile || !saved) throw await refuse("unable_to_get_user_info");

          const { did } = profile;
          const account = {
            providerId: PROVIDER_ID,
            accountId: did,
            scope: (options.clientMetadata.scope ?? DEFAULT_ATPROTO_SCOPES).split(" ").join(","),
          };
          const name = profile.displayName || profile.handle;

          if (link) {
            const current = await getSessionFromCtx(ctx, { disableCookieCache: isStateful(ctx) });
            if (current?.user.id !== link.userId) throw await refuse("unable_to_link_account");
            const linked = await linkOAuthAccount(ctx, {
              link,
              account,
              // ATProto shares no email address to compare. The user proved they own both accounts.
              userInfo: { name, image: profile.avatar, email: link.email, emailVerified: true },
              profile: { ...profile },
            });
            if (!linked.linked) throw await refuse(linked.error.code);
            await saveProfile(ctx.context, link.userId, profile);
            await saveSession(ctx.context, { did, userId: link.userId, session: saved });
            throw ctx.redirect(callbackURL);
          }

          // Better Auth needs an email address, and ATProto does not share one.
          const placeholderEmail = `${did}@atproto.invalid`;
          let result: Awaited<ReturnType<typeof handleOAuthUserInfo>>;
          try {
            result = await handleOAuthUserInfo(ctx, {
              userInfo: {
                name,
                email: placeholderEmail,
                emailVerified: false,
                image: profile.avatar,
                ...options.mapProfileToUser?.(profile),
                id: did,
              },
              account,
              callbackURL,
              disableSignUp: options.disableSignUp,
              source: { method: "oauth", oauth: { providerId: PROVIDER_ID, profile: { ...profile } } },
            });
          } catch (error) {
            // Hooks refuse sign-ins this way, for example for banned users.
            if (isAPIError(error) && error.body?.code) throw await refuse(error.body.code);
            throw error;
          }
          if (result.error || !result.data) {
            throw await refuse((result.error ?? "unable to sign in").replaceAll(" ", "_"));
          }

          const { user } = result.data;
          // People who signed up with Bluesky keep their name and picture in step with it. Others
          // chose theirs in this app.
          const signedUpHere = user.email === placeholderEmail.toLowerCase();
          const updated = await saveProfile(ctx.context, user.id, profile, signedUpHere);
          await saveSession(ctx.context, { did, userId: user.id, session: saved });
          await setSessionCookie(ctx, { session: result.data.session, user: updated ?? user });
          throw ctx.redirect(result.isRegister ? newUserURL || callbackURL : callbackURL);
        },
      ),

      /** The connected account, or `null` if there is none or it needs a new sign-in. */
      getAtprotoSession: createAuthEndpoint(
        "/atproto/get-session",
        { method: "GET", use: [sessionMiddleware] },
        async (ctx): Promise<AtprotoSessionInfo | null> => {
          const session = await restore(ctx.context, ctx.context.session.user.id);
          if (!session) return null;
          const { did, handle, displayName, avatar } = await readProfile(session);
          return { did, handle, displayName, avatar, active: true };
        },
      ),

      /** Checks that the connection still works, refreshing it if needed. */
      restoreAtprotoAgent: createAuthEndpoint(
        "/atproto/restore",
        { method: "POST", use: [sessionMiddleware] },
        async (ctx) => {
          const session = await restore(ctx.context, ctx.context.session.user.id);
          if (!session) throw APIError.from("NOT_FOUND", ERROR_CODES.ATPROTO_NOT_CONNECTED);
          return { did: session.did, active: true };
        },
      ),

      /**
       * An ATProto `Agent` signed in as the current user, for calling Bluesky from your server.
       * Resolves to `null` if they are signed out, or have to sign in with Bluesky again.
       */
      getAtprotoAgent: createAuthEndpoint.serverOnly(
        { method: "GET", requireHeaders: true },
        async (ctx): Promise<Agent | null> => {
          const current = await getSessionFromCtx(ctx, {
            disableCookieCache: isStateful(ctx),
            disableRefresh: true,
          });
          const session = current && (await restore(ctx.context, current.user.id));
          return session && new Agent(session);
        },
      ),
    },
  } satisfies BetterAuthPlugin;
};

async function readProfile(session: OAuthSession): Promise<AtprotoProfile> {
  const { data } = await new Agent(session).getProfile({ actor: session.did });
  const { handle, displayName, avatar, description, banner } = data;
  return { did: session.did, handle, displayName, avatar, description, banner };
}

/** Copies the profile onto the user. The account record, not these fields, decides who they are. */
async function saveProfile(
  ctx: AuthContext,
  userId: string,
  profile: AtprotoProfile,
  withNameAndImage = false,
) {
  // `atprotoDid` is unique, and versions before 0.2.0 let people set it to any value.
  await ctx.adapter.updateMany({
    model: "user",
    where: [
      { field: "atprotoDid", value: profile.did },
      { field: "id", operator: "ne", value: userId },
    ],
    update: { atprotoDid: null, atprotoHandle: null },
  });
  return ctx.internalAdapter.updateUser(userId, {
    atprotoDid: profile.did,
    atprotoHandle: profile.handle,
    atprotoBio: profile.description,
    atprotoBanner: profile.banner,
    ...(withNameAndImage && {
      name: profile.displayName || profile.handle,
      image: profile.avatar,
    }),
  });
}

function withError(url: string, code: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}${new URLSearchParams({ error: code }).toString()}`;
}
