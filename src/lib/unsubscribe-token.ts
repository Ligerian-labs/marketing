/**
 * Unsubscribe links carried by the emails. The app that sends them signs each
 * reader's address with an Ed25519 key that never leaves the owner's machine.
 * The site holds the public half only: it can check a link, not make one, and
 * needs no secret for it.
 *
 * Token: `<payload>.<signature>`, both base64url without padding. The payload
 * is the JSON `{"e":"<address, trimmed and lowercased>","v":1}`; the signature
 * covers the payload's base64url text. Tokens do not expire.
 */
import { createPublicKey, verify, type KeyObject } from "node:crypto";
import { LIMITS } from "./contact.ts";
import { TOKEN_SHAPE } from "./unsubscribe.ts";

/** Public half of the sending app's key. Tests use their own pair through `UNSUBSCRIBE_PUBLIC_KEY`. */
export const UNSUBSCRIBE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEA0S0sddnKDDsNQ9F+zFfFa5l5+lbAqVbMEHbUk1ZQMRw=
-----END PUBLIC KEY-----
`;

/** Accepts the PEM as text, or the same text in base64 (easier to paste in a variable). */
export function parsePublicKey(raw: string): KeyObject {
  const text = raw.includes("-----BEGIN") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const key = createPublicKey(text);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("the unsubscribe key is not an Ed25519 public key");
  return key;
}

// Looser than the form's check on purpose: the address was signed by our own
// app, and a reader whose address we wrote to must always be able to leave.
const PLAUSIBLE_EMAIL = /^[^\s\x00-\x1f\x7f@<>",;]+@[^\s\x00-\x1f\x7f@<>",;]+\.[^\s\x00-\x1f\x7f@<>",;.]+$/;

const canonical = (part: string) => Buffer.from(part, "base64url").toString("base64url") === part;

/** The address a token was signed for, or null for anything that is not a token of ours. */
export function verifyUnsubscribeToken(token: string | null | undefined, key: KeyObject): string | null {
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return null;
  const [payload, signature] = token.split(".");
  if (!canonical(payload) || !canonical(signature)) return null;
  if (!verify(null, Buffer.from(payload), key, Buffer.from(signature, "base64url"))) return null;

  let claims: unknown;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (typeof claims !== "object" || claims === null || Array.isArray(claims)) return null;
  const { e, v } = claims as Record<string, unknown>;
  if (v !== 1 || typeof e !== "string" || e.length > LIMITS.email || !PLAUSIBLE_EMAIL.test(e)) return null;
  return e.toLowerCase();
}
