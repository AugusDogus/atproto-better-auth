import { expect, test } from "bun:test";

import { createAuthClient } from "better-auth/client";

import { atprotoAuthClient } from "../src/client.js";
import { PDS } from "./fake-atproto.js";
import { alice, APP, createApp, server, useFakeAtproto } from "./harness.js";

useFakeAtproto();

test("the client signs in, links and reads the session", async () => {
  const app = await createApp();
  const browser = app.browser();
  const client = createAuthClient({
    baseURL: APP,
    plugins: [atprotoAuthClient()],
    fetchOptions: {
      customFetchImpl: async (url, init) => {
        const request = new Request(url, init);
        const text = request.method === "GET" ? "" : await request.text();
        return browser.request(request.url, request.method === "GET" ? undefined : JSON.parse(text || "{}"));
      },
    },
  });

  expect((await client.atproto.getSession()).error?.status).toBe(401);
  const { data, error } = await client.signIn.atproto({ handle: PDS, callbackURL: "/home" });
  expect(error).toBeNull();
  expect(data?.redirect).toBe(true);
  expect(await browser.visit(server().approve(data?.url ?? "", alice))).toBe("/home");
  expect((await client.atproto.getSession()).data?.handle).toBe("alice.test");
  expect((await client.atproto.restore()).data).toEqual({ did: alice.did, active: true });
  expect((await client.atproto.link({ handle: PDS, callbackURL: "/" })).data?.url).toContain(
    "https://auth.example/authorize",
  );
});
