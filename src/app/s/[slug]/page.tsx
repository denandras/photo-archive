import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import ShareGallery from "@/components/ShareGallery";
import { SiteHeader } from "@/components/Header";
import { SiteFooter } from "@/components/Footer";
import BuildWatchdog from "@/components/BuildWatchdog";
import { shareDownloadSig } from "@/lib/s3";
import { loadShare, isValidSlug, type SharePhoto } from "@/lib/shares";

const BROWSER_EXTS = new Set(["jpg", "jpeg", "png", "webp", "gif", "avif", "heic", "heif"]);

// HEIC originals don't render outside iOS Safari — display + download the
// JPEG rendition the thumb builder publishes at media/fulls/<key>.jpg.
function fullKeyOf(p: SharePhoto): string {
  const ext = p.key.split(".").pop()?.toLowerCase() || "";
  return ext === "heic" || ext === "heif" ? `kepek/Saját képek/_web-archive/fulls/${p.key}.jpg` : p.key;
}

// S-40: the page is request-dependent by design (reads the share from the
// server-side store, never prerendered). Cache Components requires opting the
// segment out of instant-navigation validation to allow that blocking render.
export const instant = false;

// S-40: shares are server-side data only (private bucket + data/shares mirror),
// never a repo file, so there is nothing to enumerate at build time.
// cacheComponents forbids an EMPTY generateStaticParams — the placeholder keeps
// the build green and 404s; every real slug renders on request (see below).
export function generateStaticParams() {
  return [{ slug: "__none__" }];
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  // Metadata renders in the prerender pass too; stop it at request time before
  // touching the share store (the S3 SDK calls crypto.randomUUID(), which
  // Cache Components rejects while prerendering).
  await connection();
  // Invalid slugs (the "__none__" build placeholder, any path-ish attempt)
  // never reach the share store.
  if (!isValidSlug(slug)) notFound();
  const share = await loadShare(slug);
  if (!share) notFound();
  // NB: under Cache Components the PPR shell flushes before the page resolves,
  // so a missing share still answers HTTP 200 with the 404 UI in the body
  // (unchanged since b52); only the prerendered placeholder is a real 404.
  return {
    title: `${share.folder} — photo share`,
    description: "Shared photo folder",
  };
}

const mediaUrl = (key: string) => `/api/media?key=${encodeURIComponent(key)}`;

export default async function SharePage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;

  // S-40: never prerender or cache a share page. connection() stops prerender
  // here, so every request reads the share fresh — a share edited or removed
  // in the bucket is reflected immediately instead of baking an old photo list
  // (or a revoked shoot) into a cached page.
  await connection();
  const share = await loadShare(slug);
  if (!share) notFound();

  const photos = share.photos
    .filter((p) => BROWSER_EXTS.has(p.key.split(".").pop()?.toLowerCase() || ""))
    .map((p) => {
      const ext = p.key.split(".").pop()?.toLowerCase() || "";
      // download name: keep the original basename but make HEIC land as a .jpg
      const dlName =
        ext === "heic" || ext === "heif"
          ? `${p.key.split("/").pop()}.jpg`
          : p.key.split("/").pop() || "photo.jpg";
      const dlKey = fullKeyOf(p);
      // A save needs a signature minted here (server-side secret) — /api/media
      // refuses a bare `dl=` from anyone else (b67). S-42: without
      // SHARE_DL_SECRET there is no signature, so no save link is offered.
      const sig = shareDownloadSig(dlKey, dlName);
      const dl = sig
        ? `/api/media?key=${encodeURIComponent(dlKey)}&dl=${encodeURIComponent(dlName)}` +
          `&sig=${encodeURIComponent(sig)}`
        : null;
      return {
        src: mediaUrl(`kepek/Saját képek/_web-archive/thumbs/${p.key}`),
        full: mediaUrl(fullKeyOf(p)),
        dl,
        key: p.key,
        name: dlName,
        w: p.width || 600,
        h: p.height || 400,
      };
    });

  return (
    <main className="min-h-screen bg-black text-white overflow-x-hidden">
      <BuildWatchdog />
      <SiteHeader />
      <div className="pb-32">
        <ShareGallery photos={photos} slug={slug} />
      </div>
      <SiteFooter />
    </main>
  );
}
