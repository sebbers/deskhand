/**
 * Production serving (docs/DEPLOY.md): the built web app from the API's origin with an SPA
 * fallback that never shadows /api or /mcp, security headers on every response, the Secure
 * session cookie, and the client address taken from the platform's header.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { parseRange } from "../src/static.js";
import { setup, type Harness } from "./helpers.js";

const INDEX = '<!doctype html><html><head><title>Deskhand</title></head><body><div id="root"></div></body></html>';
const SCRIPT = `console.log("${"deskhand ".repeat(400)}");`;
/** Stands in for the tour video: 5,000 bytes, each one its own position (mod 251). */
const VIDEO = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
let outside: string;
let dist: string;
let h: Harness | undefined;

beforeAll(async () => {
  outside = await mkdtemp(path.join(tmpdir(), "deskhand-static-"));
  dist = path.join(outside, "dist");
  await mkdir(path.join(dist, "assets"), { recursive: true });
  await writeFile(path.join(dist, "index.html"), INDEX);
  await writeFile(path.join(dist, "assets", "index-abc123.js"), SCRIPT);
  await writeFile(path.join(dist, "assets", "inter-abc123.woff2"), Buffer.from([1, 2, 3, 4]));
  await writeFile(path.join(dist, "robots.txt"), "User-agent: *\nDisallow: /api/\n");
  await writeFile(path.join(dist, "tour.webm"), VIDEO);
  // A file next to the build directory that must never be served.
  await writeFile(path.join(outside, "secret.txt"), "not for visitors");
});
afterAll(() => rm(outside, { recursive: true, force: true }));
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const get = (url: string, headers: Record<string, string> = {}) => h!.app.inject({ method: "GET", url, headers });

