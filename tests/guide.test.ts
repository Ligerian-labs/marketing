// Unit checks of the free guide: validation, signed links, the request handler
// with fake mail and contacts, the People API client with a fake Google, the
// PDF reader and the browser flow. No network, no built server.
// Run: node --test tests/guide.test.ts
import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, test } from "node:test";
import { GUIDE, validateGuideRequest } from "../src/lib/guide.ts";
import { requestGuide } from "../src/lib/guide-client.ts";
import { readGuidePdf } from "../src/lib/guide-file.ts";
import { downloadUrl, signDownloadToken, verifyDownloadToken } from "../src/lib/guide-link.ts";
import { createLimiter, handleGuideRequest, OWNER, type GuideDeps, type Mail } from "../src/lib/guide-server.ts";
import { buildAssertion, CONTACTS_SCOPE, forgetTokens, parseServiceAccount, saveContact, type ServiceAccount } from "../src/lib/google-contacts.ts";

const SECRET = "test-secret";
const NOW = new Date("2026-11-30T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;
const silent = { warn() {}, error() {}, info() {} };

describe("validation", () => {
  test("accepts a plain address and trims it", () => {
    assert.deepEqual(validateGuideRequest({ email: "  camille@example.invalid " }), { ok: true, email: "camille@example.invalid" });
  });
  for (const bad of [undefined, null, 42, "", "camille", "a@b", "a b@example.invalid", "a@example.invalid\nBcc: x@y.z", `${"a".repeat(250)}@example.invalid`]) {
    test(`refuses ${JSON.stringify(bad)?.slice(0, 30)}`, () => {
      assert.equal(validateGuideRequest({ email: bad }).ok, false);
    });
  }
  test("never throws on a payload that is not an object", () => {
    for (const payload of [null, "x", 3, [], undefined]) assert.equal(validateGuideRequest(payload).ok, false);
  });
});

describe("download links", () => {
  test("a fresh link is valid until its last day", () => {
    const token = signDownloadToken(SECRET, NOW);
    assert.equal(verifyDownloadToken(SECRET, token, NOW), "valid");
    assert.equal(verifyDownloadToken(SECRET, token, new Date(NOW.getTime() + GUIDE.linkDays * DAY - 1000)), "valid");
    assert.equal(verifyDownloadToken(SECRET, token, new Date(NOW.getTime() + GUIDE.linkDays * DAY + 1000)), "expired");
  });
  test("a link signed with another secret, changed or malformed is invalid", () => {
    const token = signDownloadToken(SECRET, NOW);
    const [expires, signature] = token.split(".");
    assert.equal(verifyDownloadToken("other-secret", token, NOW), "invalid");
    assert.equal(verifyDownloadToken(SECRET, `${Number(expires) + DAY}.${signature}`, NOW), "invalid", "a later expiry needs a new signature");
    for (const bad of [null, "", "abc", `${expires}.`, `${expires}.${signature}x`, `.${signature}`]) {
      assert.equal(verifyDownloadToken(SECRET, bad, NOW), "invalid");
    }
  });
  test("the link points at the download route of the site", () => {
    const url = new URL(downloadUrl("https://ligerianlabs.fr", "123.abc"));
    assert.equal(url.origin + url.pathname, "https://ligerianlabs.fr/api/freemium/guide-download");
    assert.equal(url.searchParams.get("t"), "123.abc");
  });
});

describe("rate limit", () => {
  test("lets `max` events through per window, per key", () => {
    let clock = 0;
    const limited = createLimiter(2, 1000, () => clock);
    assert.deepEqual([limited("a"), limited("a"), limited("a"), limited("b")], [false, false, true, false]);
    clock = 1001;
    assert.equal(limited("a"), false, "the window slid");
  });
});

function harness(overrides: Partial<GuideDeps> = {}) {
  const mails: Mail[] = [];
  const contacts: { email: string; note: string }[] = [];
  const deps: GuideDeps = {
    siteUrl: "https://ligerianlabs.fr",
    linkSecret: SECRET,
    send: async (mail) => void mails.push(mail),
    saveContact: async (email, note) => (contacts.push({ email, note }), "created"),
    limited: () => false,
    clientAddress: "203.0.113.7",
    now: () => NOW,
    log: silent,
    ...overrides,
  };
  const post = (body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) =>
    handleGuideRequest(new Request("https://ligerianlabs.fr/api/freemium/guide", { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) }), deps);
  return { mails, contacts, post };
}

