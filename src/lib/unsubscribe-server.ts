/**
 * Server side of the one-click unsubscribe. The route in
 * `src/pages/api/freemium/unsubscribe.ts` only wires in the environment.
 *
 * A POST with a valid link puts the address under the Google Contacts label
 * that the sending app leaves out of every send. When Google cannot take it,
 * the owner is told by email to add it by hand; when that fails too, the reply
 * says so, and the reader knows it did not work.
 *
 * A GET never unsubscribes anybody: mail security scanners follow every link
 * of an email. It leads to the page, where a person presses the button.
 */
import type { KeyObject } from "node:crypto";
import { BodyTooLarge, escapeHtml, readBounded } from "./contact-server.ts";
import { fail, GUIDE_FROM, OWNER, reasonOf, reply, within, type Limiter, type Mail } from "./guide-server.ts";
import { TOKEN_SHAPE, UNSUBSCRIBE, UNSUBSCRIBE_BODY_BYTES } from "./unsubscribe.ts";
import { verifyUnsubscribeToken } from "./unsubscribe-token.ts";

export interface UnsubscribeDeps {
  /** Checks the links; null when `UNSUBSCRIBE_PUBLIC_KEY` is set to something that is not a key. */
  publicKey: KeyObject | null;
  /** Puts the address under the label; null when Google is not configured. */
  saveContact: ((email: string, note: string) => Promise<unknown>) | null;
  /** Sends one email; null when email is not configured. */
  send: ((mail: Mail) => Promise<unknown>) | null;
  /**
   * Counts requests per address. Not per visitor: a mail program posts from its
   * own servers for all of its users, and a link only works for its own address.
   */
  limiter: Limiter;
  /** Longest wait for the owner's email to leave. */
  timeoutMs?: number;
  /** Longest wait for Google Contacts before the owner is told instead. */
  saveTimeoutMs?: number;
  now?: () => Date;
  log?: Pick<Console, "warn" | "error" | "info">;
}

/** Sent to the owner when Google Contacts could not take an address: this email is then the record. */
export function buildUnsubscribeAlert(email: string, reason: string, when: Date): Mail {
  const label = UNSUBSCRIBE.contactLabel;
  return {
    from: GUIDE_FROM,
    to: [OWNER],
    subject: "Désinscription : un contact à ajouter à la main",
    text: `${email} a demandé à ne plus recevoir nos e-mails le ${when.toISOString()}. L'adresse n'a pas pu être ajoutée au libellé « ${label} » de Google Contacts.\n\nRaison : ${reason}\n\nAjoutez-la à ce libellé à la main : tant qu'elle n'y est pas, elle reçoit encore les envois.`,
    html: `<p><strong>${escapeHtml(email)}</strong> a demandé à ne plus recevoir nos e-mails le ${when.toISOString()}. L'adresse n'a pas pu être ajoutée au libellé «&nbsp;${escapeHtml(label)}&nbsp;» de Google Contacts.</p><p>Raison : ${escapeHtml(reason)}</p><p>Ajoutez-la à ce libellé à la main : tant qu'elle n'y est pas, elle reçoit encore les envois.</p>`,
  };
}

/**
 * The token of the link, else the field `t` of the body. A mail program posts
 * `List-Unsubscribe=One-Click` to the link itself (RFC 8058), so with a token
 * in the link the body is not read at all, whatever its type.
 */
async function tokenOf(request: Request): Promise<string | null> {
  const linked = new URL(request.url).searchParams.get("t");
  if (linked !== null) return linked;
  const body = (await readBounded(request, UNSUBSCRIBE_BODY_BYTES)).trim();
  if (!body.startsWith("{")) return new URLSearchParams(body).get("t");
  try {
    const field = (JSON.parse(body) as Record<string, unknown>).t;
    return typeof field === "string" ? field : null;
  } catch {
    return null;
  }
}

export async function handleUnsubscribe(request: Request, deps: UnsubscribeDeps): Promise<Response> {
  const log = deps.log ?? console;

  if (!deps.publicKey) {
    log.error("[UNSUBSCRIBE] request refused: UNSUBSCRIBE_PUBLIC_KEY is not an Ed25519 public key");
    return fail(503, "unavailable", "La désinscription est momentanément indisponible.");
  }

  let token: string | null;
  try {
    token = await tokenOf(request);
  } catch (err) {
    if (err instanceof BodyTooLarge) return fail(413, "payload_too_large", "La demande est trop volumineuse.");
    throw err;
  }
  const email = verifyUnsubscribeToken(token, deps.publicKey);
  if (!email) return fail(400, "invalid_token", "Ce lien de désinscription n'est pas valide.");

  // A valid link can be replayed: each address gets a few tries an hour, so
  // one link cannot keep Google Contacts or the owner's mailbox busy.
  if (deps.limiter.over(email)) {
    return fail(429, "too_many_requests", "Trop de demandes pour cette adresse. Réessayez dans une heure.");
  }
  deps.limiter.record(email);

  const now = deps.now?.() ?? new Date();
  const note = `A demandé à ne plus recevoir les e-mails de Ligerian Labs le ${now.toISOString().slice(0, 10)}, par le lien de désinscription d'un e-mail.`;

  // The reply is the same whether the address was known or not, and the logs
  // carry neither the address nor the link.
  try {
    const saving = deps.saveContact ? deps.saveContact(email, note) : Promise.reject(new Error("Google Contacts is not configured"));
    log.info(`[UNSUBSCRIBE] contact ${String(await within(saving, deps.saveTimeoutMs ?? 12000, "contact save"))}`);
  } catch (err) {
    const reason = reasonOf(err);
    log.error(`[UNSUBSCRIBE] contact not labelled: ${reason}`);
    try {
      if (!deps.send) throw new Error("RESEND_API_KEY is not set");
      await within(deps.send(buildUnsubscribeAlert(email, reason, now)), deps.timeoutMs ?? 10000, "owner alert");
      log.warn("[UNSUBSCRIBE] the owner was told by email to add the address by hand");
    } catch (alertErr) {
      log.error(`[UNSUBSCRIBE] request refused: the address could not be recorded anywhere (${reasonOf(alertErr)})`);
      return fail(503, "not_saved", "Votre désinscription n'a pas pu être enregistrée. Réessayez dans un instant.");
    }
  }

  return reply(200, { ok: true });
}

/** Where a GET goes: the page, with the token when it at least looks like one. */
export function redirectToUnsubscribePage(request: Request): Response {
  const token = new URL(request.url).searchParams.get("t") ?? "";
  const location = TOKEN_SHAPE.test(token) ? `${UNSUBSCRIBE.pagePath}?t=${token}` : UNSUBSCRIBE.pagePath;
  return new Response(null, { status: 303, headers: { Location: location, "Cache-Control": "no-store" } });
}