describe("static serving of the built web app", () => {
  it("serves index.html at / and for client routes (deep link reload), with a content security policy", async () => {
    h = await setup({ webDistDir: dist });
    for (const url of ["/", "/support", "/support/11111111-2222-4333-8444-555555555555", "/orders?q=1042"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(200);
      expect(res.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(res.headers["cache-control"]).toBe("no-cache");
      expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(res.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
      expect(res.body).toBe(INDEX);
    }
  });

  it("serves hashed assets with a long cache, gzipped when the client accepts it, and other files as they are", async () => {
    h = await setup({ webDistDir: dist });
    const plain = await get("/assets/index-abc123.js");
    expect(plain.statusCode).toBe(200);
    expect(plain.headers["content-type"]).toBe("text/javascript; charset=utf-8");
    expect(plain.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(plain.headers["content-encoding"]).toBeUndefined();
    expect(plain.body).toBe(SCRIPT);

    const zipped = await get("/assets/index-abc123.js", { "accept-encoding": "gzip, br" });
    expect(zipped.headers["content-encoding"]).toBe("gzip");
    expect(zipped.headers.vary).toContain("Accept-Encoding");
    expect(zipped.rawPayload.length).toBeLessThan(SCRIPT.length / 4);
    expect(gunzipSync(zipped.rawPayload).toString()).toBe(SCRIPT);

    const font = await get("/assets/inter-abc123.woff2", { "accept-encoding": "gzip" });
    expect(font.headers["content-type"]).toBe("font/woff2");
    expect(font.headers["content-encoding"]).toBeUndefined();
    expect([...font.rawPayload]).toEqual([1, 2, 3, 4]);

    const robots = await get("/robots.txt");
    expect(robots.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(robots.headers["cache-control"]).toBe("no-cache");

    const head = await h.app.inject({ method: "HEAD", url: "/assets/index-abc123.js" });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe(String(SCRIPT.length));
    expect(head.body).toBe("");
  });

  it("serves video whole without a Range header: video/webm, never gzipped, cached for a while, ranges advertised", async () => {
    h = await setup({ webDistDir: dist });
    const res = await get("/tour.webm", { "accept-encoding": "gzip, br" });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toBe("video/webm");
    expect(res.headers["content-encoding"]).toBeUndefined();
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers["content-range"]).toBeUndefined();
    expect(res.headers["content-length"]).toBe("5000");
    // A fixed name, so not immutable: an hour, then it is fetched again.
    expect(res.headers["cache-control"]).toBe("public, max-age=3600");
    expect(res.headers["content-security-policy"]).toBeUndefined();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.rawPayload.equals(VIDEO)).toBe(true);

    const head = await h.app.inject({ method: "HEAD", url: "/tour.webm" });
    expect(head.statusCode).toBe(200);
    expect(head.headers["content-length"]).toBe("5000");
    expect(head.headers["accept-ranges"]).toBe("bytes");
    expect(head.body).toBe("");
  });

  it("answers a single byte range with 206: first bytes, a middle range, open-ended, a suffix, and an end past the file", async () => {
    h = await setup({ webDistDir: dist });
    const cases: [string, number, number][] = [
      ["bytes=0-1", 0, 1], // Safari's first probe
      ["bytes=0-99", 0, 99],
      ["bytes=1000-1999", 1000, 1999],
      ["bytes=4000-", 4000, 4999],
      ["bytes=-500", 4500, 4999],
      ["bytes=-9999", 0, 4999], // a suffix longer than the file is the whole file
      ["bytes=4900-99999", 4900, 4999], // the end is clamped
      ["bytes=4999-4999", 4999, 4999],
    ];
    for (const [range, start, end] of cases) {
      const res = await get("/tour.webm", { range, "accept-encoding": "gzip" });
      expect(res.statusCode, range).toBe(206);
      expect(res.headers["content-range"], range).toBe(`bytes ${start}-${end}/5000`);
      expect(res.headers["content-length"], range).toBe(String(end - start + 1));
      expect(res.headers["accept-ranges"]).toBe("bytes");
      expect(res.headers["content-type"]).toBe("video/webm");
      expect(res.headers["content-encoding"]).toBeUndefined();
      expect(res.rawPayload.equals(VIDEO.subarray(start, end + 1)), range).toBe(true);
    }
    const head = await h.app.inject({ method: "HEAD", url: "/tour.webm", headers: { range: "bytes=10-19" } });
    expect(head.statusCode).toBe(206);
    expect(head.headers["content-range"]).toBe("bytes 10-19/5000");
    expect(head.headers["content-length"]).toBe("10");
    expect(head.body).toBe("");
  });

  it("an unsatisfiable range is a 416 that says how long the file is; a range it does not understand gets the whole file", async () => {
    h = await setup({ webDistDir: dist });
    for (const range of ["bytes=5000-", "bytes=5000-6000", "bytes=99999-", "bytes=-0"]) {
      const res = await get("/tour.webm", { range });
      expect(res.statusCode, range).toBe(416);
      expect(res.headers["content-range"], range).toBe("bytes */5000");
      expect(res.body).toBe("");
    }
    // Several ranges, another unit, or nonsense: ignored, as a server may, and answered in full.
    for (const range of ["bytes=0-1,10-11", "items=0-1", "bytes=abc", "bytes=-", "bytes=9-3", "bytes=1e3-"]) {
      const res = await get("/tour.webm", { range });
      expect(res.statusCode, range).toBe(200);
      expect(res.headers["content-range"], range).toBeUndefined();
      expect(res.rawPayload.length, range).toBe(5000);
    }
    expect(parseRange(undefined, 5000)).toBeNull();
    expect(parseRange("bytes=0-", 0)).toBe("unsatisfiable");
    expect(parseRange("bytes=-5", 0)).toBe("unsatisfiable");
    expect(parseRange(" bytes=2-3 ", 5000)).toEqual({ start: 2, end: 3 });
  });

  it("ranges are for video only, and the video path keeps the guards: no API shadowing, no traversal, a missing file is a 404", async () => {
    h = await setup({ webDistDir: dist });
    // Other files ignore Range and are sent whole, as before.
    const script = await get("/assets/index-abc123.js", { range: "bytes=0-9" });
    expect(script.statusCode).toBe(200);
    expect(script.headers["accept-ranges"]).toBeUndefined();
    expect(script.body).toBe(SCRIPT);
    // A video name that is not there is a 404 (it has an extension), never the app's HTML.
    const missing = await get("/other.webm", { range: "bytes=0-1" });
    expect(missing.statusCode).toBe(404);
    expect(missing.headers["content-type"]).toContain("application/json");
    // Under /api and /mcp it stays their JSON 404.
    for (const url of ["/api/tour.webm", "/mcp/tour.webm"]) {
      const res = await get(url, { range: "bytes=0-1" });
      expect(res.statusCode, url).toBe(404);
      expect(res.headers["content-type"], url).toContain("application/json");
    }
    expect((await get("/..%2Fsecret.txt", { range: "bytes=0-1" })).statusCode).toBe(404);
    // POST is not served.
    expect((await h.app.inject({ method: "POST", url: "/tour.webm" })).statusCode).toBe(404);
  });

  it("never shadows the API or MCP: their routes answer, and unknown paths under them stay JSON 404s", async () => {
    h = await setup({ webDistDir: dist });
    expect((await get("/api/health")).json()).toEqual({ ok: true });
    expect((await get("/api/session")).statusCode).toBe(401);
    for (const url of ["/api", "/api/", "/api/nope", "/mcp/extra"]) {
      const res = await get(url);
      expect(res.statusCode, url).toBe(404);
      expect(res.headers["content-type"], url).toContain("application/json");
      expect(res.body).not.toContain("<!doctype html>");
    }
    expect((await get("/mcp")).statusCode).toBe(405);
    const created = await h.app.inject({ method: "POST", url: "/api/demo" });
    expect(created.statusCode).toBe(201);
    // Only GET and HEAD fall back to the app.
    expect((await h.app.inject({ method: "POST", url: "/support" })).statusCode).toBe(404);
  });

  it("a missing asset is a 404, and nothing outside the build directory is served", async () => {
    h = await setup({ webDistDir: dist });
    const missing = await get("/assets/index-old999.js");
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "not_found" } });
    for (const url of ["/../secret.txt", "/%2e%2e/secret.txt", "/assets/../../secret.txt", "/..%2fsecret.txt"]) {
      const res = await get(url);
      expect(res.body, url).not.toContain("not for visitors");
      expect(res.statusCode, url).toBe(404);
    }
  });

  it("is off unless WEB_DIST_DIR is set, and a directory without a build fails at startup", async () => {
    h = await setup();
    expect(h.config.webDistDir).toBeNull();
    const res = await get("/");
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ error: { code: "not_found" } });

    await expect(buildApp({ ...h.config, webDistDir: outside }, { db: h.t.db })).rejects.toThrow(/no index\.html/);
  });
});

