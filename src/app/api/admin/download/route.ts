import { NextRequest, NextResponse } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { Readable } from "node:stream";
import { s3Client, fullKeyOf, isPrivate, downloadNameOf, contentDisposition } from "@/lib/s3";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";

/* Admin-only full-size download of the photo open in the lightbox.

   b71 (2026-12-13): this route STREAMS the object from the origin instead of
   answering a presigned 307. The redirect made the browser chase
   s3.tb1.denandras.cloud itself, and a download that leaves the site's origin
   fails opaquely ("Failed — Check your internet connection") whenever that
   cross-origin hop breaks — the page can never see why. Same-origin bytes cost
   a little Vercel egress and buy a download that either works or returns a real
   HTTP status.

   Auth and the private-marker refusal are unchanged: without the admin cookie
   this answers 401, and `.p` paths stay 404. */

/* next.config uses cacheComponents, which forbids route segment config
   (`runtime`/`dynamic`) — the streaming handler works without it. */

export async function GET(request: NextRequest) {
  const token = request.cookies.get(ADMIN_COOKIE)?.value;
  if (!verifyToken(token)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { searchParams } = new URL(request.url);
  const key = searchParams.get("key");
  if (!key || key.includes("..")) {
    return NextResponse.json({ error: "Missing key" }, { status: 400 });
  }
  if (isPrivate(key)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  try {
    const res = await s3Client.send(
      new GetObjectCommand({ Bucket: "tb1", Key: `media/${fullKeyOf(key)}` })
    );
    if (!res.Body) {
      return NextResponse.json({ error: "Empty object" }, { status: 502 });
    }
    const stream = Readable.toWeb(res.Body as Readable) as ReadableStream;
    return new NextResponse(stream, {
      status: 200,
      headers: {
        "Content-Type": res.ContentType || "application/octet-stream",
        ...(res.ContentLength ? { "Content-Length": String(res.ContentLength) } : {}),
        "Content-Disposition": contentDisposition(downloadNameOf(key)),
        // Originals stay out of shared caches on the public edge.
        "Cache-Control": "private, no-store",
      },
    });
  } catch (e: any) {
    console.error("S3 Error:", e);
    const status = e?.$metadata?.httpStatusCode === 404 ? 404 : 502;
    return NextResponse.json({ error: e?.message || "S3 error" }, { status });
  }
}
