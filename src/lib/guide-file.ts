/**
 * The guide's PDF. It lives in the private content repository, because this
 * repository is public: a file under `public/` could be fetched without giving
 * an address. The server reads it with GITHUB_CONTENT_TOKEN and keeps a copy on
 * disk for an hour.
 */
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { GUIDE } from "./guide.ts";

const CONTENT_REPO = "Ligerian-labs/ai-learning-content";
const CONTENT_BRANCH = "main";
const CACHE_TTL_MS = 60 * 60 * 1000;
/** After a failed fetch, GitHub is left alone for this long and the copy on disk serves. */
const RETRY_AFTER_MS = 60 * 1000;

export interface GuideFileEnv {
  token: string | null;
  cacheDir: string;
  fetch: typeof fetch;
  now?: () => number;
  log?: Pick<Console, "warn" | "error">;
}

/** Where the running server keeps its copy and which token it reads the repository with. */
export function serverFileEnv(): GuideFileEnv {
  return { token: process.env.GITHUB_CONTENT_TOKEN || null, cacheDir: join(process.cwd(), "data", "freemium-cache"), fetch };
}

const isPdf = (bytes: Uint8Array) => bytes.length > 4 && Buffer.from(bytes.subarray(0, 5)).toString("latin1") === "%PDF-";

// Per cache folder: the fetch in flight, shared by the downloads that arrive
// meanwhile, and the time of the last failure.
const inFlight = new Map<string, Promise<Uint8Array | null>>();
const failedAt = new Map<string, number>();

/** The copy on disk, only if it is a whole PDF. */
async function cachedPdf(path: string): Promise<Uint8Array | null> {
  const bytes = await readFile(path).catch(() => null);
  return bytes && isPdf(bytes) ? bytes : null;
}

async function fetchPdf(env: GuideFileEnv, cached: string): Promise<Uint8Array | null> {
  const log = env.log ?? console;
  if (!env.token) {
    log.error("[GUIDE] GITHUB_CONTENT_TOKEN is not set: the PDF cannot be fetched");
    return null;
  }
  let bytes: Uint8Array;
  try {
    const response = await env.fetch(`https://api.github.com/repos/${CONTENT_REPO}/contents/${GUIDE.contentPath}?ref=${CONTENT_BRANCH}`, {
      headers: { Authorization: `token ${env.token}`, Accept: "application/vnd.github.raw+json" },
      signal: AbortSignal.timeout(15000),
    });
    if (!response.ok) {
      log.warn(`[GUIDE] GitHub answered ${response.status} for ${GUIDE.contentPath}`);
      return null;
    }
    bytes = new Uint8Array(await response.arrayBuffer());
  } catch (err) {
    log.warn(`[GUIDE] could not fetch the PDF: ${err instanceof Error ? err.message : "unknown"}`);
    return null;
  }
  if (!isPdf(bytes)) {
    log.warn(`[GUIDE] ${GUIDE.contentPath} is not a PDF`);
    return null;
  }
  // Written beside the copy, then renamed: a download never reads half a file.
  // A disk that refuses the write does not cost the visitor the file just fetched.
  try {
    await mkdir(env.cacheDir, { recursive: true });
    const part = `${cached}.${process.pid}.part`;
    await writeFile(part, bytes);
    await rename(part, cached);
  } catch (err) {
    log.warn(`[GUIDE] could not keep a copy of the PDF: ${err instanceof Error ? err.message : "unknown"}`);
  }
  return bytes;
}

/** The PDF bytes, or null when they cannot be read. A stale copy beats no copy. */
export async function readGuidePdf(env: GuideFileEnv): Promise<Uint8Array | null> {
  const now = env.now ?? Date.now;
  const cached = join(env.cacheDir, GUIDE.fileName);
  const age = await stat(cached).then((info) => now() - info.mtimeMs, () => Infinity);
  if (age < CACHE_TTL_MS) {
    const fresh = await cachedPdf(cached);
    if (fresh) return fresh;
  }
  if (now() - (failedAt.get(env.cacheDir) ?? -Infinity) < RETRY_AFTER_MS) return cachedPdf(cached);

  let fetching = inFlight.get(env.cacheDir);
  if (!fetching) {
    fetching = fetchPdf(env, cached).finally(() => inFlight.delete(env.cacheDir));
    inFlight.set(env.cacheDir, fetching);
  }
  const fetched = await fetching;
  if (fetched) {
    failedAt.delete(env.cacheDir);
    return fetched;
  }
  failedAt.set(env.cacheDir, now());
  return cachedPdf(cached);
}
