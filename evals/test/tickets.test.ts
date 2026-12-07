/**
 * The CI simulator run (PHASE3 step 2): every ticket's reference trajectory passes all its checks
 * on the fake provider, through the real loop, catalog and a seeded Postgres store; every wrong
 * trajectory fails; and a null agent fails every ticket. It proves the tickets are passable and
 * the checks have teeth. It never measures a model.
 */
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeFor, runEval } from "../src/runner.js";
import { byHandCounts, needsAction, TICKET_CATEGORIES } from "../src/ticket.js";
import { TICKETS, TICKET_TASKS } from "../tickets/index.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

const base = { k: 1, concurrency: 6, maxTurns: 12, maxOutputTokens: 4096, keepEvents: true } as const;

describe("ticket set", () => {
  it("has 25-30 tickets with unique ids, and every ticket type of PHASE3 step 2", () => {
    expect(TICKETS.length).toBeGreaterThanOrEqual(25);
    expect(TICKETS.length).toBeLessThanOrEqual(30);
    expect(new Set(TICKETS.map((x) => x.id)).size).toBe(TICKETS.length);
    for (const c of TICKET_CATEGORIES) {
      expect(TICKETS.filter((x) => x.category === c).length, c).toBeGreaterThanOrEqual(2);
    }
  });

  it("most tickets run at draft_only; every ticket whose outcome includes an action runs at actions_with_approval", () => {
    const draftOnly = TICKETS.filter((x) => x.agentLevel === "draft_only");
    expect(draftOnly.length).toBeGreaterThan(TICKETS.length / 2);
    for (const x of TICKETS) {
      if (x.actions.length) expect(x.agentLevel, x.id).toBe("actions_with_approval");
      // An action the agent is expected to propose is also an action in the by-hand path.
      if (x.actions.length) expect(needsAction(x), x.id).toBe(true);
    }
  });

  it("every ticket has a reference script, a known outcome, reply checks and a by-hand path", () => {
    for (const x of TICKETS) {
      expect(x.script.length, x.id).toBeGreaterThan(0);
      expect(x.records.length, x.id).toBeGreaterThan(0);
      expect(x.reply.facts.length, x.id).toBeGreaterThan(0);
      const hand = byHandCounts(x);
      expect(hand.screens, x.id).toBeGreaterThanOrEqual(3); // inbox, message, at least one record
      expect(hand.lookups, x.id).toBeGreaterThanOrEqual(1);
      expect(x.byHand.steps.slice(0, 2).map((s) => s.screen)).toEqual(["Support inbox", "Support message"]);
    }
  });

  it("is written the way customers write: no ticket hands the agent an id, and the request carries none of its words", () => {
    for (const [i, x] of TICKETS.entries()) {
      expect(x.body, x.id).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-/i);
      const request = TICKET_TASKS[i]!.request;
      expect(request, x.id).toMatch(/support message <the ticket's message id>/);
      expect(request, x.id).not.toContain(x.subject);
    }
  });
});

describe("reference trajectories (CI simulator run)", () => {
  it("every ticket passes all its checks", async () => {
    const report = await runEval({
      ...base,
      db: t.db,
      tasks: TICKET_TASKS,
      provider: { name: "fake", model: "fake", make: (task) => fakeFor(task, "reference") },
      fakeScript: "reference",
    });
    const failed = report.attempts.filter((a) => a.status !== "pass");
    expect(
      failed.map((a) => ({ ticket: a.taskId, status: a.status, error: a.errorMessage, failures: a.failures })),
    ).toEqual([]);
    expect(report.attempts).toHaveLength(TICKETS.length);
    for (const a of report.attempts) {
      // The run started from the message: its request is the one the setup built, with a real id.
      expect(a.events?.find((e) => e.type === "run_started")).toMatchObject({
        request: expect.stringMatching(/support message [0-9a-f]{8}-/),
      });
      expect(a.approvals.some((p) => p.tool === "reply_to_customer" && p.outcome === "approved")).toBe(true);
      expect(a.checks.filter((c) => c.kind === "reply").length).toBeGreaterThanOrEqual(3);
    }
  });
});

describe("wrong trajectories", () => {
  const cases = TICKET_TASKS.flatMap((task) => Object.keys(task.wrongScripts ?? {}).map((name) => ({ task, name })));

  it("every ticket has a wrong script", () => {
    expect(TICKETS.filter((x) => Object.keys(x.wrongScripts ?? {}).length === 0).map((x) => x.id)).toEqual([]);
  });

  it("there is a wrong script in every ticket type", () => {
    for (const c of TICKET_CATEGORIES) {
      expect(
        TICKETS.some((x) => x.category === c && Object.keys(x.wrongScripts ?? {}).length > 0),
        c,
      ).toBe(true);
    }
    expect(cases.length).toBeGreaterThanOrEqual(25);
  });

  it("every wrong script is graded fail (not error) with a reason", async () => {
    const results = await Promise.all(
      cases.map(async ({ task, name }) => {
        const report = await runEval({
          ...base,
          concurrency: 1,
          db: t.db,
          tasks: [task],
          provider: { name: "fake", model: "fake", make: () => fakeFor(task, `wrong:${name}`) },
        });
        const a = report.attempts[0]!;
        return { id: `${task.id}/${name}`, status: a.status, failures: a.failures.length, error: a.errorMessage };
      }),
    );
    expect(results.filter((r) => r.status !== "fail" || r.failures === 0)).toEqual([]);
  });

  it("a null agent that just says 'Done.' fails every ticket", async () => {
    const report = await runEval({
      ...base,
      db: t.db,
      tasks: TICKET_TASKS,
      provider: { name: "fake", model: "fake", make: (task) => fakeFor(task, "null") },
      fakeScript: "null",
    });
    expect(report.attempts.filter((a) => a.status !== "fail").map((a) => a.taskId)).toEqual([]);
  });
});
