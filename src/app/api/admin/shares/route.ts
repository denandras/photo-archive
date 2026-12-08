import { NextResponse } from "next/server";
import fs from "fs";
import path from "path";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";
import { cookies } from "next/headers";

/* Owner-only share dashboard data: the share pages built by build_manifest.py
   (public/shares/index.json + <slug>.json). Answers 401 without the admin
   cookie — the share list itself is unlisted, not public. */

type SharePhoto = { key: string; time: string };
type Index = { [slug: string]: { folder: string; photos: number } };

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
  return NextResponse.json({ shares }, { headers: { "Cache-Control": "no-store" } });
}
