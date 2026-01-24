import { createJwks } from "atproto-better-auth";
import { authOptions } from "@/lib/auth";

export async function GET() {
  const jwks = createJwks(authOptions.privateKey);
  
  return Response.json(jwks, {
    headers: {
      "Content-Type": "application/json",
    },
  });
}