describe("request handler", () => {
  test("sends the guide and saves the contact", async () => {
    const { mails, contacts, post } = harness();
    const response = await post({ email: "camille@example.invalid", website: "" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });

    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0].to, ["camille@example.invalid"]);
    const link = /https:\/\/ligerianlabs\.fr\/api\/freemium\/guide-download\?t=([\w.%-]+)/.exec(mails[0].text);
    assert.ok(link, "the text part carries the link");
    assert.equal(verifyDownloadToken(SECRET, decodeURIComponent(link[1]), NOW), "valid");
    assert.ok(mails[0].html.includes(link[0].replace("&", "&amp;")), "the html part carries the same link");
    assert.match(mails[0].text, /répondez « stop »/, "the mail says how to leave the list");
    assert.match(mails[0].headers?.["List-Unsubscribe"] ?? "", /^<mailto:bonjour@ligerianlabs\.fr/);

    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, "camille@example.invalid");
    assert.match(contacts[0].note, /2026-11-30/);
    assert.match(contacts[0].note, /a accepté de recevoir les e-mails/);
  });

  test("a filled honeypot looks accepted and does nothing", async () => {
    const { mails, contacts, post } = harness();
    const response = await post({ email: "bot@example.invalid", website: "https://spam.example" });
    assert.equal(response.status, 200);
    assert.equal(mails.length + contacts.length, 0);
  });

  test("an invalid address is refused with a field message", async () => {
    const { mails, contacts, post } = harness();
    const response = await post({ email: "camille" });
    assert.equal(response.status, 400);
    assert.match((await response.json()).fields.email, /adresse email valide/);
    assert.equal(mails.length + contacts.length, 0);
  });

  test("refuses other content types, unreadable JSON and oversized bodies", async () => {
    const { post } = harness();
    assert.equal((await post("email=a@b.fr", { "Content-Type": "application/x-www-form-urlencoded" })).status, 415);
    assert.equal((await post("{not json")).status, 400);
    assert.equal((await post([])).status, 400);
    assert.equal((await post({ email: "a@example.invalid", pad: "x".repeat(5000) })).status, 413);
  });

  test("says it is unavailable when mail or the link secret is not configured, and saves nothing", async () => {
    for (const missing of [{ send: null }, { linkSecret: null }]) {
      const { contacts, post } = harness(missing);
      const response = await post({ email: "camille@example.invalid" });
      assert.equal(response.status, 503);
      assert.equal((await response.json()).ok, false);
      assert.equal(contacts.length, 0);
    }
  });

  test("when Google refuses the contact, the owner gets the address and the visitor still gets the guide", async () => {
    for (const saveContact of [null, async () => Promise.reject(new Error("People API POST people:createContact failed: 403"))]) {
      const { mails, post } = harness({ saveContact });
      const response = await post({ email: "camille@example.invalid" });
      assert.equal(response.status, 200);
      assert.equal(mails.length, 2);
      const alert = mails.find((mail) => mail.to[0] === OWNER);
      assert.ok(alert, "an alert went to the owner");
      assert.match(alert.text, /camille@example\.invalid/);
      assert.ok(mails.some((mail) => mail.to[0] === "camille@example.invalid"));
    }
  });

  test("when the guide email fails the visitor is told, and the contact is still saved", async () => {
    const { contacts, post } = harness({ send: async () => Promise.reject(new Error("resend is down")) });
    const response = await post({ email: "camille@example.invalid" });
    assert.equal(response.status, 502);
    assert.equal((await response.json()).error, "mail_failed");
    assert.equal(contacts.length, 1);
  });

  test("a slow mail provider ends in a failure, not a hanging request", async () => {
    const { post } = harness({ send: () => new Promise(() => {}), timeoutMs: 20 });
    assert.equal((await post({ email: "camille@example.invalid" })).status, 502);
  });

  test("the limit is checked per address, whatever its case, and per visitor", async () => {
    const asked: string[] = [];
    const { mails, post } = harness({ limited: (key) => (asked.push(key), key === "visitor:203.0.113.7") });
    const response = await post({ email: "Camille@Example.invalid" });
    assert.equal(response.status, 429);
    assert.deepEqual(asked, ["email:camille@example.invalid", "visitor:203.0.113.7"]);
    assert.equal(mails.length, 0);
  });
});

