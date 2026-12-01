/**
 * Adds a person to a Google Contacts label of one Workspace user, through the
 * People API. The site signs in as a service account that the Workspace admin
 * allowed to act for that user (domain-wide delegation, contacts scope only).
 * `fetch` is injected so every call can be tested without Google.
 */
import { createSign } from "node:crypto";

export const CONTACTS_SCOPE = "https://www.googleapis.com/auth/contacts";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://people.googleapis.com/v1";
const MY_CONTACTS = "contactGroups/myContacts";

export interface ServiceAccount {
  client_email: string;
  private_key: string;
}

export interface ContactsEnv {
  account: ServiceAccount;
  /** The Workspace user whose contacts are written, for example bonjour@ligerianlabs.fr. */
  user: string;
  fetch: typeof fetch;
  now?: () => Date;
  /** Pause between the warm-up search and the real one. Tests set 0. */
  searchDelayMs?: number;
}

export type SaveOutcome = "created" | "labelled" | "present";

/** Accepts the JSON key file as text, or the same text in base64 (easier to paste in a variable). */
export function parseServiceAccount(raw: string): ServiceAccount {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  const key = JSON.parse(text) as Partial<ServiceAccount>;
  if (typeof key.client_email !== "string" || typeof key.private_key !== "string") {
    throw new Error("the service account key lacks client_email or private_key");
  }
  return { client_email: key.client_email, private_key: key.private_key };
}

