/**
 * Browser-side submit flow of the guide form, free of DOM access so every
 * branch can be tested with a fake `fetch`.
 */
import { GUIDE, validateGuideRequest } from "./guide.ts";

export interface GuideClientEnv {
  fetch: typeof fetch;
  /** Analytics hook. May be missing or throw: neither affects the outcome. */
  capture?: (event: string, properties: { guide: string }) => void;
  timeoutMs?: number;
}

export type GuideOutcome =
  | { status: "invalid"; message: string }
  | { status: "ready"; download: string }
  | { status: "failed"; reason: "network" | "server" | "limited"; message?: string };

export async function requestGuide(payload: { email: string; website: string }, env: GuideClientEnv): Promise<GuideOutcome> {
  const verdict = validateGuideRequest(payload);
  if (!verdict.ok) return { status: "invalid", message: verdict.message };

  let response: Response;
  try {
    response = await env.fetch(GUIDE.requestPath, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(env.timeoutMs ?? 25000),
    });
  } catch {
    return { status: "failed", reason: "network" };
  }

  let result: { ok?: unknown; message?: unknown; download?: unknown; fields?: { email?: unknown } } | null = null;
  try {
    result = await response.json();
  } catch {
    /* non-JSON error page */
  }
  const message = typeof result?.message === "string" ? result.message : undefined;

  if (response.status === 400 && typeof result?.fields?.email === "string") return { status: "invalid", message: result.fields.email };
  if (response.status === 429) return { status: "failed", reason: "limited", message };
  if (!response.ok || result?.ok !== true) return { status: "failed", reason: "server", message };
  // The page will navigate to this address: only our own download route is followed.
  const download = result.download;
  if (typeof download !== "string" || !download.startsWith(`${GUIDE.downloadPath}?t=`)) return { status: "failed", reason: "server" };

  try {
    env.capture?.("guide_requested", { guide: GUIDE.fileName });
  } catch {
    /* analytics must never affect the visitor */
  }
  return { status: "ready", download };
}
