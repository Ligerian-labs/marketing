/**
 * One-click unsubscribe from the Ligerian Labs emails. Contract shared by the
 * page and the API route, and the page's submit flow, free of DOM access so
 * every branch can be tested with a fake `fetch`. No Node or Astro imports here.
 */

export const UNSUBSCRIBE = {
  /** The page a reader lands on from the link in an email. */
  pagePath: "/desinscription/",
  /** `POST ?t=<token>` unsubscribes; `GET ?t=<token>` only leads to the page. */
  requestPath: "/api/freemium/unsubscribe",
  /** Label of the Google Contacts group that the sending app leaves out of every send. */
  contactLabel: "Désinscrits",
  /** The way out when the link or the server does not work. */
  mailto: `mailto:bonjour@ligerianlabs.fr?subject=${encodeURIComponent("Désinscription")}`,
} as const;

/** Whole body of a request: at most a token, or the form a mail program posts. */
export const UNSUBSCRIBE_BODY_BYTES = 4 * 1024;

/** Shape of a token before any signature check: `<payload>.<signature>`, base64url. */
export const TOKEN_SHAPE = /^[A-Za-z0-9_-]{1,800}\.[A-Za-z0-9_-]{86}$/;

export interface UnsubscribeClientEnv {
  fetch: typeof fetch;
  timeoutMs?: number;
}

/**
 * `invalid`: the link itself is refused, trying again cannot help.
 * `failed`: the request did not go through, trying again may.
 */
export type UnsubscribeOutcome = "done" | "invalid" | "failed";

export async function requestUnsubscribe(token: string | null, env: UnsubscribeClientEnv): Promise<UnsubscribeOutcome> {
  if (!token || !TOKEN_SHAPE.test(token)) return "invalid";

  let response: Response;
  try {
    response = await env.fetch(UNSUBSCRIBE.requestPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ t: token }),
      signal: AbortSignal.timeout(env.timeoutMs ?? 30000),
    });
  } catch {
    return "failed";
  }

  let result: { ok?: unknown } | null = null;
  try {
    result = await response.json();
  } catch {
    /* non-JSON error page */
  }
  if (response.status === 400) return "invalid";
  return response.ok && result?.ok === true ? "done" : "failed";
}
