// Unit checks of the one-click unsubscribe: signed links, the request handler
// with fake mail and contacts, the People API client with a fake Google, and
// the page's flow. No network, no built server.
// Run: node --test tests/unsubscribe.test.ts
import assert from "node:assert/strict";
import { generateKeyPairSync, sign, type KeyObject } from "node:crypto";
import { beforeEach, describe, test } from "node:test";
import { forgetTokens, saveContact, type ServiceAccount } from "../src/lib/google-contacts.ts";
import { GUIDE } from "../src/lib/guide.ts";
import { createLimiter, OWNER, type Mail } from "../src/lib/guide-server.ts";
import { requestUnsubscribe, UNSUBSCRIBE } from "../src/lib/unsubscribe.ts";
import { handleUnsubscribe, redirectToUnsubscribePage, type UnsubscribeDeps } from "../src/lib/unsubscribe-server.ts";
import { parsePublicKey, UNSUBSCRIBE_PUBLIC_KEY, verifyUnsubscribeToken } from "../src/lib/unsubscribe-token.ts";

const NOW = new Date("2026-12-01T09:30:00Z");
const silent = { warn() {}, error() {}, info() {} };
const app = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");

const b64 = (value: unknown) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const signed = (payload: string, key: KeyObject = app.privateKey) => `${payload}.${sign(null, Buffer.from(payload), key).toString("base64url")}`;
/** The sending app's own way of making a link. */
const tokenFor = (email: string, key: KeyObject = app.privateKey) => signed(b64({ e: email.trim().toLowerCase(), v: 1 }), key);

const EMAIL = "camille@example.invalid";
const TOKEN = tokenFor(EMAIL);

describe("unsubscribe links", () => {
  test("a link signed by the app gives its address", () => {
    assert.equal(verifyUnsubscribeToken(TOKEN, app.publicKey), EMAIL);
    assert.equal(verifyUnsubscribeToken(tokenFor("  Camille@Example.invalid "), app.publicKey), EMAIL);
    assert.equal(verifyUnsubscribeToken(tokenFor("zoé@exemple.fr"), app.publicKey), "zoé@exemple.fr", "an address we wrote to can always leave");
  });

  test("a link whose address or signature was changed is refused", () => {
    const [payload, signature] = TOKEN.split(".");
    assert.equal(verifyUnsubscribeToken(`${b64({ e: "someone-else@example.invalid", v: 1 })}.${signature}`, app.publicKey), null);
    const flipped = (signature[0] === "A" ? "B" : "A") + signature.slice(1);
    assert.equal(verifyUnsubscribeToken(`${payload}.${flipped}`, app.publicKey), null);
    // The last character of an unpadded signature has spare bits: another spelling of the same bytes is not our token.
    const respelled = signature.slice(0, -1) + String.fromCharCode(signature.charCodeAt(85) + 1);
    assert.equal(Buffer.from(respelled, "base64url").equals(Buffer.from(signature, "base64url")), true);
    assert.equal(verifyUnsubscribeToken(`${payload}.${respelled}`, app.publicKey), null);
  });

  test("a link signed with another key is refused", () => {
    assert.equal(verifyUnsubscribeToken(tokenFor(EMAIL, stranger.privateKey), app.publicKey), null);
    assert.equal(verifyUnsubscribeToken(TOKEN, stranger.publicKey), null);
  });

  test("anything that does not have the shape of a link is refused", () => {
    const [payload, signature] = TOKEN.split(".");
    for (const bad of [null, undefined, "", "abc", payload, `${payload}.`, `.${signature}`, `${payload}.${signature}.${signature}`, `${payload}.${signature.slice(1)}`, `${payload}.${signature}=`, `${payload} .${signature}`, `${"A".repeat(900)}.${signature}`]) {
      assert.equal(verifyUnsubscribeToken(bad, app.publicKey), null, String(bad).slice(0, 40));
    }
  });

  test("a signed payload that is not version 1 with a plausible address is refused", () => {
    for (const claims of [{ e: EMAIL, v: 2 }, { e: EMAIL, v: "1" }, { e: EMAIL }, { v: 1 }, { e: "camille", v: 1 }, { e: "a@b", v: 1 }, { e: "a b@example.invalid", v: 1 }, { e: "a@example.invalid\nBcc: x@y.z", v: 1 }, { e: `${"a".repeat(250)}@example.invalid`, v: 1 }, { e: 42, v: 1 }, [EMAIL, 1], null, "text"]) {
      assert.equal(verifyUnsubscribeToken(signed(b64(claims)), app.publicKey), null, JSON.stringify(claims).slice(0, 40));
    }
    assert.equal(verifyUnsubscribeToken(signed(b64("{not json")), app.publicKey), null);
  });

  test("the key is read as PEM or as base64, and only an Ed25519 public key will do", () => {
    const pem = app.publicKey.export({ type: "spki", format: "pem" }) as string;
    for (const raw of [pem, Buffer.from(pem).toString("base64")]) assert.equal(verifyUnsubscribeToken(TOKEN, parsePublicKey(raw)), EMAIL);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ type: "spki", format: "pem" }) as string;
    assert.throws(() => parsePublicKey(rsa), /Ed25519/);
    assert.throws(() => parsePublicKey("not a key"));
  });

  test("the key in the code is the app's, and refuses a link from any other key", () => {
    const key = parsePublicKey(UNSUBSCRIBE_PUBLIC_KEY);
    assert.equal(key.export({ type: "spki", format: "der" }).toString("base64"), "MCowBQYDK2VwAyEA0S0sddnKDDsNQ9F+zFfFa5l5+lbAqVbMEHbUk1ZQMRw=");
    assert.equal(verifyUnsubscribeToken(TOKEN, key), null);
  });
});

