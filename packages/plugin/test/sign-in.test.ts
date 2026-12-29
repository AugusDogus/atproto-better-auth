import { afterEach, describe, expect, setSystemTime, test } from "bun:test";

import { admin } from "better-auth/plugins";

import { PDS } from "./fake-atproto.js";
import { alice, APP, createApp, mallory, output, server, useFakeAtproto } from "./harness.js";

useFakeAtproto();
afterEach(() => {
  setSystemTime();
});

describe("signing in", () => {
  test("creates a user, then recognises them", async () => {
    const app = await createApp();
    const browser = app.browser();
    expect(await browser.signIn()).toBe("/home");
    expect(await browser.user()).toMatchObject({
      name: "Alice",
      image: alice.avatar,
      email: `${alice.did}@atproto.invalid`,
      emailVerified: false,
      atprotoDid: alice.did,
      atprotoHandle: "alice.test",
    });

    const again = app.browser();
    await again.signIn({ ...alice, handle: "new.test", displayName: "Alice B." });
    expect(await again.user()).toMatchObject({ name: "Alice B.", atprotoHandle: "new.test" });
    expect(app.rows("user")).toHaveLength(1);
    expect(app.rows("account")).toMatchObject([{ providerId: "atproto", accountId: alice.did }]);
    expect(app.rows("atprotoSession")).toMatchObject([
      { did: alice.did, userId: app.rows("user")[0]?.["id"] },
    ]);
  });

  test("keeps working for people who signed up with 0.1.0", async () => {
    const app = await createApp();
    const now = new Date().toISOString();
    app.database.run(
      `insert into user (id,name,email,emailVerified,createdAt,updatedAt,atprotoDid) values ('old','Alice','${alice.did}@atproto.invalid',0,'${now}','${now}','${alice.did}')`,
    );
    app.database.run(
      `insert into account (id,userId,providerId,accountId,accessToken,scope,createdAt,updatedAt) values ('a','old','atproto','${alice.did}','atproto-session','atproto transition:generic','${now}','${now}')`,
    );
    const browser = app.browser();
    expect(await browser.signIn()).toBe("/home");
    expect((await browser.user())?.["id"]).toBe("old");
    expect(app.rows("account")).toHaveLength(1);
  });

  test("sends new people to newUserCallbackURL", async () => {
    const browser = (await createApp()).browser();
    expect(await browser.signIn(alice, { newUserCallbackURL: "/welcome" })).toBe("/welcome");
    expect(await browser.signIn(alice, { newUserCallbackURL: "/welcome" })).toBe("/home");
  });

  test("respects disableSignUp and bans", async () => {
    const closed = await createApp({ atproto: { disableSignUp: true } });
    expect(await closed.browser().signIn()).toBe("/login?error=signup_disabled");
    expect(closed.rows("user")).toHaveLength(0);
    expect(closed.rows("atprotoSession")).toHaveLength(0);
    // The tokens are given back too.
    expect(server().requests.map(({ pathname }) => pathname)).toContain("/revoke");

    const app = await createApp({ plugins: [admin()] });
    await app.browser().signIn();
    app.database.run("update user set banned = 1");
    const browser = app.browser();
    expect(await browser.signIn()).toBe("/login?error=BANNED_USER");
    expect(await browser.user()).toBeNull();
  });

  test("reports an unknown handle without leaving the page", async () => {
    const browser = (await createApp()).browser();
    server().breakPath("/.well-known/oauth-protected-resource");
    server().breakPath("/.well-known/oauth-authorization-server");
    const response = await browser.request("sign-in/atproto", { handle: PDS, callbackURL: "/" });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "ATPROTO_ACCOUNT_NOT_FOUND" });
  });

  test("says when the server refuses this app, and logs why", async () => {
    const browser = (await createApp()).browser();
    server().breakPath("/par");
    const response = await browser.request("sign-in/atproto", { handle: PDS, callbackURL: "/" });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "ATPROTO_UNAVAILABLE" });
    expect(output().join("\n")).toContain("HTTP 500, server_error");
  });

  test("comes back with an error when the person cancels", async () => {
    const app = await createApp();
    const browser = app.browser();
    const callback = server().deny(await browser.start());
    expect(await browser.visit(callback)).toBe("/login?error=access_denied");
    expect(app.rows("user")).toHaveLength(0);
  });

  test.each([
    ["/token", "invalid_code"],
    ["/xrpc/app.bsky.actor.getProfile", "unable_to_get_user_info"],
  ])("comes back with an error when %s fails", async (path, error) => {
    const app = await createApp();
    const browser = app.browser();
    const authUrl = await browser.start();
    server().breakPath(path);
    expect(await browser.visit(server().approve(authUrl, alice))).toBe(`/login?error=${error}`);
    expect(app.rows("user")).toHaveLength(0);
    expect(app.rows("atprotoSession")).toHaveLength(0);
    expect(output().join("\n")).toContain("ATProto");
  });
});

