import {
  JoseKey,
  NodeOAuthClient,
  OAuthCallbackError,
  OAuthResponseError,
  requestLocalLock,
  type NodeSavedSession,
  type NodeSavedSessionStore,
  type NodeSavedStateStore,
} from "@atproto/oauth-client-node";
import type { AuthContext } from "better-auth";
import { decryptOAuthToken, setTokenUtil } from "better-auth/oauth2";
import { z } from "zod";

import type { AtprotoAuthOptions } from "./types.js";
import { DEFAULT_ATPROTO_SCOPES } from "./utils.js";

const STATE_LIFETIME = 10 * 60 * 1000;

const savedStateSchema = z.object({ appState: z.string() });

/** Creates the ATProto client for one auth instance. URLs follow Better Auth's `baseURL`. */
export async function createOAuthClient(
  options: AtprotoAuthOptions,
  ctx: AuthContext,
  sessionStore: NodeSavedSessionStore,
): Promise<NodeOAuthClient> {
  const { clientMetadata: metadata } = options;
  const { origin } = new URL(ctx.baseURL);
  const [redirectUri = `${ctx.baseURL}/callback/atproto`, ...redirectUris] =
    metadata.redirectUris ?? [];

  return new NodeOAuthClient({
    // Stops two requests from refreshing, and so revoking, the same tokens. It covers one process.
    requestLock: requestLocalLock,
    ...options.oauthClientOptions,
    clientMetadata: {
      client_id: metadata.clientId ?? `${origin}/client-metadata.json`,
      client_name: metadata.clientName,
      client_uri: metadata.clientUri ?? origin,
      logo_uri: metadata.logoUri,
      tos_uri: metadata.tosUri,
      policy_uri: metadata.policyUri,
      redirect_uris: [redirectUri, ...redirectUris],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: metadata.scope ?? DEFAULT_ATPROTO_SCOPES,
      dpop_bound_access_tokens: true,
      application_type: "web",
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      jwks_uri: metadata.jwksUri ?? `${origin}/jwks.json`,
    },
    keyset: [await JoseKey.fromImportable(JSON.stringify(options.privateKey))],
    stateStore: createStateStore(ctx),
    sessionStore,
  });
}

function createStateStore({ adapter }: AuthContext): NodeSavedStateStore {
  return {
    async set(key, state) {
      await adapter.create({
        model: "atprotoState",
        data: {
          key,
          state: JSON.stringify(state),
          expiresAt: new Date(Date.now() + STATE_LIFETIME),
        },
      });
    },
    async get(key) {
      const record = await adapter.findOne<{ state: string; expiresAt: Date }>({
        model: "atprotoState",
        where: [{ field: "key", value: key }],
      });
      if (!record || new Date(record.expiresAt) < new Date()) return undefined;
      return JSON.parse(record.state);
    },
    async del(key) {
      await adapter.delete({ model: "atprotoState", where: [{ field: "key", value: key }] });
    },
  };
}

/** The Better Auth state that a sign-in was started with, without using it up. */
export async function readAppState(ctx: AuthContext, key: string): Promise<string | null> {
  const saved = savedStateSchema.safeParse(await createStateStore(ctx).get(key));
  return saved.success ? saved.data.appState : null;
}

/** Sessions of users who have signed in. The library updates them when it refreshes tokens. */
export function createSessionStore(ctx: AuthContext): NodeSavedSessionStore {
  const where = (did: string) => [{ field: "did", value: did }];
  return {
    async get(did) {
      const record = await ctx.adapter.findOne<{ session: string }>({
        model: "atprotoSession",
        where: where(did),
      });
      if (!record?.session) return undefined;
      return JSON.parse(await decryptOAuthToken(record.session, ctx));
    },
    async set(did, session) {
      await ctx.adapter.update({
        model: "atprotoSession",
        where: where(did),
        update: { session: await serialize(ctx, session), updatedAt: new Date() },
      });
    },
    async del(did) {
      await ctx.adapter.delete({ model: "atprotoSession", where: where(did) });
    },
  };
}

/** Holds the session of a sign-in that is still in progress, before there is a user to save it for. */
export function createPendingSessionStore() {
  const sessions = new Map<string, NodeSavedSession>();
  return {
    get: (did) => sessions.get(did),
    set: (did, session) => void sessions.set(did, session),
    del: (did) => void sessions.delete(did),
  } satisfies NodeSavedSessionStore;
}

export async function saveSession(
  ctx: AuthContext,
  { did, userId, session }: { did: string; userId: string; session: NodeSavedSession },
): Promise<void> {
  const data = { userId, session: await serialize(ctx, session), updatedAt: new Date() };
  const where = [{ field: "did", value: did }];
  const existing = await ctx.adapter.findOne({ model: "atprotoSession", where });
  if (existing) await ctx.adapter.update({ model: "atprotoSession", where, update: data });
  else await ctx.adapter.create({ model: "atprotoSession", data: { did, ...data } });
}

/** Sessions contain tokens and a private key, so they follow Better Auth's token encryption setting. */
async function serialize(ctx: AuthContext, session: NodeSavedSession): Promise<string> {
  const json = JSON.stringify(session);
  return (await setTokenUtil(json, ctx)) ?? json;
}

/** Says what went wrong without the codes, state and tokens that the library's errors carry. */
export function describeError(error: unknown): string {
  const cause = error instanceof OAuthCallbackError ? (error.cause ?? error) : error;
  if (cause instanceof OAuthResponseError) return `HTTP ${cause.status}, ${cause.error ?? "unknown"}`;
  return cause instanceof Error ? cause.name : "unknown error";
}