// ---- the request handler ---------------------------------------------------------------------------

const URL_BASE = "https://ligerianlabs.fr/api/freemium/unsubscribe";
const ONE_CLICK = { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" };

function harness(overrides: Partial<UnsubscribeDeps> = {}) {
  const mails: Mail[] = [];
  const contacts: { email: string; note: string }[] = [];
  const deps: UnsubscribeDeps = {
    publicKey: app.publicKey,
    saveContact: async (email, note) => (contacts.push({ email, note }), "labelled"),
    send: async (mail) => void mails.push(mail),
    limiter: createLimiter(5, 1000),
    now: () => NOW,
    log: silent,
    ...overrides,
  };
  const post = (query: string, init: RequestInit = ONE_CLICK) => handleUnsubscribe(new Request(`${URL_BASE}${query}`, { method: "POST", ...init }), deps);
  return { mails, contacts, post, deps };
}

describe("POST /api/freemium/unsubscribe", () => {
  test("a mail program's one-click post puts the address under the label", async () => {
    const { mails, contacts, post } = harness();
    const response = await post(`?t=${TOKEN}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(contacts.length, 1);
    assert.equal(contacts[0].email, EMAIL);
    assert.match(contacts[0].note, /ne plus recevoir les e-mails de Ligerian Labs le 2026-12-01/);
    assert.equal(mails.length, 0, "nobody is emailed when Google took it");
  });

  test("no body is needed, and the token may also come in a form or JSON field", async () => {
    const json = (body: unknown) => ({ headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const form = (body: string, type = "application/x-www-form-urlencoded") => ({ headers: { "Content-Type": type }, body });
    for (const [query, init] of [
      [`?t=${TOKEN}`, {}],
      [`?t=${TOKEN}`, form("--x\r\nContent-Disposition: form-data; name=\"List-Unsubscribe\"\r\n\r\nOne-Click\r\n--x--\r\n", "multipart/form-data; boundary=x")],
      ["", form(`List-Unsubscribe=One-Click&t=${TOKEN}`)],
      // The production entry passes a mail program's form on under a neutral type.
      ["", form(`t=${TOKEN}`, "application/octet-stream")],
      ["", json({ t: TOKEN })],
    ] as [string, RequestInit][]) {
      const { contacts, post } = harness();
      assert.equal((await post(query, init)).status, 200, `${query} ${JSON.stringify(init).slice(0, 60)}`);
      assert.deepEqual(contacts.map((contact) => contact.email), [EMAIL]);
    }
  });

  test("an invalid or missing token is refused, and nothing is written", async () => {
    const { mails, contacts, post } = harness();
    const [payload, signature] = TOKEN.split(".");
    for (const [query, init] of [
      ["", ONE_CLICK],
      ["", {}],
      ["?t=abc", ONE_CLICK],
      [`?t=${b64({ e: "someone-else@example.invalid", v: 1 })}.${signature}`, ONE_CLICK],
      [`?t=${tokenFor(EMAIL, stranger.privateKey)}`, ONE_CLICK],
      ["", { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: 42 }) }],
      ["", { headers: { "Content-Type": "application/json" }, body: "{not json" }],
      ["", { headers: { "Content-Type": "application/json" }, body: JSON.stringify([TOKEN]) }],
      // A valid token in the body does not rescue a bad one in the link.
      [`?t=${payload}.${"A".repeat(86)}`, { headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: `t=${TOKEN}` }],
    ] as [string, RequestInit][]) {
      const response = await post(query, init);
      assert.equal(response.status, 400, query.slice(0, 40));
      const body = await response.json();
      assert.deepEqual([body.ok, body.error], [false, "invalid_token"]);
    }
    assert.equal(mails.length + contacts.length, 0);
  });

  test("a body too large to be a token is refused unread", async () => {
    const { contacts, post } = harness();
    assert.equal((await post("", { body: `t=${"x".repeat(5000)}` })).status, 413);
    assert.equal(contacts.length, 0);
  });

  test("the reply does not say whether the address was known", async () => {
    const replies = [];
    for (const outcome of ["created", "labelled", "present"]) {
      const response = await harness({ saveContact: async () => outcome }).post(`?t=${TOKEN}`);
      replies.push(`${response.status} ${await response.text()}`);
    }
    assert.deepEqual(replies, Array(3).fill('200 {"ok":true}'));
  });

  test("when Google cannot take it, the owner is told by email to add the address by hand", async () => {
    for (const saveContact of [null, async () => Promise.reject(new Error("People API POST contactGroups/x/members:modify failed: 403")), () => new Promise<never>(() => {})]) {
      const { mails, post } = harness({ saveContact, saveTimeoutMs: 20 });
      const response = await post(`?t=${TOKEN}`);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { ok: true });
      assert.equal(mails.length, 1);
      assert.deepEqual(mails[0].to, [OWNER]);
      assert.match(mails[0].subject, /^Désinscription/);
      assert.match(mails[0].text, /^camille@example\.invalid a demandé à ne plus recevoir/);
      assert.match(mails[0].text, /libellé « Désinscrits »/);
      assert.match(mails[0].text, /à la main/);
    }
  });

  test("the address in the owner's email cannot inject markup", async () => {
    const odd = "a&b'c@example.invalid";
    const { mails, post } = harness({ saveContact: null });
    assert.equal((await post(`?t=${tokenFor(odd)}`)).status, 200);
    assert.ok(mails[0].html.includes("a&amp;b&#39;c@example.invalid"));
    assert.ok(!mails[0].html.includes(odd));
  });

  test("when neither Google nor the owner's email works, the reader is told it did not work", async () => {
    for (const send of [null, async () => Promise.reject(new Error("resend is down")), () => new Promise<never>(() => {})]) {
      const { post } = harness({ saveContact: null, send, timeoutMs: 20 });
      const response = await post(`?t=${TOKEN}`);
      assert.equal(response.status, 503);
      const body = await response.json();
      assert.deepEqual([body.ok, body.error], [false, "not_saved"]);
    }
  });

  test("one address is handled five times an hour at most, and other addresses are not held back", async () => {
    let clock = 0;
    const { contacts, post } = harness({ limiter: createLimiter(5, 1000, () => clock) });
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await post(`?t=${TOKEN}`)).status);
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    assert.equal((await post("?t=abc")).status, 400, "a bad token is still called a bad token");
    assert.equal((await post(`?t=${tokenFor("other@example.invalid")}`)).status, 200);
    assert.equal(contacts.length, 6);
    clock = 1001;
    assert.equal((await post(`?t=${TOKEN}`)).status, 200);
  });

  test("with an unreadable key no link is accepted, and the log says why", async () => {
    const errors: string[] = [];
    const { contacts, post } = harness({ publicKey: null, log: { ...silent, error: (line: string) => void errors.push(line) } });
    assert.equal((await post(`?t=${TOKEN}`)).status, 503);
    assert.equal(contacts.length, 0);
    assert.match(errors.join("\n"), /UNSUBSCRIBE_PUBLIC_KEY/);
  });

  test("the logs never carry the address or the token", async () => {
    const lines: string[] = [];
    const log = { warn: (line: string) => void lines.push(line), error: (line: string) => void lines.push(line), info: (line: string) => void lines.push(line) };
    await harness({ log }).post(`?t=${TOKEN}`);
    await harness({ log, saveContact: null }).post(`?t=${TOKEN}`);
    await harness({ log, saveContact: null, send: null }).post(`?t=${TOKEN}`);
    await harness({ log }).post("?t=abc");
    assert.ok(lines.length >= 3);
    assert.ok(!lines.some((line) => line.includes(EMAIL) || line.includes(TOKEN.slice(0, 20))), lines.join("\n"));
  });
});

describe("GET /api/freemium/unsubscribe", () => {
  const get = (query: string) => redirectToUnsubscribePage(new Request(`${URL_BASE}${query}`));

  test("leads to the page with the token, and unsubscribes nobody", () => {
    const response = get(`?t=${TOKEN}`);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), `/desinscription/?t=${TOKEN}`);
    assert.equal(response.headers.get("cache-control"), "no-store");
  });

  test("carries nothing to the page but a token-shaped value", () => {
    for (const query of ["", "?t=", "?t=abc", "?t=%0d%0aSet-Cookie:x", `?t=${TOKEN}%26next=//evil.example`, "?t=https://evil.example"]) {
      assert.equal(get(query).headers.get("location"), "/desinscription/", query);
    }
  });
});

// ---- People API ---------------------------------------------------------------------------------

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account: ServiceAccount = { client_email: "site@example-project.iam.gserviceaccount.com", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) as string };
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
    const call = { method: init.method ?? "GET", url, body: init.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init.body ? JSON.parse(init.body) : undefined };
    calls.push(call);
    if (url.host === "oauth2.googleapis.com") return Response.json({ access_token: "token-1", expires_in: 3600 });
    const answer = routes(call) ?? { status: 404, json: { error: { message: `no route for ${call.method} ${url.pathname}` } } };
    return Response.json(answer.json, { status: answer.status ?? 200 });
  }) as typeof fetch;
  const api = () => calls.filter((call) => call.url.host === "people.googleapis.com").map((call) => `${call.method} ${call.url.pathname.replace("/v1/", "")}`);
  return { fetchFn, calls, api };
}

