/**
 * Mail and Google Contacts as the freemium routes use them, built from the
 * server's variables. Shared by the guide and the unsubscribe routes.
 */
import { Resend } from "resend";
import { parseServiceAccount, saveContact, type ServiceAccount } from "./google-contacts.ts";
import type { Mail } from "./guide-server.ts";

// Built on demand: the Resend constructor throws when the key is missing.
let resend: Resend | null = null;

/** Sends one email through Resend; null when `RESEND_API_KEY` is not set. */
export function mailSender(): ((mail: Mail) => Promise<unknown>) | null {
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

/** Puts an address under `label` in the Workspace user's contacts; null when Google is not configured. */
export function contactSaver(label: string, options: { everyMatch?: boolean } = {}): ((email: string, note: string) => Promise<unknown>) | null {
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
  return (email, note) => saveContact({ email, label, note, ...options }, { account: key, user, fetch });
}
