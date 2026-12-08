import fs from "fs";
import path from "path";

/* "Ready to share" folders for the admin dashboard.

   The archive grid is the PUBLIC list: every folder rendered on the landing
   page (public/manifest.json) is by definition already public. A folder that
   holds photos but is NOT in that manifest is unpublished — the place a
   private shoot lives — and an unlisted share page is how such a folder
   reaches exactly one person.

   Server-side only (reads the built manifest from disk). */

type ManifestPhoto = { key: string; time?: string };
type Manifest = { years?: { [year: string]: { [day: string]: ManifestPhoto[] } } };

type Ready = {
  folder: string; // key relative to `kepek/`, e.g. "2026/2026-12-01 Anna"
  photos: number;
  span: string; // "2026-12-01" or "2026-12-01 → 2026-12-03"
  suggested: string; // slug the sync would derive from the folder name
  line: string; // the exact line to paste into share-list.txt
};

const SCAN = "kepek/";

function folderOf(key: string): string | null {
  // keys look like "kepek/Saját képek/2026/2026-12-01 Anna/DSCF1234.heic"
  const parts = key.split("/");
  if (parts.length < 5) return null;
  if (parts[0] !== "Saját képek") return null;
  const year = parts[1];
  if (!/^\d{4}$/.test(year)) return null;
  const day = parts[2];
  if (!/^\d{4}-\d{2}-\d{2}/.test(day)) return null;
  if (day.endsWith(".p")) return null; // private marker: never shareable as-is
  return `${year}/${day}`;
}

/* Mirrors scripts/whitelist.py::slugify — accent-folded, ascii, hyphenated. */
export function slugify(name: string): string {
  const folded = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
  let out = "";
  for (const ch of folded.toLowerCase()) {
    if (/[a-z0-9]/.test(ch)) out += ch;
    else if (out && !out.endsWith("-")) out += "-";
  }
  return out.replace(/^-+|-+$/g, "") || "shared";
}

export function loadReadyFolders(sharedFolders: string[]): Ready[] {
  const file = path.join(process.cwd(), "public", "manifest.json");
  let manifest: Manifest = {};
  try {
    manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Manifest;
  } catch {
    return [];
  }
  const images: ManifestPhoto[] = [];
  for (const days of Object.values(manifest.years || {})) {
    for (const list of Object.values(days || {})) {
      if (Array.isArray(list)) images.push(...list);
    }
  }

  const shared = new Set(sharedFolders.map((f) => f.replace(/^\/+|\/+$/g, "")));
  const groups = new Map<string, string[]>(); // folder -> times

  for (const img of images) {
    if (!img?.key || !img.key.startsWith(SCAN)) continue;
    const rel = img.key.slice(SCAN.length);
    const folder = folderOf(rel);
    if (!folder) continue;
    if (shared.has(folder)) continue;
    const list = groups.get(folder) || [];
    if (img.time) list.push(img.time);
    groups.set(folder, list);
  }

  const out: Ready[] = [];
  for (const [folder, times] of groups) {
    times.sort();
    const first = times[0]?.slice(0, 10);
    const last = times[times.length - 1]?.slice(0, 10);
    const span = !first ? "no dates" : !last || last === first ? first : `${first} → ${last}`;
    const suggested = slugify(folder.split("/").pop() || folder);
    out.push({
      folder,
      photos: times.length,
      span,
      suggested,
      line: `${suggested}: ${folder}`,
    });
  }
  out.sort((a, b) => b.folder.localeCompare(a.folder));
  return out;
}
