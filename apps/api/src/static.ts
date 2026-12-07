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
 * Video (the landing page's tour) is not read into memory or compressed: it is streamed from disk
 * and answers single byte-range requests (206), which Safari needs to play it at all and every
 * browser needs to seek.
 *
 * Off unless WEB_DIST_DIR is set (development uses Vite; tests set it to a fixture).
 * Test: test/static.test.ts.
 */
import { createReadStream } from "node:fs";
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
  ".webm": "video/webm",
  ".mp4": "video/mp4",
};
/** Streamed from disk with byte ranges, never cached in memory or gzipped (already compressed). */
const STREAMED = new Set([".webm", ".mp4"]);
/** A file with a fixed name (public/tour.webm) can change between deploys: cached for an hour. */
const UNHASHED_MEDIA_CACHE = "public, max-age=3600";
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
  /** Null for a streamed file: `file` and `size` say what to send. */
  body: Buffer | null;
  gzip: Buffer | null;
  type: string;
  file: string;
  size: number;
}

export type ByteRange = { start: number; end: number } | "unsatisfiable" | null;

/**
 * One byte range from a Range header, for a file of `size` bytes: "bytes=0-99", "bytes=100-" (to
 * the end) or "bytes=-100" (the last 100). The end is clamped to the file. Null means "send the
 * whole file": no header, another unit, a malformed value or several ranges (which a server may
 * ignore). "unsatisfiable" is a well-formed range with nothing in the file to send (416).
 */
export function parseRange(header: string | undefined, size: number): ByteRange {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return null;
  if (m[1] === "") {
    const last = Number(m[2]);
    if (!Number.isSafeInteger(last)) return null;
    if (last === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - last), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Number(m[2]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (m[2] !== "" && end < start) return null;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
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
    let size: number;
    try {
      const info = await stat(file);
      if (!info.isFile()) return null;
      size = info.size;
    } catch {
      return null;
    }
    const ext = path.extname(file).toLowerCase();
    const body = STREAMED.has(ext) ? null : await readFile(file);
    const entry: Entry = {
      body,
      gzip: body && COMPRESSIBLE.has(ext) && body.length > 1024 ? gzipSync(body) : null,
      type: TYPES[ext] ?? "application/octet-stream",
      file,
      size,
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
    if (entry.body === null) {
      // Streamed media: the whole file, or the one range asked for.
      reply.header("accept-ranges", "bytes");
      if (!pathname.startsWith("/assets/")) reply.header("cache-control", UNHASHED_MEDIA_CACHE);
      const rangeHeader = request.headers.range;
      const range = parseRange(typeof rangeHeader === "string" ? rangeHeader : undefined, entry.size);
      if (range === "unsatisfiable") {
        reply.header("content-range", `bytes */${entry.size}`);
        reply.header("content-length", 0);
        await reply.status(416).send("");
        return true;
      }
      const start = range?.start ?? 0;
      const end = range?.end ?? entry.size - 1;
      if (range) reply.header("content-range", `bytes ${start}-${end}/${entry.size}`);
      reply.header("content-length", entry.size === 0 ? 0 : end - start + 1);
      reply.status(range ? 206 : 200);
      if (request.method === "HEAD" || entry.size === 0) await reply.send("");
      else await reply.send(createReadStream(entry.file, { start, end }));
      return true;
    }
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