// ---- People API ---------------------------------------------------------------------------------

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account: ServiceAccount = {
  client_email: "site@example-project.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
};
const USER = "bonjour@ligerianlabs.fr";

interface Call {
  method: string;
  url: URL;
  body: any;
}

/** A fake Google: answers the token request, then each People API call from `routes`. */
function fakeGoogle(routes: (call: Call) => { status?: number; json: unknown } | undefined) {
  const calls: Call[] = [];
  const fetchFn = (async (input: any, init: any = {}) => {
    const url = new URL(String(input));
    const raw = init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : undefined;
    const call = { method: init.method ?? "GET", url, body: raw };
    calls.push(call);
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "token-1", expires_in: 3600 });
    assert.equal(init.headers.Authorization, "Bearer token-1");
    const answer = routes(call) ?? { status: 404, json: { error: { message: `no route for ${call.method} ${url.pathname}` } } };
    return Response.json(answer.json, { status: answer.status ?? 200 });
  }) as typeof fetch;
  const api = () => calls.filter((call) => call.url.host === "people.googleapis.com").map((call) => `${call.method} ${call.url.pathname.replace("/v1/", "")}`);
  return { fetchFn, calls, api };
}

const contact = { email: "camille@example.invalid", label: GUIDE.contactLabel, note: "A demandé le guide." };
const LABEL = { resourceName: "contactGroups/abc", name: GUIDE.contactLabel, groupType: "USER_CONTACT_GROUP" };

