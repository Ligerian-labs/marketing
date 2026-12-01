// Real-HTTP checks of the one-click unsubscribe against the built server
// (`npm run build` first), once as tests usually run it and once through the
// production entry. The servers run with no mail key and no Google key, and
// with a key pair made here, so nothing is sent or written anywhere.
// Run: node --test tests/unsubscribe-http.test.ts
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { PRODUCTION_ENTRY, startServer, type TestServer } from "./contact-helpers.ts";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
// The variable takes the PEM in base64, as it would be pasted in a deployment.
const env = { UNSUBSCRIBE_PUBLIC_KEY: Buffer.from(publicKey.export({ type: "spki", format: "pem" })).toString("base64") };

function tokenFor(email: string): string {
  const payload = Buffer.from(JSON.stringify({ e: email.trim().toLowerCase(), v: 1 })).toString("base64url");
  return `${payload}.${sign(null, Buffer.from(payload), privateKey).toString("base64url")}`;
}

const API = "/api/freemium/unsubscribe";
const ONE_CLICK = { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" };

describe("unsubscribe on the built server", () => {
  let srv: TestServer;
  const json = (body: unknown) => fetch(`${srv.base}${API}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  before(async () => {
    srv = await startServer({ env });
  });
  after(() => srv?.stop());

  test("the page offers one button, a way out by email, and stays out of search engines", async () => {
    const response = await fetch(`${srv.base}/desinscription/?t=${tokenFor("camille@example.invalid")}`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<h1[^>]*>Désinscription<\/h1>/);
    assert.match(html, /<button[^>]*id="unsub-button"[^>]*>Me désinscrire<\/button>/);
    assert.equal([...html.matchAll(/<button[^>]*class="[^"]*ll-btn/g)].length, 1, "one button");
    assert.match(html, /C'est fait\. Vous ne recevrez plus nos e-mails\./);
    assert.match(html, /href="mailto:bonjour@ligerianlabs\.fr\?subject=D%C3%A9sinscription"/);
    assert.match(html, /<meta name="robots" content="noindex/);
    assert.ok(!html.includes("camille@example.invalid"), "the page is the same for every reader");
    // Without JavaScript or without a token, the way out by email is what shows.
    assert.match(html, /<div id="unsub-ask"[^>]*hidden/);
    assert.ok(!/<div id="unsub-mail"[^>]*hidden/.test(html));
  });

  test("the page is not in the sitemap, and the home page does not link to it", async () => {
    assert.ok(!(await (await fetch(`${srv.base}/sitemap.xml`)).text()).includes("desinscription"));
    assert.ok(!(await (await fetch(`${srv.base}/`)).text()).includes("desinscription"));
  });

  test("GET leads to the page and writes nothing", async () => {
    const token = tokenFor("scanner@example.invalid");
    for (const method of ["GET", "HEAD"]) {
      const response = await fetch(`${srv.base}${API}?t=${token}`, { method, redirect: "manual" });
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), `/desinscription/?t=${token}`);
    }
    const bare = await fetch(`${srv.base}${API}?t=nonsense`, { redirect: "manual" });
    assert.equal(bare.headers.get("location"), "/desinscription/");
    assert.ok(!srv.log().includes("[UNSUBSCRIBE]"), "no attempt to label or email anybody");
  });

  test("POST with an invalid token is refused", async () => {
    for (const body of [{}, { t: "abc" }, { t: tokenFor("camille@example.invalid").replace(/.$/, "") }]) {
      const response = await json(body);
      assert.equal(response.status, 400);
      assert.equal((await response.json()).error, "invalid_token");
    }
    // Signed, but by the key in the code's place: only the key the server was given counts.
    const other = generateKeyPairSync("ed25519").privateKey;
    const payload = Buffer.from(JSON.stringify({ e: "camille@example.invalid", v: 1 })).toString("base64url");
    assert.equal((await json({ t: `${payload}.${sign(null, Buffer.from(payload), other).toString("base64url")}` })).status, 400);
  });

  test("POST with a valid token and no service to record it says it did not work", async () => {
    const response = await json({ t: tokenFor("camille@example.invalid") });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "not_saved");
    assert.match(srv.log(), /\[UNSUBSCRIBE\] request refused/);
    assert.ok(!srv.log().includes("camille@example.invalid"));
  });
});

describe("unsubscribe through the production entry", () => {
  let srv: TestServer;

  before(async () => {
    srv = await startServer({ entry: PRODUCTION_ENTRY, env });
  });
  after(() => srv?.stop());

  test("a mail program's one-click post reaches the route, with no Origin and no token of ours but the link's", async () => {
    const multipart = { method: "POST", headers: { "Content-Type": "multipart/form-data; boundary=x" }, body: '--x\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--x--\r\n' };
    for (const [n, init] of ([ONE_CLICK, multipart, { method: "POST" }] as RequestInit[]).entries()) {
      // 503 is the route's own answer here: the token was accepted, and this server has nowhere to record it.
      const valid = await fetch(`${srv.base}${API}?t=${tokenFor(`reader${n}@example.invalid`)}`, init);
      assert.equal(valid.status, 503, JSON.stringify(init.headers));
      assert.equal((await valid.json()).error, "not_saved");
      const invalid = await fetch(`${srv.base}${API}?t=abc`, init);
      assert.equal(invalid.status, 400);
      assert.equal((await invalid.json()).error, "invalid_token");
    }
    const inBody = await fetch(`${srv.base}${API}`, { ...ONE_CLICK, body: `List-Unsubscribe=One-Click&t=${tokenFor("form@example.invalid")}` });
    assert.equal(inBody.status, 503);
  });

  test("GET still only leads to the page", async () => {
    const token = tokenFor("scanner@example.invalid");
    const response = await fetch(`${srv.base}${API}?t=${token}`, { redirect: "manual" });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), `/desinscription/?t=${token}`);
    assert.equal((await fetch(`${srv.base}/desinscription/?t=${token}`)).status, 200);
  });

  test("every other route still refuses a form posted from elsewhere", async () => {
    for (const path of ["/api/freemium/guide", "/api/stripe/checkout", "/api/auth/logout", "/api/freemium/unsubscribe/extra", "/api/freemium/guide-download"]) {
      const response = await fetch(`${srv.base}${path}`, { ...ONE_CLICK, redirect: "manual" });
      assert.equal(response.status, 403, path);
    }
  });
});
