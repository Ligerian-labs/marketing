export const prerender = false;
import type { APIRoute } from "astro";
import { contactSaver, mailSender } from "../../../lib/freemium-services.ts";
import { GUIDE } from "../../../lib/guide.ts";
import { readGuidePdf, serverFileEnv } from "../../../lib/guide-file.ts";
import { createLimiter, handleGuideRequest } from "../../../lib/guide-server.ts";
import { SITE } from "../../../../scripts/server/urls.mjs";

// An address gets the guide at most 3 times a day, one visitor asks at most 10
// times an hour, and the site sends at most 300 guides a day.
const DAY_MS = 24 * 60 * 60 * 1000;
const limits = {
  address: createLimiter(3, DAY_MS),
  visitor: createLimiter(10, 60 * 60 * 1000),
  total: createLimiter(300, DAY_MS),
};

/**
 * The address our own proxy saw. It appends that address to X-Forwarded-For,
 * so the last entry is the one a client cannot make up; the first one can be.
 */
function visitorAddress(request: Request, socketAddress: string): string {
  return request.headers.get("x-forwarded-for")?.split(",").at(-1)?.trim() || socketAddress;
}

export const POST: APIRoute = ({ request, clientAddress }) =>
  handleGuideRequest(request, {
    siteUrl: process.env.PUBLIC_SITE_URL || SITE,
    linkSecret: process.env.GUIDE_LINK_SECRET || null,
    send: mailSender(),
    ready: async () => (await readGuidePdf(serverFileEnv())) !== null,
    saveContact: contactSaver(GUIDE.contactLabel),
    limits,
    clientAddress: visitorAddress(request, clientAddress),
  });
