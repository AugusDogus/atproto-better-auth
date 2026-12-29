import { z } from "zod";

export const PDS = "https://pds.example";
const AUTH = "https://auth.example";

export type FakeAccount = { did: string; handle: string; displayName?: string; avatar?: string };

type Grant = { params: URLSearchParams; account: FakeAccount | null };

/**
 * A Bluesky lookalike: a data server, its authorization server and the DID directory. It answers in
 * place of `fetch`, and requests to any other host fail, so a test can never reach the internet.
 */
export class FakeAtproto {
  readonly requests: URL[] = [];
  readonly tokens = new Set<string>();
  readonly #accounts = new Map<string, FakeAccount>();
  readonly #requested = new Map<string, URLSearchParams>();
  readonly #codes = new Map<string, Grant>();
  readonly #broken = new Set<string>();
  readonly #realFetch = globalThis.fetch;

  constructor() {
    const fake = async (input: string | URL | Request, init?: RequestInit) =>
      this.#handle(new Request(input, init));
    globalThis.fetch = Object.assign(fake, { preconnect: this.#realFetch.preconnect });
  }

  stop(): void {
    globalThis.fetch = this.#realFetch;
  }

  /** Makes one endpoint answer with an error whose text must never reach a browser. */
  breakPath(path: string): void {
    this.#broken.add(path);
  }

  /** The person approves the sign-in. Returns where the server sends their browser. */
  approve(authorizeUrl: string, account: FakeAccount): URL {
    const { params, redirect } = this.#read(authorizeUrl);
    const code = `code-${crypto.randomUUID()}`;
    this.#accounts.set(account.did, account);
    this.#codes.set(code, { params, account });
    redirect.searchParams.set("code", code);
    return redirect;
  }

  /** The person presses cancel instead. */
  deny(authorizeUrl: string): URL {
    const { redirect } = this.#read(authorizeUrl);
    redirect.searchParams.set("error", "access_denied");
    redirect.searchParams.set("error_description", "The user denied the request");
    return redirect;
  }

  #read(authorizeUrl: string) {
    const url = new URL(authorizeUrl);
    const params = this.#requested.get(url.searchParams.get("request_uri") ?? "");
    if (url.origin !== AUTH || !params) throw new Error("Not a sign-in URL for the fake server");
    const redirect = new URL(z.string().parse(params.get("redirect_uri")));
    redirect.searchParams.set("iss", AUTH);
    redirect.searchParams.set("state", z.string().parse(params.get("state")));
    return { params, redirect };
  }

  async #handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    this.requests.push(url);
    if (this.#broken.has(url.pathname)) {
      return Response.json({ error: "server_error", message: "secret detail" }, { status: 500 });
    }
    switch (`${url.origin}${url.pathname}`) {
      case `${PDS}/.well-known/oauth-protected-resource`:
        return Response.json({ resource: PDS, authorization_servers: [AUTH] });
      case `${AUTH}/.well-known/oauth-authorization-server`:
        return Response.json({
          issuer: AUTH,
          authorization_endpoint: `${AUTH}/authorize`,
          token_endpoint: `${AUTH}/token`,
          revocation_endpoint: `${AUTH}/revoke`,
          pushed_authorization_request_endpoint: `${AUTH}/par`,
          require_pushed_authorization_requests: true,
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
          response_types_supported: ["code"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          scopes_supported: ["atproto", "transition:generic"],
          token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
          token_endpoint_auth_signing_alg_values_supported: ["ES256"],
          dpop_signing_alg_values_supported: ["ES256"],
        });
      case `${AUTH}/par`: {
        const requestUri = `urn:ietf:params:oauth:request_uri:${crypto.randomUUID()}`;
        this.#requested.set(requestUri, new URLSearchParams(await request.text()));
        return Response.json({ request_uri: requestUri, expires_in: 300 }, { status: 201 });
      }
      case `${AUTH}/token`: {
        const form = new URLSearchParams(await request.text());
        const grant = this.#codes.get(form.get("code") ?? "");
        this.#codes.delete(form.get("code") ?? "");
        if (!grant?.account || !request.headers.has("dpop")) {
          return Response.json({ error: "invalid_grant" }, { status: 400 });
        }
        const [access, refresh] = [`access-${crypto.randomUUID()}`, `refresh-${crypto.randomUUID()}`];
        this.tokens.add(access).add(refresh);
        this.#accounts.set(access, grant.account);
        return Response.json({
          access_token: access,
          refresh_token: refresh,
          token_type: "DPoP",
          expires_in: 3600,
          scope: grant.params.get("scope"),
          sub: grant.account.did,
        });
      }
      case `${AUTH}/revoke`:
        return new Response(null, { status: 200 });
      case `${PDS}/xrpc/app.bsky.actor.getProfile`: {
        const token = request.headers.get("authorization")?.replace(/^DPoP /, "") ?? "";
        const account = this.#accounts.get(token);
        return account
          ? Response.json(account)
          : Response.json({ error: "InvalidToken" }, { status: 401 });
      }
    }
    if (url.origin === "https://plc.directory") {
      const did = decodeURIComponent(url.pathname.slice(1));
      return Response.json({
        "@context": ["https://www.w3.org/ns/did/v1"],
        id: did,
        alsoKnownAs: [],
        verificationMethod: [],
        service: [
          { id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: PDS },
        ],
      });
    }
    throw new Error(`Unexpected request to ${url.origin}${url.pathname}`);
  }
}