describe("Google Contacts", () => {
  beforeEach(() => forgetTokens());

  test("reads the key as JSON or base64, and refuses anything else", () => {
    const json = JSON.stringify({ type: "service_account", ...account });
    assert.deepEqual(parseServiceAccount(json), account);
    assert.deepEqual(parseServiceAccount(Buffer.from(json).toString("base64")), account);
    assert.throws(() => parseServiceAccount(JSON.stringify({ client_email: "x" })));
    assert.throws(() => parseServiceAccount("not a key"));
  });

  test("signs in as the Workspace user, for the contacts scope only", () => {
    const [header, claims, signature] = buildAssertion(account, USER, NOW).split(".");
    assert.deepEqual(JSON.parse(Buffer.from(header, "base64url").toString()), { alg: "RS256", typ: "JWT" });
    const issued = Math.floor(NOW.getTime() / 1000);
    assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
      iss: account.client_email,
      sub: USER,
      scope: CONTACTS_SCOPE,
      aud: "https://oauth2.googleapis.com/token",
      iat: issued,
      exp: issued + 3600,
    });
    assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url"));
  });

  test("creates the label and the contact when neither exists", async () => {
    const google = fakeGoogle((call) => {
      if (call.method === "GET" && call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [{ resourceName: "contactGroups/myContacts", name: "myContacts", groupType: "SYSTEM_CONTACT_GROUP" }] } };
      if (call.method === "POST" && call.url.pathname === "/v1/contactGroups") return { json: LABEL };
      if (call.url.pathname === "/v1/people:searchContacts") return { json: {} };
      if (call.url.pathname === "/v1/people:createContact") return { json: { resourceName: "people/c1" } };
    });
    assert.equal(await saveContact(contact, { account, user: USER, fetch: google.fetchFn, now: () => NOW }), "created");
    assert.deepEqual(google.api(), ["GET contactGroups", "POST contactGroups", "GET people:searchContacts", "GET people:searchContacts", "POST people:createContact"]);

    const token = google.calls[0];
    assert.equal(token.body.grant_type, "urn:ietf:params:oauth:grant-type:jwt-bearer");
    assert.deepEqual(google.calls.find((c) => c.method === "POST" && c.url.pathname === "/v1/contactGroups")?.body, { contactGroup: { name: GUIDE.contactLabel } });
    const searches = google.calls.filter((c) => c.url.pathname === "/v1/people:searchContacts").map((c) => c.url.searchParams.get("query"));
    assert.deepEqual(searches, ["", contact.email], "a warm-up search with an empty query comes first");
    assert.deepEqual(google.calls.at(-1)?.body, {
      emailAddresses: [{ value: contact.email }],
      biographies: [{ value: contact.note, contentType: "TEXT_PLAIN" }],
      memberships: [
        { contactGroupMembership: { contactGroupResourceName: "contactGroups/myContacts" } },
        { contactGroupMembership: { contactGroupResourceName: "contactGroups/abc" } },
      ],
    });
  });

  test("a known address only gains the label, and a labelled one is left alone", async () => {
    const person = (labelled: boolean) => ({
      resourceName: "people/c9",
      emailAddresses: [{ value: "Camille@Example.invalid" }],
      memberships: labelled ? [{ contactGroupMembership: { contactGroupResourceName: LABEL.resourceName } }] : [],
    });
    for (const labelled of [false, true]) {
      forgetTokens();
      const google = fakeGoogle((call) => {
        if (call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [LABEL] } };
        if (call.url.pathname === "/v1/people:searchContacts") return { json: call.url.searchParams.get("query") ? { results: [{ person: { resourceName: "people/other", emailAddresses: [{ value: "camille@example.invalid.fr" }] } }, { person: person(labelled) }] } : {} };
        if (call.url.pathname === "/v1/contactGroups/abc/members:modify") return { json: {} };
      });
      const outcome = await saveContact(contact, { account, user: USER, fetch: google.fetchFn, now: () => NOW });
      assert.equal(outcome, labelled ? "present" : "labelled");
      assert.ok(!google.api().includes("POST people:createContact"), "no second contact for the same address");
      if (!labelled) assert.deepEqual(google.calls.at(-1)?.body, { resourceNamesToAdd: ["people/c9"] });
    }
  });

  test("takes the label another request created in the meantime", async () => {
    let lists = 0;
    const google = fakeGoogle((call) => {
      if (call.method === "GET" && call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: lists++ ? [LABEL] : [] } };
      if (call.method === "POST" && call.url.pathname === "/v1/contactGroups") return { status: 409, json: { error: { message: "Contact group name already exists." } } };
      if (call.url.pathname === "/v1/people:searchContacts") return { json: {} };
      if (call.url.pathname === "/v1/people:createContact") return { json: { resourceName: "people/c1" } };
    });
    assert.equal(await saveContact(contact, { account, user: USER, fetch: google.fetchFn, now: () => NOW }), "created");
  });

  test("reuses the token, and reports a refusal with Google's own words", async () => {
    const google = fakeGoogle((call) => {
      if (call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [LABEL] } };
      if (call.url.pathname === "/v1/people:searchContacts") return { json: {} };
      if (call.url.pathname === "/v1/people:createContact") return { status: 403, json: { error: { message: "People API has not been used in project 1 before or it is disabled." } } };
    });
    const env = { account, user: USER, fetch: google.fetchFn, now: () => NOW };
    await assert.rejects(saveContact(contact, env), /createContact failed: 403 People API has not been used/);
    await assert.rejects(saveContact(contact, env));
    assert.equal(google.calls.filter((call) => call.url.host === "oauth2.googleapis.com").length, 1);

    forgetTokens();
    const refused = (async () => Response.json({ error: "unauthorized_client", error_description: "Client is unauthorized to retrieve access tokens using this method." }, { status: 401 })) as typeof fetch;
    await assert.rejects(saveContact(contact, { account, user: USER, fetch: refused, now: () => NOW }), /unauthorized_client/);
  });
});

// ---- the PDF --------------------------------------------------------------------------------------