const GUIDE_LABEL = { resourceName: "contactGroups/guide", name: GUIDE.contactLabel, groupType: "USER_CONTACT_GROUP" };
const OUT_LABEL = { resourceName: "contactGroups/out", name: UNSUBSCRIBE.contactLabel, groupType: "USER_CONTACT_GROUP" };
const member = (group: string) => ({ contactGroupMembership: { contactGroupResourceName: group } });
const unsubscribed = { email: EMAIL, label: UNSUBSCRIBE.contactLabel, note: "Désinscription demandée le 2026-12-01.", everyMatch: true };

describe("Google Contacts label « Désinscrits »", () => {
  beforeEach(() => forgetTokens());
  const env = (google: ReturnType<typeof fakeGoogle>) => ({ account, user: USER, fetch: google.fetchFn, now: () => NOW, searchDelayMs: 0 });

  test("the label is created when missing, and an unknown address becomes a contact under it with the note", async () => {
    const google = fakeGoogle((call) => {
      if (call.method === "GET" && call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [GUIDE_LABEL] } };
      if (call.method === "POST" && call.url.pathname === "/v1/contactGroups") return { json: OUT_LABEL };
      if (call.url.pathname === "/v1/people:searchContacts") return { json: {} };
      if (call.url.pathname === "/v1/people:createContact") return { json: { resourceName: "people/c1" } };
    });
    assert.equal(await saveContact(unsubscribed, env(google)), "created");
    assert.deepEqual(google.calls.find((c) => c.method === "POST" && c.url.pathname === "/v1/contactGroups")?.body, { contactGroup: { name: "Désinscrits" } });
    assert.deepEqual(google.calls.at(-1)?.body, {
      emailAddresses: [{ value: EMAIL }],
      biographies: [{ value: unsubscribed.note, contentType: "TEXT_PLAIN" }],
      memberships: [member("contactGroups/myContacts"), member("contactGroups/out")],
    });
  });

  test("a known contact only gains the label and keeps the guide's", async () => {
    const google = fakeGoogle((call) => {
      if (call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [GUIDE_LABEL, OUT_LABEL] } };
      if (call.url.pathname === "/v1/people:searchContacts") return { json: call.url.searchParams.get("query") ? { results: [{ person: { resourceName: "people/c9", emailAddresses: [{ value: "Camille@Example.invalid" }], memberships: [member("contactGroups/guide")] } }] } : {} };
      if (call.url.pathname === "/v1/contactGroups/out/members:modify") return { json: {} };
    });
    assert.equal(await saveContact(unsubscribed, env(google)), "labelled");
    assert.deepEqual(google.api(), ["GET contactGroups", "GET people:searchContacts", "GET people:searchContacts", "POST contactGroups/out/members:modify"]);
    assert.deepEqual(google.calls.at(-1)?.body, { resourceNamesToAdd: ["people/c9"] }, "the label is added, nothing is removed or rewritten");
  });

  const duplicates = (labelled: string[]) =>
    fakeGoogle((call) => {
      if (call.url.pathname === "/v1/contactGroups") return { json: { contactGroups: [GUIDE_LABEL, OUT_LABEL] } };
      if (call.url.pathname === "/v1/people:searchContacts") {
        const person = (name: string) => ({ person: { resourceName: name, emailAddresses: [{ value: EMAIL }], memberships: labelled.includes(name) ? [member("contactGroups/out")] : [] } });
        return { json: call.url.searchParams.get("query") ? { results: [person("people/a"), { person: { resourceName: "people/x", emailAddresses: [{ value: "camille@example.invalid.fr" }] } }, person("people/b"), person("people/c")] } : {} };
      }
      if (/members:modify$/.test(call.url.pathname)) return { json: {} };
    });

  test("every contact that has the address is labelled, so a duplicate cannot keep receiving emails", async () => {
    const google = duplicates(["people/b"]);
    assert.equal(await saveContact(unsubscribed, env(google)), "labelled");
    assert.deepEqual(google.calls.at(-1)?.body, { resourceNamesToAdd: ["people/a", "people/c"] });

    forgetTokens();
    const done = duplicates(["people/a", "people/b", "people/c"]);
    assert.equal(await saveContact(unsubscribed, env(done)), "present");
    assert.ok(!done.api().some((name) => name.startsWith("POST")), "nothing is written when all of them already have it");
  });

  test("the guide's label still goes to the first contact found only", async () => {
    const google = duplicates([]);
    assert.equal(await saveContact({ email: EMAIL, label: GUIDE.contactLabel, note: "A demandé le guide." }, env(google)), "labelled");
    assert.equal(google.calls.at(-1)?.url.pathname, "/v1/contactGroups/guide/members:modify");
    assert.deepEqual(google.calls.at(-1)?.body, { resourceNamesToAdd: ["people/a"] });
  });
});

