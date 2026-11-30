/**
 * Server side of the guide request: bounded body read, honeypot, validation,
 * rate limit, then the email with the download link and the Google contact.
 * The route in `src/pages/api/freemium/guide.ts` only wires in the environment.
 *
 * The email is what the visitor is waiting for, so it decides the reply. The
 * contact is the owner's record: when Google cannot take it, the owner gets
 * the address by email instead, and the visitor still gets the guide.
 */
import { BodyTooLarge, escapeHtml, readBounded } from "./contact-server.ts";
import { GUIDE, GUIDE_BODY_BYTES, validateGuideRequest } from "./guide.ts";
import { downloadUrl, signDownloadToken } from "./guide-link.ts";

export interface Mail {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  html: string;
  text: string;
  headers?: Record<string, string>;
}

export interface GuideDeps {
  /** Public origin used in the download link, for example https://ligerianlabs.fr. */
  siteUrl: string;
  /** Signs download links; null when not configured. */
  linkSecret: string | null;
  /** Sends one email; null when email is not configured. */
  send: ((mail: Mail) => Promise<unknown>) | null;
  /** Adds the address to the contact list; null when Google is not configured. */
  saveContact: ((email: string, note: string) => Promise<unknown>) | null;
  /** True when this address or this visitor asked too often. */
  limited: (key: string) => boolean;
  /** Address of the visitor, for the rate limit. */
  clientAddress: string;
  timeoutMs?: number;
  now?: () => Date;
  log?: Pick<Console, "warn" | "error" | "info">;
}

export const GUIDE_FROM = "Ligerian Labs <bonjour@ligerianlabs.fr>";
export const OWNER = "bonjour@ligerianlabs.fr";

const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function fail(status: number, error: string, message: string, fields?: Record<string, string>): Response {
  return reply(status, { ok: false, error, message, ...(fields ? { fields } : {}) });
}

/** Counts events per key in a sliding window, in memory: one server process serves the site. */
export function createLimiter(max: number, windowMs: number, now: () => number = Date.now): (key: string) => boolean {
  const seen = new Map<string, number[]>();
  return (key) => {
    const since = now() - windowMs;
    const recent = (seen.get(key) ?? []).filter((at) => at > since);
    if (recent.length >= max) {
      seen.set(key, recent);
      return true;
    }
    recent.push(now());
    seen.set(key, recent);
    if (seen.size > 5000) for (const [k, times] of seen) if (times.every((at) => at <= since)) seen.delete(k);
    return false;
  };
}

export function buildGuideMail(email: string, link: string): Mail {
  const stop = `mailto:${OWNER}?subject=${encodeURIComponent("Désinscription")}`;
  return {
    from: GUIDE_FROM,
    to: [email],
    replyTo: OWNER,
    subject: `Votre guide : ${GUIDE.title}`,
    headers: { "List-Unsubscribe": `<${stop}>` },
    text: [
      "Bonjour,",
      `Voici le guide que vous avez demandé, « ${GUIDE.title} » :`,
      link,
      `Le lien est valable ${GUIDE.linkDays} jours.`,
      `Les six skills du guide s'installent depuis ce dépôt : ${GUIDE.skillsRepo}`,
      "Vous recevrez aussi les prochains e-mails de Ligerian Labs. Pour ne plus les recevoir, répondez « stop » à ce message.",
      "Valentin Dosimont, Ligerian Labs",
    ].join("\n\n"),
    html: `
      <div style="font-family:Helvetica,Arial,sans-serif;max-width:560px;margin:0 auto;padding:32px 20px;color:#0E0E0E;background:#ECE8DF;">
        <p style="font-size:13px;letter-spacing:.12em;text-transform:uppercase;margin:0 0 24px 0;"><strong>Ligerian <span style="color:#1E2BE6;">Labs</span></strong></p>
        <p style="font-size:16px;line-height:1.55;margin:0 0 16px 0;">Bonjour,</p>
        <p style="font-size:16px;line-height:1.55;margin:0 0 24px 0;">Voici le guide que vous avez demandé, «&nbsp;${escapeHtml(GUIDE.title)}&nbsp;».</p>
        <p style="margin:0 0 24px 0;"><a href="${escapeHtml(link)}" style="display:inline-block;background:#1E2BE6;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 22px;">Télécharger le guide (PDF)</a></p>
        <p style="font-size:14px;line-height:1.55;margin:0 0 16px 0;color:#333333;">Le lien est valable ${GUIDE.linkDays} jours.</p>
        <p style="font-size:16px;line-height:1.55;margin:0 0 16px 0;">Les six skills du guide s'installent depuis ce dépôt&nbsp;: <a href="${GUIDE.skillsRepo}" style="color:#1E2BE6;">${GUIDE.skillsRepo.replace("https://", "")}</a></p>
        <p style="font-size:16px;line-height:1.55;margin:0 0 24px 0;">Valentin Dosimont, Ligerian Labs</p>
        <hr style="border:none;border-top:2px solid #0E0E0E;margin:0 0 16px 0;" />
        <p style="font-size:13px;line-height:1.5;margin:0;color:#3A3A3A;">Vous recevrez aussi les prochains e-mails de Ligerian Labs. Pour ne plus les recevoir, répondez «&nbsp;stop&nbsp;» à ce message.</p>
      </div>`,
  };
}

