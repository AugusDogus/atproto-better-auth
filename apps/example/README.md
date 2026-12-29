# ATProto Better-Auth Example

A Next.js example application demonstrating how to use `atproto-better-auth` for Bluesky authentication.

## Quick Deploy to Vercel

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2FAugusDogus%2Fatproto-better-auth&env=BETTER_AUTH_SECRET,ATPROTO_PRIVATE_KEY&envDescription=Required%20environment%20variables&envLink=https%3A%2F%2Fgithub.com%2FAugusDogus%2Fatproto-better-auth%2Fblob%2Fmain%2Fapps%2Fexample%2FREADME.md%23environment-variables)

### Environment Variables

Only **2 environment variables** are required for Vercel deployment:

| Variable | Description |
|----------|-------------|
| `BETTER_AUTH_SECRET` | Secret for signing cookies/tokens. Generate with `openssl rand -base64 32` |
| `ATPROTO_PRIVATE_KEY` | Your ES256 private key in JWK format (JSON string) |

Better Auth automatically detects your Vercel URL - no need to configure `BETTER_AUTH_URL`.

> **Note**: This example uses an in-memory database, so sessions won't persist across serverless function restarts. For production, configure a real database.

## Local Development

### Prerequisites

1. **HTTPS URL Required**: ATProto OAuth requires HTTPS URLs. Use a tunneling service:
   - [ngrok](https://ngrok.com/): `ngrok http 3000`
   - [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-apps/)
   - [localtunnel](https://localtunnel.github.io/www/): `lt --port 3000`

2. **ES256 Key Pair**: Run `bun run generate-key` or generate at [jwkset.com/generate](https://jwkset.com/generate) (ECDSA, ES256)

### Setup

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

4. Set your tunnel URL in `.env.local`:
   ```bash
   BETTER_AUTH_URL=https://your-tunnel.ngrok.io
   ```

5. Start the development server:
   ```bash
   bun run dev
   ```

6. Open your tunnel URL (e.g., `https://your-tunnel.ngrok.io`)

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
2. The app calls `POST /api/auth/sign-in/atproto` and follows the URL it returns
3. ATProto OAuth flow begins:
   - App's metadata is fetched from `/client-metadata.json`
   - App's public key is fetched from `/jwks.json`
   - User is redirected to Bluesky for authorization
4. After approval, Bluesky redirects to `/api/auth/callback/atproto`
5. App creates a session and redirects the user back to the homepage

## Production Deployment

For production:

1. Configure a real database (see [better-auth database docs](https://better-auth.com/docs/concepts/database))
2. Store your private key securely (environment variables, secrets manager)
3. Ensure your domain serves valid HTTPS

## Learn More

- [ATProto OAuth Specification](https://atproto.com/specs/auth)
- [better-auth Documentation](https://better-auth.com)
- [Bluesky OAuth Guide](https://docs.bsky.app/docs/advanced-guides/oauth-client)
