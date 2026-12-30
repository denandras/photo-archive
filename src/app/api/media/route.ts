import { timingSafeEqual } from "crypto";
import { NextRequest, NextResponse } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3Client, isPrivate, shareDownloadSig } from "@/lib/s3";
import { publishedKeys } from "@/lib/published";

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);
  const key = searchParams.get("key");

  if (!key) {
    return NextResponse.json({ error: "Missing key" }, { status: 400 });
  }

  if (key.includes("..")) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  if (isPrivate(key)) {
    // Private marker on any path component (folder or file): not on the site.
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // S-39/S-41: only keys the public gallery or an active share page publishes
  // (their originals, thumbs and HEIC full renditions) may be presigned.
  // Anything else — unpublished folders, the whitelist txts under lists/ — 404s.
  if (!(await publishedKeys()).has(key)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  // Presigned redirect: the browser pulls the bytes straight from the origin,
  // so nothing transits Vercel except this tiny signed URL. The origin's
  // response is authoritative — thumbs carry immutable caching set at upload,
  // and the presign pins the same cache policy for originals.
  // b67: `dl=` is a save ONLY with a valid share signature (`s=`), which the
  // share pages compute server-side per key+filename. Without it this public
  // route serves inline display only, so a crafted ?dl= link can no longer
  // pull the archive's originals down. Owner downloads use /api/admin/download.
  const dlName = (searchParams.get("dl") || "").slice(0, 200);
  const sig = searchParams.get("sig") || "";
  // S-42: fail closed. No SHARE_DL_SECRET => shareDownloadSig is null and no
  // `dl=` is ever honoured; a present signature must be non-empty and match
  // byte-for-byte under constant-time compare.
  const expectedBuf = dlName ? shareDownloadSig(key, dlName) : null;
  const sigBuf = Buffer.from(sig);
  const allowDl =
    !!dlName &&
    expectedBuf !== null &&
    sig.length > 0 &&
    sigBuf.length === Buffer.byteLength(expectedBuf) &&
    timingSafeEqual(sigBuf, Buffer.from(expectedBuf));
  const safeDl = allowDl
    ? dlName.replace(/[^\w.\- ()]/g, "_").slice(0, 120)
    : "";
  try {
    const command = new GetObjectCommand({
      Bucket: "tb1",
      Key: `media/${key}`,
      ResponseCacheControl: "public, max-age=31536000, immutable",
      ...(safeDl
        ? { ResponseContentDisposition: `attachment; filename="${safeDl}"` }
        : {}),
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: 3600 });
    return new NextResponse(null, {
      status: 307,
      headers: {
        Location: url,
        // brief browser cache of the redirect itself; the signature outlives it
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (e: any) {
    console.error("S3 Error:", e);
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
