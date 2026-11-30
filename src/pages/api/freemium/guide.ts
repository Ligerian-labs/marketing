export const prerender = false;
import type { APIRoute } from "astro";
import { Resend } from "resend";
import { GUIDE } from "../../../lib/guide.ts";
import { createLimiter, handleGuideRequest, type GuideDeps } from "../../../lib/guide-server.ts";
import { parseServiceAccount, saveContact, type ServiceAccount } from "../../../lib/google-contacts.ts";
import { SITE } from "../../../../scripts/server/urls.mjs";

// Built on demand: the Resend constructor throws when the key is missing.
let resend: Resend | null = null;
function sender(): GuideDeps["send"] {
  const key = process.env.RESEND_API_KEY;
  if (!key) return null;
  resend ??= new Resend(key);
  const client = resend;
  return async (mail) => {
    // Resend reports API failures in `error` instead of throwing.
    const { error } = await client.emails.send(mail);
    if (error) throw new Error(error.message);
  };
}

// Read once: a key that does not parse is reported at each request, not hidden.
let account: ServiceAccount | null | undefined;
function contacts(): GuideDeps["saveContact"] {
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_KEY;
  const user = process.env.GOOGLE_CONTACTS_USER;
  if (!raw || !user) return null;
  if (account === undefined) {
    try {
      account = parseServiceAccount(raw);
    } catch {
      account = null;
    }
  }
  if (account === null) return () => Promise.reject(new Error("GOOGLE_SERVICE_ACCOUNT_KEY is not a service account key"));
  const key = account;
  return (email, note) => saveContact({ email, label: GUIDE.contactLabel, note }, { account: key, user, fetch });
}

// An address gets the guide at most 3 times a day; one visitor asks at most 10 times an hour.
const perEmail = createLimiter(3, 24 * 60 * 60 * 1000);
const perVisitor = createLimiter(10, 60 * 60 * 1000);

export const POST: APIRoute = ({ request, clientAddress }) =>
  handleGuideRequest(request, {
    siteUrl: process.env.PUBLIC_SITE_URL || SITE,
    linkSecret: process.env.GUIDE_LINK_SECRET || null,
    send: sender(),
    saveContact: contacts(),
    limited: (key) => (key.startsWith("email:") ? perEmail(key) : perVisitor(key)),
    clientAddress,
  });