const b64 = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** The signed request that asks Google for a token acting as `user`. */
export function buildAssertion(account: ServiceAccount, user: string, now: Date): string {
  const issued = Math.floor(now.getTime() / 1000);
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({
    iss: account.client_email,
    sub: user,
    scope: CONTACTS_SCOPE,
    aud: TOKEN_URL,
    iat: issued,
    exp: issued + 3600,
  })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(account.private_key, "base64url")}`;
}

// One token per (service account, user), reused until a minute before it expires.
const tokens = new Map<string, { value: string; expires: number }>();
// Resource name of a label, per (user, label): it never changes once created.
const labels = new Map<string, string>();
const CALL_TIMEOUT_MS = 8000;

export function forgetTokens(): void {
  tokens.clear();
  labels.clear();
}

async function accessToken(env: ContactsEnv): Promise<string> {
  const now = env.now?.() ?? new Date();
  const key = `${env.account.client_email}|${env.user}`;
  const cached = tokens.get(key);
  if (cached && cached.expires - 60_000 > now.getTime()) return cached.value;

  const response = await env.fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: buildAssertion(env.account, env.user, now),
    }),
  });
  const reply = (await response.json().catch(() => null)) as { access_token?: string; expires_in?: number; error?: string; error_description?: string } | null;
  if (!response.ok || !reply?.access_token) {
    // `unauthorized_client` here means the admin has not delegated the scope to this service account.
    throw new Error(`Google refused the sign-in: ${reply?.error ?? response.status} ${reply?.error_description ?? ""}`.trim());
  }
  tokens.set(key, { value: reply.access_token, expires: now.getTime() + (reply.expires_in ?? 3600) * 1000 });
  return reply.access_token;
}

class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function call<T>(env: ContactsEnv, method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
  const response = await env.fetch(`${API}/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken(env)}`,
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  // A refused token is not kept: the next save signs in again.
  if (response.status === 401) tokens.delete(`${env.account.client_email}|${env.user}`);
  const reply = (await response.json().catch(() => null)) as (T & { error?: { message?: string } }) | null;
  if (!response.ok || reply === null) {
    throw new ApiError(`People API ${method} ${path.split("?")[0]} failed: ${response.status} ${reply?.error?.message ?? ""}`.trim(), response.status);
  }
  return reply;
}

interface Group {
  resourceName: string;
  name?: string;
  groupType?: string;
}

interface Person {
  resourceName: string;
  emailAddresses?: { value?: string }[];
  memberships?: { contactGroupMembership?: { contactGroupResourceName?: string } }[];
}

async function existingGroup(env: ContactsEnv, label: string): Promise<string | null> {
  let pageToken = "";
  do {
    const query = new URLSearchParams({ pageSize: "1000", groupFields: "name,groupType" });
    if (pageToken) query.set("pageToken", pageToken);
    const page = await call<{ contactGroups?: Group[]; nextPageToken?: string }>(env, "GET", `contactGroups?${query}`);
    const found = page.contactGroups?.find((group) => group.groupType === "USER_CONTACT_GROUP" && group.name === label);
    if (found) return found.resourceName;
    pageToken = page.nextPageToken ?? "";
  } while (pageToken);
  return null;
}

/** Resource name of the label, created when the user does not have it yet. */
async function labelGroup(env: ContactsEnv, label: string): Promise<string> {
  const key = `${env.user}|${label}`;
  const known = labels.get(key);
  if (known) return known;
  const group = (await existingGroup(env, label)) ?? (await createGroup(env, label));
  labels.set(key, group);
  return group;
}

async function createGroup(env: ContactsEnv, label: string): Promise<string> {
  try {
    return (await call<Group>(env, "POST", "contactGroups", { contactGroup: { name: label } })).resourceName;
  } catch (err) {
    // 409: the label was created between the list and the create.
    const raced = err instanceof ApiError && err.status === 409 ? await existingGroup(env, label) : null;
    if (raced) return raced;
    throw err;
  }
}

/** The existing contacts with exactly this address, as far as the search index knows them. */
async function findByEmail(env: ContactsEnv, email: string): Promise<Person[]> {
  // Google asks for a search with an empty query first, to refresh the index it
  // searches, then a short wait before the real search.
  await call(env, "GET", `people:searchContacts?${new URLSearchParams({ query: "", readMask: "emailAddresses" })}`).catch(() => {});
  await new Promise((done) => setTimeout(done, env.searchDelayMs ?? 1000));
  const query = new URLSearchParams({ query: email, readMask: "emailAddresses,memberships", pageSize: "10" });
  const found = await call<{ results?: { person?: Person }[] }>(env, "GET", `people:searchContacts?${query}`);
  const wanted = email.toLowerCase();
  return (found.results ?? []).flatMap(({ person }) => (person?.emailAddresses?.some((address) => address.value?.toLowerCase() === wanted) ? [person] : []));
}

export interface ContactToSave {
  email: string;
  label: string;
  note: string;
  /**
   * Label every contact that has this address, not only the first one found.
   * For a label that must hold for the address itself, whatever duplicates exist.
   */
  everyMatch?: boolean;
}

/**
 * Put `email` under `label`. A known address only gains the label, and keeps
 * the labels it has; an unknown one becomes a new contact carrying `note`.
 * Google's search index lags behind writes, so two requests for a new address
 * within moments of each other can create two contacts: Google Contacts offers
 * to merge them.
 */
export function saveContact(contact: ContactToSave, env: ContactsEnv): Promise<SaveOutcome> {
  // Google wants the writes of one user sent one after the other.
  const run = queue.then(() => save(contact, env));
  queue = run.catch(() => {});
  return run;
}

let queue: Promise<unknown> = Promise.resolve();

async function save(contact: ContactToSave, env: ContactsEnv): Promise<SaveOutcome> {
  const group = await labelGroup(env, contact.label);
  const found = await findByEmail(env, contact.email);
  const known = contact.everyMatch ? found : found.slice(0, 1);
  if (known.length > 0) {
    const unlabelled = known.filter((person) => !person.memberships?.some((m) => m.contactGroupMembership?.contactGroupResourceName === group));
    if (unlabelled.length === 0) return "present";
    await call(env, "POST", `${group}/members:modify`, { resourceNamesToAdd: unlabelled.map((person) => person.resourceName) });
    return "labelled";
  }
  await call(env, "POST", "people:createContact", {
    emailAddresses: [{ value: contact.email }],
    biographies: [{ value: contact.note, contentType: "TEXT_PLAIN" }],
    memberships: [MY_CONTACTS, group].map((name) => ({ contactGroupMembership: { contactGroupResourceName: name } })),
  });
  return "created";
}