// ---- the page's flow ---------------------------------------------------------------------------------

describe("page flow", () => {
  const answering = (status: number, json: unknown) => {
    const calls: any[] = [];
    const fetchFn = (async (url: any, init: any) => (calls.push({ url, init }), Response.json(json, { status }))) as typeof fetch;
    return { fetchFn, calls };
  };

  test("posts the token as JSON to the unsubscribe route, and reports it done", async () => {
    const { fetchFn, calls } = answering(200, { ok: true });
    assert.equal(await requestUnsubscribe(TOKEN, { fetch: fetchFn }), "done");
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "/api/freemium/unsubscribe");
    assert.equal(calls[0].init.method, "POST");
    assert.equal(calls[0].init.headers["Content-Type"], "application/json");
    assert.deepEqual(JSON.parse(calls[0].init.body), { t: TOKEN });
  });

  test("a missing or misshapen token never reaches the server", async () => {
    const { fetchFn, calls } = answering(200, { ok: true });
    for (const bad of [null, "", "abc", "https://evil.example"]) assert.equal(await requestUnsubscribe(bad, { fetch: fetchFn }), "invalid");
    assert.equal(calls.length, 0);
  });

  test("tells a refused link from a request that may work later, and trusts only an explicit ok", async () => {
    const ask = (fetchFn: typeof fetch) => requestUnsubscribe(TOKEN, { fetch: fetchFn });
    assert.equal(await ask(answering(400, { ok: false, error: "invalid_token" }).fetchFn), "invalid");
    assert.equal(await ask(answering(503, { ok: false, error: "not_saved" }).fetchFn), "failed");
    assert.equal(await ask(answering(429, { ok: false }).fetchFn), "failed");
    assert.equal(await ask(answering(200, { ok: false }).fetchFn), "failed");
    assert.equal(await ask((async () => new Response("<html>Bad gateway</html>", { status: 200 })) as typeof fetch), "failed");
    assert.equal(await ask((async () => { throw new TypeError("fetch failed"); }) as typeof fetch), "failed");
  });
});
