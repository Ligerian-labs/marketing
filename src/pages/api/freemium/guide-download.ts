export const prerender = false;
import type { APIRoute } from "astro";
import { join } from "node:path";
import { GUIDE } from "../../../lib/guide.ts";
import { readGuidePdf } from "../../../lib/guide-file.ts";
import { verifyDownloadToken } from "../../../lib/guide-link.ts";

/** The link from the email. Anything but a valid link goes back to the page, which says why. */
export const GET: APIRoute = async ({ url, redirect }) => {
  const secret = process.env.GUIDE_LINK_SECRET;
  const verdict = secret ? verifyDownloadToken(secret, url.searchParams.get("t"), new Date()) : "invalid";
  if (verdict !== "valid") return redirect(`${GUIDE.pagePath}?lien=${verdict === "expired" ? "expire" : "invalide"}`, 302);

  const pdf = await readGuidePdf({
    token: process.env.GITHUB_CONTENT_TOKEN || null,
    cacheDir: join(process.cwd(), "data", "freemium-cache"),
    fetch,
  });
  if (!pdf) return redirect(`${GUIDE.pagePath}?lien=indisponible`, 302);

  return new Response(pdf, {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": String(pdf.byteLength),
      "Content-Disposition": `attachment; filename="${GUIDE.fileName}"`,
      "Cache-Control": "private, no-store",
      "X-Robots-Tag": "noindex",
    },
  });
};
