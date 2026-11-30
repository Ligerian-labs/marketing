// Real-HTTP checks of the free guide against the built standalone server
// (`npm run build` first). The server runs with no mail key, no link secret and
// no Google key, so nothing is sent anywhere.
// Run: node --test tests/guide-http.test.ts
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { startServer, type TestServer } from "./contact-helpers.ts";

let srv: TestServer;
let base = "";

function post(body: unknown, headers: Record<string, string> = { "Content-Type": "application/json" }) {
  return fetch(`${base}/api/freemium/guide`, { method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body) });
}

before(async () => {
  srv = await startServer();
  base = srv.base;
});

after(() => srv?.stop());

describe("guide page", () => {
  test("asks for an email address only, and says what the visitor agrees to", async () => {
    const response = await fetch(`${base}/freemium/guide-skills-prompt/`);
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /<h1[^>]*>\s*Six skills,\s*<br[^>]*>\s*cinq phrases\s*<\/h1>/);
    assert.match(html, /<input[^>]*type="email"[^>]*name="email"/);
    assert.equal([...html.matchAll(/<input[^>]*name="(\w+)"/g)].map((m) => m[1]).sort().join(), "email,website");
    assert.match(html, /vous acceptez de recevoir les e-mails de Ligerian Labs/);
    assert.match(html, /désinscrire à tout moment/);
    assert.match(html, /<link rel="canonical" href="https:\/\/ligerianlabs\.fr\/freemium\/guide-skills-prompt\/"/);
  });

  test("is in the sitemap and linked from the footer of the home page", async () => {
    assert.match(await (await fetch(`${base}/sitemap.xml`)).text(), /<loc>https:\/\/ligerianlabs\.fr\/freemium\/guide-skills-prompt\/<\/loc>/);
    assert.match(await (await fetch(`${base}/`)).text(), /<a href="\/freemium\/guide-skills-prompt\/"[^>]*>Guide gratuit/);
  });

  test("the PDF is not among the public files", () => {
    const client = fileURLToPath(new URL("../dist/client", import.meta.url));
    const pdfs = (readdirSync(client, { recursive: true }) as string[]).filter((file) => file.toLowerCase().endsWith(".pdf"));
    assert.deepEqual(pdfs, []);
  });
});

describe("POST /api/freemium/guide", () => {
  test("refuses an invalid address with a field message", async () => {
    const response = await post({ email: "camille", website: "" });
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.match(body.fields.email, /adresse email valide/);
  });

  test("refuses a body that is not JSON, and one that is too large", async () => {
    assert.equal((await post("<email>camille@example.invalid</email>", { "Content-Type": "application/xml" })).status, 415);
    assert.equal((await post({ email: "camille@example.invalid", pad: "x".repeat(8000) })).status, 413);
  });

  test("a filled honeypot looks accepted", async () => {
    const response = await post({ email: "bot@example.invalid", website: "https://spam.example" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
  });

  test("without a mail key it says so and never claims the guide was sent", async () => {
    const response = await post({ email: "camille@example.invalid", website: "" });
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, "unavailable");
    assert.match(srv.log(), /\[GUIDE\] request refused/);
  });
});

describe("GET /api/freemium/guide-download", () => {
  test("a missing or made-up link goes back to the page instead of serving the file", async () => {
    for (const query of ["", "?t=1900000000000.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"]) {
      const response = await fetch(`${base}/api/freemium/guide-download${query}`, { redirect: "manual" });
      assert.equal(response.status, 302);
      assert.equal(response.headers.get("location"), "/freemium/guide-skills-prompt/?lien=invalide");
    }
  });
});
