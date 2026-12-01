export const prerender = false;
import type { KeyObject } from "node:crypto";
import type { APIRoute } from "astro";
import { contactSaver, mailSender } from "../../../lib/freemium-services.ts";
import { createLimiter } from "../../../lib/guide-server.ts";
import { UNSUBSCRIBE } from "../../../lib/unsubscribe.ts";
import { handleUnsubscribe, redirectToUnsubscribePage } from "../../../lib/unsubscribe-server.ts";
import { parsePublicKey, UNSUBSCRIBE_PUBLIC_KEY } from "../../../lib/unsubscribe-token.ts";

// Read once. The key in the code is the sending app's; the variable replaces it
// in tests. A variable that is not a key is reported at each request, not hidden.
let key: KeyObject | null | undefined;
function publicKey(): KeyObject | null {
  if (key === undefined) {
    try {
      key = parsePublicKey(process.env.UNSUBSCRIBE_PUBLIC_KEY || UNSUBSCRIBE_PUBLIC_KEY);
    } catch {
      key = null;
    }
  }
  return key;
}

// One address is handled at most 5 times an hour.
const limiter = createLimiter(5, 60 * 60 * 1000);

/**
 * Called by mail programs from their own "unsubscribe" button (RFC 8058) and by
 * the page's button. The signed token is the only proof asked for.
 */
export const POST: APIRoute = ({ request }) =>
  handleUnsubscribe(request, {
    publicKey: publicKey(),
    saveContact: contactSaver(UNSUBSCRIBE.contactLabel, { everyMatch: true }),
    send: mailSender(),
    limiter,
  });

/** Never unsubscribes: a scanner that follows the link only reaches the page. */
export const GET: APIRoute = ({ request }) => redirectToUnsubscribePage(request);
