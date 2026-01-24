import { createAuthClient } from "better-auth/react";
import { atprotoAuthClient } from "atproto-better-auth/client";

export const authClient = createAuthClient({
  baseURL: process.env.NEXT_PUBLIC_APP_URL ?? "http://localhost:3000",
  plugins: [atprotoAuthClient()],
});

export const { useSession, signOut } = authClient;