describe("the sign-in attempt", () => {
  const refused = async (
    app: Awaited<ReturnType<typeof createApp>>,
    browser: ReturnType<typeof app.browser>,
    callback: URL,
  ) => {
    const requests = server().requests.length;
    const location = new URL(await browser.visit(callback), APP);
    expect(location.searchParams.get("error")).toBe("state_mismatch");
    expect(server().requests).toHaveLength(requests);
    expect(await browser.user()).toBeNull();
  };

  test("cannot be finished in another browser", async () => {
    const app = await createApp();
    const attacker = app.browser();
    const link = server().approve(await attacker.start(), mallory);
    await refused(app, app.browser(), link);

    const victim = app.browser();
    await victim.start();
    await refused(app, victim, link);
    expect(app.rows("user")).toHaveLength(0);
    // The browser that started it still can.
    expect(await attacker.visit(link)).toBe("/home");
  });

  test("works once", async () => {
    const app = await createApp();
    const browser = app.browser();
    const callback = server().approve(await browser.start(), alice);
    expect(await browser.visit(callback)).toBe("/home");
    await browser.request("sign-out", {});
    await refused(app, browser, callback);
  });

  test("expires after ten minutes", async () => {
    const app = await createApp();
    const browser = app.browser();
    const callback = server().approve(await browser.start(), alice);
    setSystemTime(Date.now() + 10 * 60 * 1000 + 1000);
    await refused(app, browser, callback);
  });

  test("is refused with a changed or missing state", async () => {
    const app = await createApp();
    const browser = app.browser();
    const callback = server().approve(await browser.start(), alice);
    const changed = new URL(callback);
    changed.searchParams.set("state", "made-up");
    await refused(app, browser, changed);
    changed.searchParams.delete("state");
    await refused(app, browser, changed);
  });

  test("is refused when the answer names another server", async () => {
    const app = await createApp();
    const browser = app.browser();
    const callback = server().approve(await browser.start(), alice);
    callback.searchParams.set("iss", "https://evil.example");
    expect(await browser.visit(callback)).toBe("/login?error=invalid_code");
    expect(app.rows("user")).toHaveLength(0);
  });

  test("cannot be started by another site or by a link", async () => {
    const browser = (await createApp()).browser();
    await browser.signIn();
    const body = { handle: PDS, callbackURL: "/" };
    expect((await browser.request("sign-in/atproto", body, "https://evil.example")).status).toBe(
      403,
    );
    const old = await browser.request(`atproto/sign-in?handle=${encodeURIComponent(PDS)}`);
    expect(old.status).toBe(404);
    const link = await browser.request(`sign-in/atproto?handle=${encodeURIComponent(PDS)}`);
    expect(link.status).toBe(404);
  });
});

describe("return addresses", () => {
  test.each(["https://evil.example/phish", "//evil.example", "/\\evil.example", "javascript:x"])(
    "cannot be %s",
    async (url) => {
      const browser = (await createApp()).browser();
      for (const field of ["callbackURL", "errorCallbackURL", "newUserCallbackURL"]) {
        const response = await browser.request("sign-in/atproto", { handle: PDS, [field]: url });
        expect(response.status).toBe(403);
      }
      expect(server().requests).toHaveLength(0);
    },
  );

  test("can be a trusted origin", async () => {
    const app = await createApp({ auth: { trustedOrigins: ["https://web.example"] } });
    const callbackURL = "https://web.example/home";
    expect(await app.browser().signIn(alice, { callbackURL })).toBe(callbackURL);
  });
});
