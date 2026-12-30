import { NextResponse } from "next/server";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";
import { cookies } from "next/headers";
import { loadReadyFolders } from "@/lib/ready-shares";
import { loadShareIndex, loadShare } from "@/lib/shares";

/* Owner-only share dashboard data: the share pages built by build_manifest.py.
   Shares are read from the server-side share store (S-40: private bucket +
   data/shares mirror — never public/ static files). Answers 401 without the
   admin cookie — the share list itself is unlisted, not public. */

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

  const index = await loadShareIndex();

  const origin = new URL(request.url).origin;
  const shares = await Promise.all(
    Object.entries(index).map(async ([slug, meta]) => {
      let first: string | null = null;
      let last: string | null = null;
      const file = await loadShare(slug);
      const times = (file?.photos || []).map((p) => p.time).filter(Boolean).sort();
      if (times.length) {
        first = times[0].slice(0, 10);
        last = times[times.length - 1].slice(0, 10);
      }
      return {
        slug,
        folder: meta.folder,
        photos: meta.photos,
        first,
        last,
        url: `${origin}/s/${slug}`,
      };
    })
  );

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
