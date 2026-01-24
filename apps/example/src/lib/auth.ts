import { betterAuth } from "better-auth";
import { atprotoAuth } from "atproto-better-auth";

// Load private key from environment
function loadPrivateKey() {
  if (process.env.ATPROTO_PRIVATE_KEY) {
    return JSON.parse(process.env.ATPROTO_PRIVATE_KEY);
  }

  // For local development, try to load from file
  if (typeof window === "undefined") {
    try {
      const fs = require("fs");
      const path = require("path");
      const keyFile = path.join(process.cwd(), ".atproto-key.json");
      if (fs.existsSync(keyFile)) {
        return JSON.parse(fs.readFileSync(keyFile, "utf-8"));
      }
    } catch {
      // Ignore - probably in edge runtime
    }
  }

  // No key found - show instructions
  console.error("❌ No ATProto private key found!");
  console.error("   Set ATPROTO_PRIVATE_KEY environment variable");
  console.error("   Or run: bun run generate-key");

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

export const auth = betterAuth({
  // Use in-memory database (sessions won't persist across restarts)
  // For production, use a real database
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
