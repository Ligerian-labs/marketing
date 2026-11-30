/**
 * The guide's PDF. It lives in the private content repository, because this
 * repository is public: a file under `public/` could be fetched without giving
 * an address. The server reads it with GITHUB_CONTENT_TOKEN and keeps a copy on
 * disk for an hour.
 */
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GUIDE } from "./guide.ts";

const CONTENT_REPO = "Ligerian-labs/ai-learning-content";
const CONTENT_BRANCH = "main";
const CACHE_TTL_MS = 60 * 60 * 1000;

export interface GuideFileEnv {
  token: string | null;
  cacheDir: string;
  fetch: typeof fetch;
  now?: () => number;
  log?: Pick<Console, "warn" | "error">;
}

const isPdf = (bytes: Uint8Array) => bytes.length > 4 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";

/** The PDF bytes, or null when they cannot be read. A stale copy beats no copy. */
export async function readGuidePdf(env: GuideFileEnv): Promise<Uint8Array | null> {
  const log = env.log ?? console;
  const cached = join(env.cacheDir, GUIDE.fileName);
  const age = await stat(cached).then((info) => (env.now?.() ?? Date.now()) - info.mtimeMs, () => Infinity);
  if (age < CACHE_TTL_MS) return readFile(cached);

  const stale = () => readFile(cached).catch(() => null);
  if (!env.token) {
    log.error("[GUIDE] GITHUB_CONTENT_TOKEN is not set: the PDF cannot be fetched");
    return stale();
  }
  try {
    const response = await env.fetch(`https://api.github.com/repos/${CONTENT_REPO}/contents/${GUIDE.contentPath}?ref=${CONTENT_BRANCH}`, {
      headers: { Authorization: `token ${env.token}`, Accept: "application/vnd.github.raw+json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      log.warn(`[GUIDE] GitHub answered ${response.status} for ${GUIDE.contentPath}`);
      return stale();
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!isPdf(bytes)) {
      log.warn(`[GUIDE] ${GUIDE.contentPath} is not a PDF`);
      return stale();
    }
    await mkdir(env.cacheDir, { recursive: true });
    await writeFile(cached, bytes);
    return bytes;
  } catch (err) {
    log.warn(`[GUIDE] could not fetch the PDF: ${err instanceof Error ? err.message : "unknown"}`);
    return stale();
  }
}
