import { createAuthClient } from "better-auth/react";
import { atprotoAuthClient } from "atproto-better-auth/client";

export const authClient = createAuthClient({
  plugins: [atprotoAuthClient()],
});

export const { useSession, signOut } = authClient;
