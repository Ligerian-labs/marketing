/**
 * Download links sent by email. A link carries its expiry and a signature, so
 * the server keeps no list of links and only someone who received the email
 * (or was forwarded it) can fetch the PDF.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { GUIDE } from "./guide.ts";

const DAY_MS = 24 * 60 * 60 * 1000;

function signature(secret: string, expires: number): string {
  return createHmac("sha256", secret).update(`${GUIDE.contentPath}:${expires}`).digest("base64url");
}

export function signDownloadToken(secret: string, now: Date): string {
  const expires = now.getTime() + GUIDE.linkDays * DAY_MS;
  return `${expires}.${signature(secret, expires)}`;
}

export type TokenVerdict = "valid" | "expired" | "invalid";

export function verifyDownloadToken(secret: string, token: string | null, now: Date): TokenVerdict {
  const match = /^(\d{13})\.([A-Za-z0-9_-]{43})$/.exec(token ?? "");
  if (!match) return "invalid";
  const expires = Number(match[1]);
  const given = Buffer.from(match[2]);
  const expected = Buffer.from(signature(secret, expires));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return "invalid";
  return expires > now.getTime() ? "valid" : "expired";
}

export function downloadUrl(siteUrl: string, token: string): string {
  const url = new URL(GUIDE.downloadPath, siteUrl);
  url.searchParams.set("t", token);
  return url.href;
}
