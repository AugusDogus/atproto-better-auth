import { describe, expect, test } from "bun:test";

import { alice, createApp, mallory, server, useFakeAtproto } from "./harness.js";

useFakeAtproto();

describe("linking", () => {
  test("adds Bluesky to the signed-in user and keeps their name and email", async () => {
    const app = await createApp();
    const browser = app.browser();
    await browser.signUpWithEmail("ada@example.com");
    const before = await browser.user();
    expect(await browser.link()).toBe("/home");
    expect(await browser.user()).toMatchObject({
      id: before?.["id"],
      name: "Ada",
      email: "ada@example.com",
      atprotoDid: alice.did,
    });

    // Bluesky is now a way in to the same user, and still leaves their name alone.
    const other = app.browser();
    await other.signIn();
    expect(await other.user()).toMatchObject({ id: before?.["id"], name: "Ada" });
    expect(app.rows("user")).toHaveLength(1);
  });

  test("needs a session, and the same one at the end", async () => {
    const app = await createApp();
    const browser = app.browser();
    const body = { handle: "https://pds.example" };
    expect((await browser.request("atproto/link", body)).status).toBe(401);

    await browser.signUpWithEmail("ada@example.com");
    const callback = server().approve(await browser.start({}, "atproto/link"), alice);
    await browser.request("sign-out", {});
    await browser.signUpWithEmail("grace@example.com");
    expect(await browser.visit(callback)).toBe("/login?error=unable_to_link_account");
    expect(app.rows("atprotoSession")).toHaveLength(0);
  });

  test("cannot take an account from another user", async () => {
    const app = await createApp();
    await app.browser().signIn();
    const owner = app.rows("atprotoSession")[0];
    const browser = app.browser();
    await browser.signUpWithEmail("ada@example.com");
    expect(await browser.link()).toBe("/login?error=account_already_linked_to_different_user");
    expect(app.rows("atprotoSession")).toEqual([owner ?? {}]);
  });

  test("can be turned off", async () => {
    const app = await createApp({ auth: { account: { accountLinking: { enabled: false } } } });
    const browser = app.browser();
    await browser.signUpWithEmail("ada@example.com");
    expect(await browser.link()).toBe("/login?error=unable_to_link_account");
  });
});

describe("identity fields", () => {
  test("cannot be edited by users", async () => {
    const app = await createApp();
    const browser = app.browser();
    await browser.signUpWithEmail("mallory@example.com");
    for (const field of ["atprotoDid", "atprotoHandle", "atprotoBio", "atprotoBanner"]) {
      await browser.request("update-user", { [field]: alice.did });
    }
    const body = { email: "b@example.com", password: "password-1234", name: "B" };
    await app.browser().request("sign-up/email", { ...body, atprotoDid: alice.did });
    for (const user of app.rows("user")) {
      expect(user).toMatchObject({ atprotoDid: null, atprotoHandle: null, atprotoBio: null });
    }
  });

  test("go back to their owner if someone claimed them in 0.1.0", async () => {
    const app = await createApp();
    await app.browser().signUpWithEmail("mallory@example.com");
    app.database.run(`update user set atprotoDid = '${alice.did}', atprotoHandle = 'alice.test'`);
    const browser = app.browser();
    expect(await browser.signIn()).toBe("/home");
    expect((await browser.user())?.["atprotoDid"]).toBe(alice.did);
    expect(app.rows("user").find((user) => user["email"] === "mallory@example.com")).toMatchObject({
      atprotoDid: null,
      atprotoHandle: null,
    });
  });
});

describe("calling Bluesky", () => {
  test("gives the server an agent for the signed-in user only", async () => {
    const app = await createApp();
    const browser = app.browser();
    await browser.signIn();
    await app.browser().signIn(mallory);
    const agent = await app.auth.api.getAtprotoAgent({ headers: browser.headers() });
    expect(agent?.did).toBe(alice.did);
    expect((await agent?.getProfile({ actor: alice.did }))?.data.handle).toBe("alice.test");

    expect(await app.auth.api.getAtprotoAgent({ headers: new Headers() })).toBeNull();
    const other = app.browser();
    await other.signUpWithEmail("ada@example.com");
    expect(await app.auth.api.getAtprotoAgent({ headers: other.headers() })).toBeNull();
    app.database.run("delete from session");
    expect(await app.auth.api.getAtprotoAgent({ headers: browser.headers() })).toBeNull();
  });

  test("tells the browser who is connected", async () => {
    const app = await createApp();
    const browser = app.browser();
    expect((await browser.request("atproto/get-session")).status).toBe(401);
    await browser.signIn();
    expect(await (await browser.request("atproto/get-session")).json()).toEqual({
      did: alice.did,
      handle: "alice.test",
      displayName: "Alice",
      avatar: alice.avatar,
      active: true,
    });
    const restored = await browser.request("atproto/restore", {});
    expect(await restored.json()).toEqual({ did: alice.did, active: true });

    app.database.run("delete from atprotoSession");
    expect(await (await browser.request("atproto/get-session")).json()).toBeNull();
    expect((await browser.request("atproto/restore", {})).status).toBe(404);
  });

  test("encrypts stored tokens when the app encrypts OAuth tokens", async () => {
    const app = await createApp({ auth: { account: { encryptOAuthTokens: true } } });
    const browser = app.browser();
    await browser.signIn();
    const stored = String(app.rows("atprotoSession")[0]?.["session"]);
    for (const token of server().tokens) expect(stored).not.toContain(token);
    expect(await app.auth.api.getAtprotoAgent({ headers: browser.headers() })).not.toBeNull();
  });
});
