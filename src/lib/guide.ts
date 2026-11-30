/**
 * The free guide sent in exchange for an email address. Contract shared by the
 * browser form and the API route. No Node or Astro imports here.
 */
import { EMAIL, LIMITS } from "./contact.ts";

export const GUIDE = {
  title: "Six skills, cinq phrases",
  pagePath: "/freemium/guide-skills-prompt/",
  requestPath: "/api/freemium/guide",
  downloadPath: "/api/freemium/guide-download",
  /** Path of the PDF in the private content repository. It is never served from `public/`. */
  contentPath: "freemium/six-skills-cinq-phrases.pdf",
  fileName: "six-skills-cinq-phrases.pdf",
  /** Label of the Google Contacts group that holds the people who asked for the guide. */
  contactLabel: "Guide skills & prompts",
  /** How long a download link sent by email stays valid. */
  linkDays: 30,
  skillsRepo: "https://github.com/Ligerian-labs/agent-skills",
} as const;

/** Whole JSON body of a request: one email address and the honeypot. */
export const GUIDE_BODY_BYTES = 4 * 1024;

export const GUIDE_MESSAGES = {
  email: "Indiquez une adresse email valide, par exemple vous@entreprise.fr.",
} as const;

export type GuideValidation = { ok: true; email: string } | { ok: false; message: string };

/** Pure and total: any input yields a verdict, never an exception. */
export function validateGuideRequest(input: unknown): GuideValidation {
  const raw = typeof input === "object" && input !== null && !Array.isArray(input) ? (input as Record<string, unknown>).email : undefined;
  const email = typeof raw === "string" ? raw.trim() : "";
  if (email === "" || email.length > LIMITS.email || !EMAIL.test(email)) {
    return { ok: false, message: GUIDE_MESSAGES.email };
  }
  return { ok: true, email };
}