describe("guide file", () => {
  const pdf = new TextEncoder().encode("%PDF-1.7 fake");
  const github = (body: Uint8Array | string, status = 200) => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const fetchFn = (async (url: any, init: any) => (calls.push({ url: String(url), headers: init.headers }), new Response(body, { status }))) as typeof fetch;
    return { fetchFn, calls };
  };

  test("fetches the PDF from the private repository once, then serves the copy on disk", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "guide-file-"));
    try {
      const { fetchFn, calls } = github(pdf);
      const env = { token: "ghp_test", cacheDir, fetch: fetchFn, log: silent };
      assert.deepEqual(await readGuidePdf(env), pdf);
      assert.deepEqual(new Uint8Array((await readGuidePdf(env))!), pdf);
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://api.github.com/repos/Ligerian-labs/ai-learning-content/contents/freemium/six-skills-cinq-phrases.pdf?ref=main");
      assert.equal(calls[0].headers.Authorization, "token ghp_test");
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("gives nothing rather than a file that is not the PDF", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "guide-file-"));
    try {
      assert.equal(await readGuidePdf({ token: "t", cacheDir, fetch: github("<html>login</html>").fetchFn, log: silent }), null);
      assert.equal(await readGuidePdf({ token: "t", cacheDir, fetch: github("Not Found", 404).fetchFn, log: silent }), null);
      assert.equal(await readGuidePdf({ token: null, cacheDir, fetch: github(pdf).fetchFn, log: silent }), null);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });

  test("an old copy is refreshed, and kept when GitHub does not answer", async () => {
    const cacheDir = await mkdtemp(join(tmpdir(), "guide-file-"));
    try {
      const cached = join(cacheDir, GUIDE.fileName);
      await writeFile(cached, "%PDF-1.7 old");
      const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
      await utimes(cached, twoHoursAgo, twoHoursAgo);
      const kept = await readGuidePdf({ token: "t", cacheDir, fetch: github("oops", 500).fetchFn, log: silent });
      assert.equal(new TextDecoder().decode(kept!), "%PDF-1.7 old");
      assert.deepEqual(await readGuidePdf({ token: "t", cacheDir, fetch: github(pdf).fetchFn, log: silent }), pdf);
    } finally {
      await rm(cacheDir, { recursive: true, force: true });
    }
  });
});

// ---- the browser flow --------------------------------------------------------------------------------

describe("browser flow", () => {
  const answering = (status: number, json: unknown) => {
    const calls: any[] = [];
    const fetchFn = (async (url: any, init: any) => (calls.push({ url, init }), Response.json(json, { status }))) as typeof fetch;
    return { fetchFn, calls };
  };

  test("an invalid address never reaches the server", async () => {
    const { fetchFn, calls } = answering(200, { ok: true });
    assert.equal((await requestGuide({ email: "camille", website: "" }, { fetch: fetchFn })).status, "invalid");
    assert.equal(calls.length, 0);
  });

  test("a sent guide is reported once to analytics, and analytics cannot break it", async () => {
    const events: string[] = [];
    const { fetchFn, calls } = answering(200, { ok: true });
    assert.deepEqual(await requestGuide({ email: "camille@example.invalid", website: "" }, { fetch: fetchFn, capture: (name) => void events.push(name) }), { status: "sent" });
    assert.equal(calls[0].url, "/api/freemium/guide");
    assert.deepEqual(JSON.parse(calls[0].init.body), { email: "camille@example.invalid", website: "" });
    assert.deepEqual(events, ["guide_requested"]);
    const throwing = { fetch: fetchFn, capture: () => { throw new Error("blocked"); } };
    assert.deepEqual(await requestGuide({ email: "camille@example.invalid", website: "" }, throwing), { status: "sent" });
  });

  test("tells a refused address, a limit, a server failure and a dead network apart", async () => {
    const ask = (fetchFn: typeof fetch) => requestGuide({ email: "camille@example.invalid", website: "" }, { fetch: fetchFn });
    assert.deepEqual(await ask(answering(400, { ok: false, fields: { email: "Adresse refusée." } }).fetchFn), { status: "invalid", message: "Adresse refusée." });
    assert.deepEqual(await ask(answering(429, { ok: false, message: "Déjà envoyé." }).fetchFn), { status: "failed", reason: "limited", message: "Déjà envoyé." });
    assert.deepEqual(await ask(answering(502, { ok: false, message: "Mail en panne." }).fetchFn), { status: "failed", reason: "server", message: "Mail en panne." });
    assert.equal((await ask(answering(200, { ok: false }).fetchFn)).status, "failed", "a 200 that does not say ok is not a sent guide");
    assert.deepEqual(await ask((async () => { throw new TypeError("fetch failed"); }) as typeof fetch), { status: "failed", reason: "network" });
  });
});
