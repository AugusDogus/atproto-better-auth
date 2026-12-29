import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect } from "bun:test";
import { inspect } from "node:util";

import { betterAuth, type BetterAuthOptions } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { z } from "zod";

import { atprotoAuth, generateES256Key, type AtprotoAuthOptions } from "../src/index.js";
import { FakeAtproto, PDS, type FakeAccount } from "./fake-atproto.js";

export const APP = "https://app.example";
const privateKey = await generateES256Key();

export const alice = {
  did: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" as const,
  handle: "alice.test",
  displayName: "Alice",
  avatar: "https://cdn.example/alice.jpg",
};
export const mallory = { did: "did:plc:bbbbbbbbbbbbbbbbbbbbbbbb", handle: "mallory.test" };

let state: { server: FakeAtproto; output: string[] } | undefined;
function current() {
  if (!state) throw new Error("Call useFakeAtproto() in the test file first");
  return state;
}
export const server = () => current().server;
export const output = () => current().output;

/** Gives every test its own fake server, and checks that no token reached a log or a browser. */
export function useFakeAtproto(): void {
  beforeEach(() => {
    state = { server: new FakeAtproto(), output: [] };
  });
  afterEach(() => {
    server().stop();
    const everything = output().join("\n");
    for (const token of server().tokens) expect(everything).not.toContain(token);
    expect(everything).not.toContain("secret detail");
  });
}

type Setup = {
  atproto?: Partial<AtprotoAuthOptions>;
  auth?: Omit<BetterAuthOptions, "database" | "logger" | "plugins">;
  plugins?: NonNullable<BetterAuthOptions["plugins"]>;
};

export async function createApp({ atproto, auth: authOptions, plugins }: Setup = {}) {
  const database = new Database(":memory:");
  // PostgreSQL and MySQL always enforce these.
  database.run("pragma foreign_keys = on");
  const auth = betterAuth({
    baseURL: APP,
    secret: "test-only-secret-with-plenty-of-length-0123456789",
    ...authOptions,
    database,
    emailAndPassword: { enabled: true },
    advanced: { disableCSRFCheck: false, disableOriginCheck: false },
    logger: {
      level: "debug",
      log: (level, message, ...details: unknown[]) => {
        output().push(inspect([level, message, ...details], { depth: 20, showHidden: true }));
      },
    },
    plugins: [
      atprotoAuth({
        clientMetadata: { clientName: "Test App" },
        privateKey,
        ...atproto,
        oauthClientOptions: {
          fetch: globalThis.fetch,
          safeFetch: globalThis.fetch,
          ...atproto?.oauthClientOptions,
        },
      }),
      ...(plugins ?? []),
    ],
  });
  await (await getMigrations(auth.options)).runMigrations();

  const rows = (table: "user" | "account" | "session" | "atprotoSession" | "atprotoState") =>
    z
      .array(z.record(z.string(), z.unknown()))
      .parse(database.query(`select * from "${table}"`).all());

  return { auth, database, rows, browser: () => new Browser(auth.handler) };
}

export class Browser {
  readonly cookies = new Map<string, string>();
  constructor(readonly handler: (request: Request) => Promise<Response>) {}

  async request(path: string | URL, body?: unknown, origin = APP): Promise<Response> {
    const headers = this.headers();
    headers.set("origin", origin);
    if (body !== undefined) headers.set("content-type", "application/json");
    const response = await this.handler(
      new Request(new URL(path, `${APP}/api/auth/`), {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? null : JSON.stringify(body),
      }),
    );
    for (const header of response.headers.getSetCookie()) {
      const [pair = "", ...attributes] = header.split(";");
      const name = pair.slice(0, pair.indexOf("="));
      const value = pair.slice(pair.indexOf("=") + 1);
      if (!value || attributes.some((a) => /^\s*max-age=0$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    output().push(inspect([...response.headers]), await response.clone().text());
    return response;
  }

  headers(): Headers {
    return new Headers({
      cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "),
    });
  }

  /** Starts a sign-in and returns the approval page's URL. */
  async start(body: Record<string, unknown> = {}, path = "sign-in/atproto"): Promise<string> {
    const response = await this.request(path, {
      handle: PDS,
      callbackURL: "/home",
      errorCallbackURL: "/login",
      ...body,
    });
    expect(response.status).toBe(200);
    return z.object({ url: z.string() }).parse(await response.json()).url;
  }

  /** Follows a link and returns where it redirects to. */
  async visit(url: URL): Promise<string> {
    const response = await this.request(url);
    expect(response.status).toBe(302);
    return z.string().parse(response.headers.get("location"));
  }

  async signIn(account: FakeAccount = alice, body?: Record<string, unknown>): Promise<string> {
    return this.visit(server().approve(await this.start(body), account));
  }

  async link(account: FakeAccount = alice): Promise<string> {
    return this.visit(server().approve(await this.start({}, "atproto/link"), account));
  }

  async signUpWithEmail(email: string): Promise<void> {
    const body = { email, password: "password-1234", name: "Ada" };
    expect((await this.request("sign-up/email", body)).status).toBe(200);
  }

  async user(): Promise<Record<string, unknown> | null> {
    const session = z
      .object({ user: z.record(z.string(), z.unknown()) })
      .nullable()
      .parse(await (await this.request("get-session")).json());
    return session?.user ?? null;
  }
}
