import { NextRequest, NextResponse } from "next/server";
import { GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { s3Client, fullKeyOf, isPrivate, downloadNameOf, contentDisposition } from "@/lib/s3";
import { verifyToken, ADMIN_COOKIE } from "@/lib/admin";

/* Admin-only full-size download of the photo open in the lightbox.
   Answers the same presigned 307 as /api/media, but pins
   Content-Disposition: attachment — and refuses without the admin cookie,
   so the archive's originals stay off the public surface. */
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
    const command = new GetObjectCommand({
      Bucket: "tb1",
      Key: `media/${fullKeyOf(key)}`,
      ResponseCacheControl: "public, max-age=31536000, immutable",
      ResponseContentDisposition: contentDisposition(downloadNameOf(key)),
    });
    const url = await getSignedUrl(s3Client, command, { expiresIn: 3600 });
    return new NextResponse(null, {
      status: 307,
      headers: {
        Location: url,
        "Cache-Control": "private, max-age=300",
      },
    });
  } catch (e: any) {
    console.error("S3 Error:", e);
    return NextResponse.json({ error: e.message }, { status: 500 });
  }
}
