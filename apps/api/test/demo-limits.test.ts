/** Abuse limits on creating demo stores: per client address per hour, and a global live cap. */
import { afterEach, describe, expect, it } from "vitest";
import { setup, type Harness } from "./helpers.js";

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const create = (app: Harness["app"], ip = "203.0.113.7") =>
  app.inject({ method: "POST", url: "/api/demo", remoteAddress: ip });

describe("demo store limits", () => {
  it("allows N new stores per address per hour, then 429 rate_limited; other addresses unaffected", async () => {
    h = await setup({ demoStoresPerIpPerHour: 2 });
    expect((await create(h.app)).statusCode).toBe(201);
    expect((await create(h.app)).statusCode).toBe(201);
    const third = await create(h.app);
    expect(third.statusCode).toBe(429);
    expect(third.json()).toMatchObject({ error: { code: "rate_limited" } });
    expect((await create(h.app, "198.51.100.9")).statusCode).toBe(201);
  });

  it("caps live demo stores across everyone", async () => {
    h = await setup({ maxLiveDemoStores: 1 });
    expect((await create(h.app, "198.51.100.1")).statusCode).toBe(201);
    const full = await create(h.app, "198.51.100.2");
    expect(full.statusCode).toBe(429);
    expect(full.json()).toMatchObject({ error: { code: "rate_limited" } });
  });
});
