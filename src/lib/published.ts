import { loadManifest } from "@/lib/manifest";
import { loadAllShares } from "@/lib/shares";

/* The set of media keys that are actually PUBLISHED, for /api/media (S-39,
   S-41). "Not linked" must mean "not readable": anything not rendered by the
   public gallery or an active share page is refused at the door, so
   unpublishing revokes access and the control lists under _web-archive/lists/
   are never served.

   Sources mirror the pages exactly:
   - landing page (src/app/page.tsx): every manifest photo's original key,
     its nested thumb, and for HEIC/HEIF the JPEG full rendition;
   - share page (src/app/s/[slug]/page.tsx): every photo key in the shares
     the share store publishes (S-40: private bucket + data/shares mirror, never
     public/) with the same derived keys. An empty photos array adds nothing.

   Built once per process and cached. */

const ARCHIVE = "kepek/Saját képek/_web-archive";
const HEIC = /\.(heic|heif)$/i;

function addPhotoKeys(keys: Set<string>, key: string | undefined) {
  if (!key) return;
  keys.add(key);
  keys.add(`${ARCHIVE}/thumbs/${key}`);
  if (HEIC.test(key)) keys.add(`${ARCHIVE}/fulls/${key}.jpg`);
}

async function buildPublishedKeys(): Promise<Set<string>> {
  const keys = new Set<string>();

  try {
    const manifest = await loadManifest();
    for (const days of Object.values(manifest.years)) {
      for (const photos of Object.values(days)) {
        for (const p of photos) addPhotoKeys(keys, p?.key);
      }
    }
  } catch {
    // Unreadable manifest publishes nothing.
  }

  // Unlisted shares: same store the share page reads.
  try {
    for (const share of await loadAllShares()) {
      for (const p of share.photos) addPhotoKeys(keys, p?.key);
    }
  } catch {
    // No readable shares -> no share keys.
  }

  return keys;
}

let cached: Promise<Set<string>> | null = null;

export function publishedKeys(): Promise<Set<string>> {
  if (!cached) cached = buildPublishedKeys();
  return cached;
}
