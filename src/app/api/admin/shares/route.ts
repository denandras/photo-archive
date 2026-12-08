import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";
import { cookies } from "next/headers";
import { loadReadyFolders } from "@/lib/ready-shares";

/* Owner-only share dashboard data: the share pages built by build_manifest.py
   (public/shares/index.json + <slug>.json). Answers 401 without the admin
   cookie — the share list itself is unlisted, not public. */

type SharePhoto = { key: string; time: string };
type Index = { [slug: string]: { folder: string; photos: number } };
type Ready = {
  folder: string;
  photos: number;
  span: string;
  suggested: string;
  line: string;
};

export async function GET(request: Request) {
  const token = (await cookies()).get(ADMIN_COOKIE)?.value;
  if (!verifyToken(token)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const dir = path.join(process.cwd(), "public", "shares");
  let index: Index = {};
  try {
    index = JSON.parse(fs.readFileSync(path.join(dir, "index.json"), "utf8")) as Index;
  } catch {
    index = {};
  }

  const origin = new URL(request.url).origin;
  const shares = Object.entries(index).map(([slug, meta]) => {
    let first: string | null = null;
    let last: string | null = null;
    try {
      const file = JSON.parse(
        fs.readFileSync(path.join(dir, `${slug}.json`), "utf8")
      ) as { photos: SharePhoto[] };
      const times = (file.photos || []).map((p) => p.time).filter(Boolean).sort();
      if (times.length) {
        first = times[0].slice(0, 10);
        last = times[times.length - 1].slice(0, 10);
      }
    } catch {
      /* a share whose JSON is gone still shows from the index */
    }
    return {
      slug,
      folder: meta.folder,
      photos: meta.photos,
      first,
      last,
      url: `${origin}/s/${slug}`,
    };
  });

  shares.sort((a, b) => a.slug.localeCompare(b.slug));

  // Folders that could become share pages: every photo folder published in the
  // manifest (the site's own date folders), minus what is already shared. The
  // archive grid is the public list, so anything NOT on it is "not public" —
  // exactly the case for a private shoot that only a link should reach.
  let ready: Ready[] = [];
  try {
    ready = loadReadyFolders(
      Object.values(index).map((m) => m.folder)
    );
  } catch {
    ready = [];
  }

  return NextResponse.json(
    { shares, ready },
    { headers: { "Cache-Control": "no-store" } }
  );
}
