/**
 * Production static serving: the built web app (apps/web/dist) from the API's own origin, so one
 * service answers both and the session cookie, the Origin check and SSE are all same-origin.
 *
 * It runs as the not-found fallback, after every registered route, so it can never shadow one.
 * It also refuses /api and /mcp paths outright: an unknown API path stays a JSON 404 and is never
 * answered with the app's HTML. Any other GET/HEAD gets the file if there is one, and otherwise
 * index.html (the SPA fallback, so a reload on /support/<id> works). A missing file with an
 * extension (an old asset name) is a real 404.
 *
 * Off unless WEB_DIST_DIR is set (development uses Vite; tests set it to a fixture).
 * Test: test/static.test.ts.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { gzipSync } from "node:zlib";
import type { FastifyReply, FastifyRequest } from "fastify";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
};
/** Text formats worth compressing; fonts and images already are. */
const COMPRESSIBLE = new Set([".html", ".js", ".mjs", ".css", ".json", ".map", ".svg", ".txt", ".webmanifest"]);

/**
 * The page may load scripts, styles, fonts and data only from its own origin. React sets styles
 * through the DOM, which a policy allows; 'unsafe-inline' for styles covers style attributes in
 * markup. The favicon is a data: URL.
 */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** Paths that belong to the API and the MCP endpoint, whatever else is registered. */
export function isApiPath(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/") || pathname === "/mcp" || pathname.startsWith("/mcp/");
}

export type StaticFallback = (request: FastifyRequest, reply: FastifyReply) => Promise<boolean>;

interface Entry {
  body: Buffer;
  gzip: Buffer | null;
  type: string;
}

/**
 * Returns the fallback handler: true when it answered the request. Throws at startup when the
 * directory has no index.html, so a wrong WEB_DIST_DIR fails the deploy instead of serving 404s.
 */
export async function staticFallback(dir: string): Promise<StaticFallback> {
  const root = path.resolve(dir);
  const indexPath = path.join(root, "index.html");
  try {
    await stat(indexPath);
  } catch {
    throw new Error(`WEB_DIST_DIR: no index.html in ${root} (build the web app: npm run build -w @deskhand/web)`);
  }
  // The build is immutable while the server runs: read and compress each file once.
  const cache = new Map<string, Entry>();
  const load = async (file: string): Promise<Entry | null> => {
    const hit = cache.get(file);
    if (hit) return hit;
    try {
      if (!(await stat(file)).isFile()) return null;
    } catch {
      return null;
    }
    const ext = path.extname(file).toLowerCase();
    const body = await readFile(file);
    const entry: Entry = {
      body,
      gzip: COMPRESSIBLE.has(ext) && body.length > 1024 ? gzipSync(body) : null,
      type: TYPES[ext] ?? "application/octet-stream",
    };
    cache.set(file, entry);
    return entry;
  };

  return async (request, reply) => {
    if (request.method !== "GET" && request.method !== "HEAD") return false;
    // As sent, before dot segments are resolved: "/api/x/../../index.html" is still an API path.
    if (isApiPath(request.url.split("?")[0] ?? "")) return false;
    let pathname: string;
    try {
      pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    } catch {
      return false;
    }
    if (isApiPath(pathname) || pathname.includes("\0")) return false;

    const file = path.join(root, pathname);
    const inside = file === root || file.startsWith(root + path.sep);
    let entry = inside && pathname !== "/" ? await load(file) : null;
    let isIndex = false;
    if (!entry) {
      // A path that looks like a file and isn't there is a 404, not the app.
      if (path.extname(pathname)) return false;
      entry = await load(indexPath);
      isIndex = true;
      if (!entry) return false;
    }
    const html = isIndex || entry.type.startsWith("text/html");
    reply.header("content-type", entry.type);
    // Vite's asset names carry a content hash; index.html must be revalidated to find new ones.
    reply.header(
      "cache-control",
      !html && pathname.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    );
    if (html) reply.header("content-security-policy", CONTENT_SECURITY_POLICY);
    let body = entry.body;
    if (entry.gzip) {
      reply.header("vary", "Accept-Encoding");
      if (/\bgzip\b/.test(String(request.headers["accept-encoding"] ?? ""))) {
        reply.header("content-encoding", "gzip");
        body = entry.gzip;
      }
    }
    reply.header("content-length", body.length);
    await reply.status(200).send(request.method === "HEAD" ? "" : body);
    return true;
  };
}
