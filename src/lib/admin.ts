import crypto from "crypto";

/* Admin session for the photo archive: one password (ADMIN_PASSWORD env),
   30 days of trust. The cookie carries an HMAC-signed `v<version>.<exp>`
   stamp, so no server-side store is needed and Vercel's ephemeral instances
   agree. Bumping ADMIN_SESSION_VERSION invalidates every issued cookie at
   once without touching the password. */

export const ADMIN_COOKIE = "pa_admin";
export const ADMIN_MAX_AGE = 30 * 24 * 60 * 60; // 30 days, in seconds

function sessionSecret(): string | null {
  return process.env.ADMIN_SESSION_SECRET || process.env.ADMIN_PASSWORD || null;
}

function sessionVersion(): string {
  const raw = (process.env.ADMIN_SESSION_VERSION || "1").trim();
  // accept "2" or "v2"; the payload always carries a single "v" prefix
  const v = raw.replace(/^v/i, "");
  return v || "1";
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
  const payload = `v${sessionVersion()}.${exp}`;
  const sig = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifyToken(token: string | undefined | null): boolean {
  const secret = sessionSecret();
  if (!secret || !token) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false; // old `<exp>.<sig>` cookies are rejected
  const [ver, expStr, sig] = parts;
  if (!ver || !expStr || !sig) return false;
  if (ver !== `v${sessionVersion()}`) return false;
  const exp = Number(expStr);
  if (!Number.isFinite(exp) || exp < Date.now()) return false;
  const payload = `${ver}.${expStr}`;
  const want = crypto.createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(want);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}
