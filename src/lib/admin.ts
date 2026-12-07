import crypto from "crypto";

/* Admin session for the photo archive: one password (ADMIN_PASSWORD env),
   one year of trust. The cookie carries an HMAC-signed expiry stamp, so no
   server-side store is needed and Vercel's ephemeral instances agree. */

export const ADMIN_COOKIE = "pa_admin";
export const ADMIN_MAX_AGE = 365 * 24 * 60 * 60; // one year, in seconds

function sessionSecret(): string | null {
  return process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || null;
}

const sha256 = (s: string) => crypto.createHash("sha256").update(s).digest();

export function checkPassword(input: string): boolean {
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || !input) return false;
  // hash first: equal-length buffers, no length leak
  return crypto.timingSafeEqual(sha256(input), sha256(expected));
}

export function makeToken(): string | null {
  const secret = sessionSecret();
  if (!secret) return null;
  const exp = Date.now() + ADMIN_MAX_AGE * 1000;
  const payload = String(exp);
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token: string | undefined | null): boolean {
  const secret = sessionSecret();
  if (!secret || !token) return false;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return false;
  const exp = Number(payload);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const want = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
