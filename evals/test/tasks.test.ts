/**
 * The CI eval run: every task's reference trajectory (fake provider, real loop, real catalog,
 * seeded Postgres store) passes all its checks, which proves each task is passable and the harness
 * works. Every wrong trajectory fails, and a null agent ("Done.") fails every task: the checks
 * have teeth. Never measures a model (SPEC "Evals").
 */
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TASKS } from "../tasks/index.js";
import { fakeFor, runEval } from "../src/runner.js";
import { CATEGORIES } from "../src/types.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

const base = { k: 1, concurrency: 6, maxTurns: 12, maxOutputTokens: 4096, keepEvents: true } as const;

describe("task set", () => {
  it("has unique ids, covers every category and every task has a reference script", () => {
    const ids = TASKS.map((x) => x.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const c of CATEGORIES)
      expect(
        TASKS.some((x) => x.category === c),
        c,
      ).toBe(true);
    for (const task of TASKS) {
      expect(task.script.length, task.id).toBeGreaterThan(0);
      expect(task.checks.length, task.id).toBeGreaterThan(0);
    }
  });

  it("no request contains its expected cents figure (no answer leakage)", () => {
    for (const task of TASKS) {
      expect(task.request, task.id).not.toMatch(/13068|130\.68|18000|180\.00|\$60\.00|\$25\.00/);
    }
  });
});

describe("reference trajectories (CI eval run)", () => {
  it("every task passes all its checks", async () => {
    const report = await runEval({
      ...base,
      db: t.db,
      tasks: TASKS,
      provider: { name: "fake", model: "fake", make: (task) => fakeFor(task, "reference") },
      fakeScript: "reference",
    });
    const failed = report.attempts.filter((a) => a.status !== "pass");
    expect(
      failed.map((a) => ({ task: a.taskId, status: a.status, error: a.errorMessage, failures: a.failures })),
    ).toEqual([]);
    expect(report.attempts).toHaveLength(TASKS.length);
    for (const a of report.attempts) {
      expect(a.runIds.length).toBeGreaterThan(0);
      expect(a.costMicros).toBeGreaterThan(0);
      expect(a.servedModels).toEqual(["fake"]);
      expect(a.events?.some((e) => e.type === "run_finished")).toBe(true);
    }
  });
});

describe("wrong trajectories", () => {
  const cases = TASKS.flatMap((task) => Object.keys(task.wrongScripts ?? {}).map((name) => ({ task, name })));

  it("there are wrong scripts in most categories", () => {
    const cats = new Set(cases.map((c) => c.task.category));
    expect(cats.size).toBeGreaterThanOrEqual(6);
    expect(cases.length).toBeGreaterThanOrEqual(15);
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

  it("a null agent that just says 'Done.' fails every task", async () => {
    const report = await runEval({
      ...base,
      db: t.db,
      tasks: TASKS,
      provider: { name: "fake", model: "fake", make: (task) => fakeFor(task, "null") },
      fakeScript: "null",
    });
    expect(report.attempts.filter((a) => a.status !== "fail").map((a) => a.taskId)).toEqual([]);
  });
});
