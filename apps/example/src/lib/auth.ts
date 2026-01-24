import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { atprotoAuth } from "atproto-better-auth";
import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import fs from "fs";
import path from "path";
import * as schema from "./auth-schema";

// Load private key from file or environment
function loadPrivateKey() {
  // First check environment variable
  if (process.env.ATPROTO_PRIVATE_KEY) {
    return JSON.parse(process.env.ATPROTO_PRIVATE_KEY);
  }

  // Then check for key file
  const keyFile = path.join(process.cwd(), ".atproto-key.json");
  if (fs.existsSync(keyFile)) {
    console.log("🔑 Loaded key from", keyFile);
    return JSON.parse(fs.readFileSync(keyFile, "utf-8"));
  }

  // No key found - show instructions
  console.error("❌ No ATProto private key found!");
  console.error("   Run: bun run scripts/generate-key.ts");
  console.error("   Or set ATPROTO_PRIVATE_KEY in .env.local");
  
  // Return a placeholder (will fail on actual auth)
  return {
    kty: "EC",
    crv: "P-256",
    x: "placeholder",
    y: "placeholder",
    d: "placeholder",
    alg: "ES256",
    kid: "missing-key",
  };
}

const privateKey = loadPrivateKey();

// Get the base URL for the app
const baseURL = process.env.BETTER_AUTH_URL ?? "http://localhost:3000";

// Use LibSQL with local SQLite file
const client = createClient({ url: "file:auth.db" });
const db = drizzle(client, { schema });

export const auth = betterAuth({
  database: drizzleAdapter(db, { provider: "sqlite" }),
  baseURL,
  plugins: [
    atprotoAuth({
      clientMetadata: {
        clientId: `${baseURL}/client-metadata.json`,
        clientName: "ATProto Better-Auth Example",
        clientUri: baseURL,
        redirectUris: [`${baseURL}/api/auth/callback/atproto`],
        jwksUri: `${baseURL}/jwks.json`,
        scope: "atproto transition:generic",
      },
      privateKey,
    }),
  ],
});

// Export the auth options for use in metadata/jwks endpoints
export const authOptions = {
  clientMetadata: {
    clientId: `${baseURL}/client-metadata.json`,
    clientName: "ATProto Better-Auth Example",
    clientUri: baseURL,
    redirectUris: [`${baseURL}/api/auth/callback/atproto`],
    jwksUri: `${baseURL}/jwks.json`,
    scope: "atproto transition:generic",
  },
  privateKey,
};
