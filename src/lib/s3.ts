import crypto from "crypto";
import { S3Client } from "@aws-sdk/client-s3";

export const S3_CONFIG = {
  endpoint: process.env.S4_ENDPOINT || "https://s3.tb1.denandras.cloud",
  region: "us-east-1",
  credentials: {
    accessKeyId: process.env.S4_ACCESS_KEY_ID || "",
    secretAccessKey: process.env.S4_SECRET_ACCESS_KEY || "",
  },
};

export const s3Client = new S3Client({
  ...S3_CONFIG,
  forcePathStyle: true,
  /* MinIO: the SDK's default flexible checksums attach x-amz-checksum-mode to
     presigned GETs, which MinIO then folds into the signature — URL, HEAD and
     the browser's own ranged GETs all 403 "SignatureDoesNotMatch" while a
     plain full GET still works. Only add checksums when an operation needs
     one. */
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

export const BROWSER_EXTS = new Set([
  "jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif",
]);

// HEIC originals don't render outside iOS Safari — display + download the
// JPEG rendition the thumb builder publishes at media/fulls/<key>.jpg.
export function fullKeyOf(key: string): string {
  const ext = key.split(".").pop()?.toLowerCase() || "";
  return ext === "heic" || ext === "heif" ? `kepek/Saját képek/_web-archive/fulls/${key}.jpg` : key;
}

// A dot + lowercase p on a title marks it private ("date.p" folder, "name.p.jpg"
// file): excluded server-side at every layer, including the media routes.
const IMAGE_EXTS = [".jpg", ".jpeg", ".png", ".webp", ".heic"];

export function isPrivate(key: string): boolean {
  return key.split("/").some((part) => {
    const low = part.toLowerCase();
    for (const ext of IMAGE_EXTS) {
      if (low.endsWith(ext)) {
        part = part.slice(0, -ext.length);
        break;
      }
    }
    return part.endsWith(".p");
  });
}

// Filename a download saves as: the original basename, except HEIC/HEIF
// originals which download as the JPEG rendition's name.
export function downloadNameOf(key: string): string {
  const b = key.split("/").pop() || "photo.jpg";
  return b.replace(/\.(heic|heif)$/i, ".jpg");
}

// ASCII fallback + RFC 5987 UTF-8 filename, so Hungarian accents survive.
export function contentDisposition(name: string): string {
  const ascii = name.replace(/[^\w.\- ()]/g, "_").slice(0, 120);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** Signature for a share-link download: only the share page can mint it (the
    secret lives server-side). Ties the save to one exact key + filename, so
    a bare `?dl=` from anyone else is served inline, never as a download.

    S-42: fails CLOSED. The only accepted secret is the dedicated
    SHARE_DL_SECRET; with none configured this returns null and callers must
    offer no save at all (never `""`, which an unsigned request would match).
    It deliberately does not borrow ADMIN_PASSWORD / ADMIN_SESSION_SECRET: a
    share link must not be derived from the admin credential, and rotating one
    must not break the other. */
export function shareDownloadSig(key: string, name: string): string | null {
  const secret = process.env.SHARE_DL_SECRET || "";
  if (!secret) return null;
  return crypto
    .createHmac("sha256", secret)
    .update(`${key}\n${name}`)
    .digest("base64url")
    .slice(0, 32);
}
