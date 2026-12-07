import { NextRequest, NextResponse } from "next/server";
import { checkPassword, makeToken, ADMIN_COOKIE, ADMIN_MAX_AGE } from "@/lib/admin";

/* Simple brute-force brake: 8 failed attempts per IP per 10 minutes. Vercel
   instances are ephemeral, so this is a speed bump, not a fortress — the
   password is the real gate. */
const WINDOW_MS = 10 * 60 * 1000;
const MAX_FAILS = 8;
const fails = new Map<string, number[]>();

function tooMany(ip: string): boolean {
  const now = Date.now();
  const list = (fails.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  fails.set(ip, list);
  return list.length >= MAX_FAILS;
}
function recordFail(ip: string) {
  const now = Date.now();
  const list = (fails.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  list.push(now);
  fails.set(ip, list);
}

export async function POST(request: NextRequest) {
  if (!process.env.ADMIN_PASSWORD) {
    return NextResponse.json({ error: "Admin not configured" }, { status: 503 });
  }
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0].trim() ||
    request.headers.get("x-real-ip") ||
    "unknown";
  if (tooMany(ip)) {
    return NextResponse.json({ error: "Too many attempts, wait a few minutes" }, { status: 429 });
  }

  const body = await request.json().catch(() => null);
  const password = typeof body?.password === "string" ? body.password : "";

  if (!checkPassword(password)) {
    recordFail(ip);
    return NextResponse.json({ error: "Wrong password" }, { status: 401 });
  }

  const token = makeToken();
  if (!token) {
    return NextResponse.json({ error: "Admin not configured" }, { status: 503 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(ADMIN_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: ADMIN_MAX_AGE,
  });
  return res;
}
