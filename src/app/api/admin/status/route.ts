import { NextRequest } from "next/server";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";

export async function GET(request: NextRequest) {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  return new Response(JSON.stringify({ admin: verifyToken(token) }), {
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
