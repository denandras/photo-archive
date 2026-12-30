import fs from "fs";
import path from "path";
import { GetObjectCommand, ListObjectsV2Command } from "@aws-sdk/client-s3";
import { s3Client } from "@/lib/s3";

/* Unlisted share pages (S-40).

   The share JSON is built by scripts/build_manifest.py and is deliberately NOT
   under public/: Next serves public/ as static assets, so a share index there
   is enumerable by anyone (and a public repo makes it worse). Everything about
   a share now lives server-side only:

   - canonical store: the private bucket, under
     media/kepek/Saját képek/_web-archive/shares/<slug>.json (+ index.json),
     written by build_manifest.py. The bucket is not publicly readable, and
     only the app's server code (route handlers, server components) reads it;
   - local mirror: data/shares/ (gitignored) so a dev checkout works without
     depending on the bucket, and so a local build can be probed offline.

   A local file wins when both exist (it is the freshest build on this machine).
   Server-side only — never import this from a client component. */

export type SharePhoto = {
  key: string; // S3 key relative to media/
  name: string;
  time: string;
  width?: number | null;
  height?: number | null;
};

export type ShareFile = { slug: string; folder: string; photos: SharePhoto[] };
export type ShareIndex = { [slug: string]: { folder: string; photos: number } };

const BUCKET = "tb1";
// bucket key prefix, i.e. relative to media/ (the app prepends media/)
export const SHARE_PREFIX = "kepek/Saját képek/_web-archive/shares/";
const S3_PREFIX = `media/${SHARE_PREFIX}`;
const LOCAL_DIR = path.join(process.cwd(), "data", "shares");

// Slugs come from scripts/whitelist.py::slugify -> ascii lowercase alnum and
// dashes. Anything else (including the "__none__" build placeholder, and any
// path-traversal attempt) is not a share and never touches the store.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;

export function isValidSlug(slug: string): boolean {
  return SLUG_RE.test(slug);
}

function fromLocal(name: string): unknown | null {
  try {
    const file = path.join(LOCAL_DIR, name);
    if (!fs.existsSync(file)) return null;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null; // corrupt local file adds nothing
  }
}

async function fromS3(name: string): Promise<unknown | null> {
  try {
    const res = await s3Client.send(
      new GetObjectCommand({ Bucket: BUCKET, Key: `${S3_PREFIX}${name}` })
    );
    const text = await res.Body?.transformToString("utf8");
    return text ? JSON.parse(text) : null;
  } catch (e: unknown) {
    const err = e as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (err?.name === "NoSuchKey" || err?.$metadata?.httpStatusCode === 404) return null;
    // A real outage must not masquerade as "no such share" in the logs.
    console.error(`share store: s3 read of ${name} failed:`, err?.name);
    return null;
  }
}

async function readShareJson(name: string): Promise<unknown | null> {
  const local = fromLocal(name);
  if (local !== null) return local;
  return fromS3(name);
}

export async function loadShare(slug: string): Promise<ShareFile | null> {
  if (!isValidSlug(slug)) return null;
  const raw = await readShareJson(`${slug}.json`);
  if (!raw || typeof raw !== "object") return null;
  const rec = raw as { folder?: unknown; photos?: unknown };
  return {
    slug,
    folder: typeof rec.folder === "string" ? rec.folder : "",
    photos: Array.isArray(rec.photos) ? (rec.photos as SharePhoto[]) : [],
  };
}

export async function loadShareIndex(): Promise<ShareIndex> {
  const raw = await readShareJson("index.json");
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: ShareIndex = {};
  for (const [slug, meta] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidSlug(slug)) continue;
    const m = (meta || {}) as { folder?: unknown; photos?: unknown };
    out[slug] = {
      folder: typeof m.folder === "string" ? m.folder : "",
      photos: typeof m.photos === "number" ? m.photos : 0,
    };
  }
  return out;
}

/* Every slug that has a share file, local mirror and bucket combined. */
export async function listShareSlugs(): Promise<string[]> {
  const slugs = new Set<string>();

  try {
    for (const name of fs.readdirSync(LOCAL_DIR)) {
      if (!name.endsWith(".json") || name === "index.json") continue;
      const slug = name.slice(0, -5);
      if (isValidSlug(slug)) slugs.add(slug);
    }
  } catch {
    // no local mirror -> bucket only
  }

  try {
    const res = await s3Client.send(
      new ListObjectsV2Command({ Bucket: BUCKET, Prefix: S3_PREFIX, MaxKeys: 1000 })
    );
    for (const obj of res.Contents ?? []) {
      const base = (obj.Key ?? "").slice(S3_PREFIX.length);
      if (!base.endsWith(".json") || base.includes("/")) continue;
      const slug = base.slice(0, -5);
      if (slug !== "index" && isValidSlug(slug)) slugs.add(slug);
    }
  } catch (e: unknown) {
    const err = e as { name?: string };
    console.error("share store: s3 list failed:", err?.name);
  }

  return [...slugs].sort();
}

export async function loadAllShares(): Promise<ShareFile[]> {
  const out: ShareFile[] = [];
  for (const slug of await listShareSlugs()) {
    const share = await loadShare(slug);
    if (share) out.push(share);
  }
  return out;
}