describe("production behind the platform's proxy", () => {
  it("every response carries the security headers; https in production adds HSTS", async () => {
    h = await setup({ webDistDir: dist, nodeEnv: "production", trustProxy: true });
    for (const url of ["/", "/api/health", "/api/nope", "/assets/index-abc123.js"]) {
      const res = await get(url, { "x-forwarded-proto": "https" });
      expect(res.headers["x-content-type-options"], url).toBe("nosniff");
      expect(res.headers["x-frame-options"], url).toBe("DENY");
      expect(res.headers["referrer-policy"], url).toBe("same-origin");
      expect(res.headers["strict-transport-security"], url).toMatch(/max-age=31536000/);
    }
    expect((await get("/api/health")).headers["strict-transport-security"]).toBeUndefined();
  });

  it("the session cookie is Secure, HttpOnly and SameSite=Lax in production; a same-origin https POST passes the Origin check", async () => {
    h = await setup({ nodeEnv: "production", trustProxy: true });
    const proxied = { "x-forwarded-proto": "https", host: "deskhand-demo.fly.dev" };
    const created = await h.app.inject({
      method: "POST",
      url: "/api/demo",
      headers: { ...proxied, origin: "https://deskhand-demo.fly.dev" },
    });
    expect(created.statusCode).toBe(201);
    const cookie = created.cookies.find((c) => c.name === "dh_session")!;
    expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: "Lax", path: "/" });

    // Another site posting with the visitor's cookie is refused (CSRF).
    const foreign = await h.app.inject({
      method: "POST",
      url: "/api/session/reset",
      headers: { ...proxied, origin: "https://evil.example", cookie: `dh_session=${cookie.value}` },
    });
    expect(foreign.statusCode).toBe(403);
    const own = await h.app.inject({
      method: "POST",
      url: "/api/settings/agent-level",
      headers: { ...proxied, origin: "https://deskhand-demo.fly.dev", cookie: `dh_session=${cookie.value}` },
      payload: { agentLevel: "actions_with_approval" },
    });
    expect(own.statusCode).toBe(200);
  });

  it("counts the demo-store quota by the platform's client address header, not by X-Forwarded-For", async () => {
    h = await setup({ demoStoresPerIpPerHour: 1, trustProxy: true, clientIpHeader: "fly-client-ip" });
    const create = (client: string, forwarded: string) =>
      h!.app.inject({
        method: "POST",
        url: "/api/demo",
        headers: { "fly-client-ip": client, "x-forwarded-for": forwarded },
      });
    expect((await create("203.0.113.7", "10.0.0.1")).statusCode).toBe(201);
    // Same client, a different made-up X-Forwarded-For: still the same address.
    expect((await create("203.0.113.7", "10.9.9.9")).statusCode).toBe(429);
    expect((await create("198.51.100.9", "10.0.0.1")).statusCode).toBe(201);
  });

  it("reads the deploy settings from the environment", () => {
    const config = loadConfig({
      NODE_ENV: "production",
      DATABASE_URL: "postgres://app@pooler.example/db",
      MIGRATE_DATABASE_URL: "postgres://app@direct.example/db",
      MIGRATE_ON_START: "false",
      WEB_DIST_DIR: "/app/apps/web/dist",
      CLIENT_IP_HEADER: "Fly-Client-IP",
      TRUST_PROXY: "true",
    });
    expect(config).toMatchObject({
      databaseUrl: "postgres://app@pooler.example/db",
      migrateDatabaseUrl: "postgres://app@direct.example/db",
      migrateOnStart: false,
      webDistDir: "/app/apps/web/dist",
      clientIpHeader: "fly-client-ip",
      trustProxy: true,
    });
    // Defaults: one URL for both, migrate on start, no static serving.
    const local = loadConfig({ DATABASE_URL: "postgres://localhost:5434/deskhand" });
    expect(local).toMatchObject({
      migrateDatabaseUrl: "postgres://localhost:5434/deskhand",
      migrateOnStart: true,
      webDistDir: null,
      clientIpHeader: null,
    });
  });
});
