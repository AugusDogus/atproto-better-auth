import type { BetterAuthClientPlugin } from "better-auth/client";

import type { atprotoAuth } from "./server.js";
import type { AtprotoSessionInfo, AtprotoSignInParams } from "./types.js";

/**
 * Adds `authClient.signIn.atproto` and `authClient.atproto.link`, which send the browser to the
 * person's server, and `authClient.atproto.getSession` and `authClient.atproto.restore`.
 */
export const atprotoAuthClient = () => {
  return {
    id: "atproto",
    // Only carries types: Better Auth never reads the value.
    $InferServerPlugin: {} as ReturnType<typeof atprotoAuth>,
    pathMethods: {
      "/sign-in/atproto": "POST",
      "/atproto/link": "POST",
      "/atproto/get-session": "GET",
      "/atproto/restore": "POST",
    },
  } satisfies BetterAuthClientPlugin;
};

export type { AtprotoSessionInfo, AtprotoSignInParams };
