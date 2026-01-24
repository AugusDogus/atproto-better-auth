# ATProto Better-Auth Example

A Next.js example application demonstrating how to use `atproto-better-auth` for Bluesky authentication.

## Prerequisites

1. **HTTPS URL Required**: ATProto OAuth requires HTTPS URLs. For local development, use a tunneling service:
   - [ngrok](https://ngrok.com/): `ngrok http 3000`
   - [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/)
   - [localtunnel](https://localtunnel.github.io/www/): `lt --port 3000`

2. **ES256 Key Pair**: Run `bun run generate-key` (see Setup below) or generate at [jwkset.com/generate](https://jwkset.com/generate) (ECDSA, ES256)

## Setup

1. Install dependencies (from the monorepo root):
   ```bash
   bun install
   ```

2. Build the plugin:
   ```bash
   bun run build
   ```

3. Generate an ES256 private key:
   ```bash
   cd apps/example
   bun run generate-key
   ```
   This creates `.atproto-key.json` and updates `.env.local` with your key.

4. Copy the environment file and configure your HTTPS URL:
   ```bash
   cp .env.example .env.local
   ```
   Update `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` with your tunnel URL (e.g., `https://abc123.ngrok.io`).

5. Start the development server:
   ```bash
   bun run dev
   ```

6. Open your tunnel URL (e.g., `https://abc123.ngrok.io`)

> **Note**: This example uses an in-memory database. Sessions won't persist across server restarts. For production, configure a real database.

## How It Works

### Files Structure

```
src/
├── app/
│   ├── api/auth/[...all]/route.ts  # Better-auth API handler
│   ├── client-metadata.json/route.ts # ATProto client metadata endpoint
│   ├── jwks.json/route.ts          # JWKS public key endpoint
│   └── page.tsx                    # Sign-in UI
└── lib/
    ├── auth.ts                     # Server-side auth config
    └── auth-client.ts              # Client-side auth config
```

### Authentication Flow

1. User enters their Bluesky handle and clicks "Sign in"
2. The app redirects to `GET /api/auth/atproto/sign-in?handle=...`
3. ATProto OAuth flow begins:
   - App's metadata is fetched from `/client-metadata.json`
   - App's public key is fetched from `/jwks.json`
   - User is redirected to Bluesky for authorization
4. After approval, Bluesky redirects to `/api/auth/atproto/callback`
5. App creates a session and redirects the user back to the homepage

## Production Deployment

For production:

1. Configure a real database (see [better-auth database docs](https://better-auth.com/docs/concepts/database))
2. Store your private key securely (environment variables, secrets manager)
3. Ensure your domain serves valid HTTPS
4. Update `BETTER_AUTH_URL` and `NEXT_PUBLIC_APP_URL` to match your production URL

## Learn More

- [ATProto OAuth Specification](https://atproto.com/specs/auth)
- [better-auth Documentation](https://better-auth.com)
- [Bluesky OAuth Guide](https://docs.bsky.app/docs/advanced-guides/oauth-client)
