import { createClientMetadata } from "atproto-better-auth";
import { authOptions } from "@/lib/auth";

export async function GET() {
  const metadata = createClientMetadata(authOptions);
  
  return Response.json(metadata, {
    headers: {
      "Content-Type": "application/json",
    },
  });
}