/** Sent to the owner when Google Contacts could not take an address, so it is not lost. */
export function buildOwnerAlert(email: string, reason: string, when: Date): Mail {
  return {
    from: GUIDE_FROM,
    to: [OWNER],
    subject: "Guide : un contact n'a pas pu être enregistré",
    text: `Le guide a été envoyé à ${email} le ${when.toISOString()}, mais l'adresse n'a pas été ajoutée au libellé « ${GUIDE.contactLabel} » de Google Contacts.\n\nRaison : ${reason}\n\nAjoutez-la à la main.`,
    html: `<p>Le guide a été envoyé à <strong>${escapeHtml(email)}</strong> le ${when.toISOString()}, mais l'adresse n'a pas été ajoutée au libellé «&nbsp;${escapeHtml(GUIDE.contactLabel)}&nbsp;» de Google Contacts.</p><p>Raison : ${escapeHtml(reason)}</p><p>Ajoutez-la à la main.</p>`,
  };
}

function within<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const reasonOf = (err: unknown) => (err instanceof Error ? err.message : "unknown");

export async function handleGuideRequest(request: Request, deps: GuideDeps): Promise<Response> {
  const log = deps.log ?? console;
  const timeoutMs = deps.timeoutMs ?? 10000;

  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) {
    return fail(415, "unsupported_media_type", "Le contenu doit être au format JSON.");
  }

  let payload: unknown;
  try {
    payload = JSON.parse(await readBounded(request, GUIDE_BODY_BYTES));
  } catch (err) {
    if (err instanceof BodyTooLarge) return fail(413, "payload_too_large", "La demande est trop volumineuse.");
    return fail(400, "invalid_json", "La demande est illisible.");
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    return fail(400, "invalid_payload", "La demande est illisible.");
  }

  // Honeypot: look accepted to a bot, send nothing and keep nothing.
  if ((payload as Record<string, unknown>).website) return reply(200, { ok: true });

  const verdict = validateGuideRequest(payload);
  if (!verdict.ok) return fail(400, "validation", verdict.message, { email: verdict.message });
  const email = verdict.email;

  if (!deps.send || !deps.linkSecret) {
    log.error("[GUIDE] request refused: RESEND_API_KEY or GUIDE_LINK_SECRET is not set");
    return fail(503, "unavailable", "L'envoi du guide est momentanément indisponible.");
  }

  // This endpoint emails an address the visitor typed: without a limit it could
  // be used to flood somebody else's inbox.
  if (deps.limited(`email:${email.toLowerCase()}`) || deps.limited(`visitor:${deps.clientAddress}`)) {
    return fail(429, "too_many_requests", "Le guide vient déjà d'être envoyé. Regardez votre boîte mail, puis réessayez plus tard.");
  }

  const now = deps.now?.() ?? new Date();
  const link = downloadUrl(deps.siteUrl, signDownloadToken(deps.linkSecret, now));
  const note = `A demandé le guide « ${GUIDE.title} » le ${now.toISOString().slice(0, 10)} sur ligerianlabs.fr${GUIDE.pagePath} et a accepté de recevoir les e-mails de Ligerian Labs.`;

  const [mailed, saved] = await Promise.allSettled([
    within(deps.send(buildGuideMail(email, link)), timeoutMs, "guide email"),
    deps.saveContact ? within(deps.saveContact(email, note), timeoutMs, "contact save") : Promise.reject(new Error("Google Contacts is not configured")),
  ]);

  if (saved.status === "rejected") {
    const reason = reasonOf(saved.reason);
    log.error(`[GUIDE] contact not saved: ${reason}`);
    await within(deps.send(buildOwnerAlert(email, reason, now)), timeoutMs, "owner alert").catch((err) => {
      log.error(`[GUIDE] owner alert failed too, address only in this log: ${email} (${reasonOf(err)})`);
    });
  }

  if (mailed.status === "rejected") {
    log.error(`[GUIDE] guide email failed: ${reasonOf(mailed.reason)}`);
    return fail(502, "mail_failed", "L'e-mail n'a pas pu être envoyé. Réessayez dans un instant.");
  }

  log.info(`[GUIDE] sent (contact ${saved.status === "fulfilled" ? String(saved.value) : "not saved"})`);
  return reply(200, { ok: true });
}
