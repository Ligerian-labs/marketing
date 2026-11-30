// Reads the service account key from the app's Dokploy variables inside this
// process (never printed) and asks Google for a token acting as the Workspace
// user. Read-only: it lists contact labels, it writes nothing.
import { buildAssertion, parseServiceAccount } from "/Users/valentindosimont/workspace/marketing-freemium-guide/src/lib/google-contacts.ts";
const base = process.env.DOKPLOY_URL.replace(/\/$/, "");
const app = await (await fetch(`${base}/api/application.one?applicationId=sojr4csGy6R5r8sLxsgm_`, { headers: { "x-api-key": process.env.DOKPLOY_API_KEY } })).json();
const value = (name) => new RegExp(`^${name}=(.+)$`, "m").exec(app.env ?? "")?.[1]?.trim();
const account = parseServiceAccount(value("GOOGLE_SERVICE_ACCOUNT_KEY"));
const user = value("GOOGLE_CONTACTS_USER");
const token = await fetch("https://oauth2.googleapis.com/token", {
  method: "POST",
  headers: { "Content-Type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: buildAssertion(account, user, new Date()) }),
});
const reply = await token.json();
console.log("sign-in as", user, "->", token.status, reply.error ?? "ok", reply.error_description ?? "");
if (reply.access_token) {
  const groups = await fetch("https://people.googleapis.com/v1/contactGroups?pageSize=1000&groupFields=name,groupType", { headers: { Authorization: `Bearer ${reply.access_token}` } });
  const body = await groups.json();
  console.log("People API ->", groups.status, groups.ok ? `labels: ${(body.contactGroups ?? []).filter((g) => g.groupType === "USER_CONTACT_GROUP").map((g) => g.name).join(", ") || "none yet"}` : body.error?.message);
}
