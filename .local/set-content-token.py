#!/usr/bin/env python3
"""Replace GITHUB_CONTENT_TOKEN of the marketing app on Dokploy, then redeploy.

The token comes in the SECRET environment variable and is never printed. It is
checked first: it must read the guide's PDF in Ligerian-labs/ai-learning-content.
Every other variable of the app is kept as it is.
"""
import json, os, re, sys, urllib.error, urllib.request

APP = "sojr4csGy6R5r8sLxsgm_"
PDF = "https://api.github.com/repos/Ligerian-labs/ai-learning-content/contents/freemium/six-skills-cinq-phrases.pdf?ref=main"

token = os.environ.get("SECRET", "").strip()
base = os.environ.get("DOKPLOY_URL", "").rstrip("/")
key = os.environ.get("DOKPLOY_API_KEY", "")
if not token or not base or not key:
    sys.exit("missing SECRET, DOKPLOY_URL or DOKPLOY_API_KEY in the environment: nothing changed")

if token.startswith("$"):
    sys.exit("the secret did not reach the script: it received the placeholder text, not the token. Nothing changed.")
kind = "fine-grained" if token.startswith("github_pat_") else "classic" if token.startswith("ghp_") else "not a GitHub personal access token"
print(f"token received: {kind}, {len(token)} characters")

request = urllib.request.Request(PDF, headers={"Authorization": f"token {token}", "Accept": "application/vnd.github.raw+json"})
try:
    with urllib.request.urlopen(request, timeout=30) as response:
        head = response.read(5)
except urllib.error.HTTPError as error:
    sys.exit(f"GitHub answered {error.code} for the PDF with this token: it cannot read Ligerian-labs/ai-learning-content. Nothing changed.")
if head != b"%PDF-":
    sys.exit("GitHub did not return a PDF with this token. Nothing changed.")
print("the token reads the PDF")

def dokploy(method, path, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(f"{base}/api/{path}", method=method, data=data, headers={"x-api-key": key, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as response:
        raw = response.read()
        return json.loads(raw) if raw else None

app = dokploy("GET", f"application.one?applicationId={APP}")
env = app.get("env") or ""
names = lambda text: sorted(set(re.findall(r"^([A-Z0-9_]+)=", text, flags=re.M)))
before = names(env)
if "GITHUB_CONTENT_TOKEN" not in before:
    sys.exit("GITHUB_CONTENT_TOKEN is not among the app's variables. Nothing changed.")
updated = re.sub(r"^GITHUB_CONTENT_TOKEN=.*$", lambda _: f"GITHUB_CONTENT_TOKEN={token}", env, flags=re.M)
dokploy("POST", "application.saveEnvironment", {"applicationId": APP, "env": updated, "buildArgs": app.get("buildArgs"), "buildSecrets": app.get("buildSecrets"), "createEnvFile": app.get("createEnvFile")})
after = dokploy("GET", f"application.one?applicationId={APP}")
if names(after.get("env") or "") != before:
    sys.exit("the variable names changed unexpectedly: check the app in Dokploy before deploying")
print(f"GITHUB_CONTENT_TOKEN replaced, {len(before)} variables kept")
dokploy("POST", "application.redeploy", {"applicationId": APP})
print("redeploy started")
