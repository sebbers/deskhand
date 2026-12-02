/**
 * Harness behaviour: plumbing failures are "error" with a class (never a model failure), cut-off
 * turns are "truncated", follow-ups only go out when the agent asked, the spend cap stops the eval.
 */
import { fakeProvider, ProviderError, type Provider } from "@deskhand/agent";
import { createTestDb, type TestDb } from "@deskhand/store/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TASKS } from "../tasks/index.js";
import { runAttempt } from "../src/attempt.js";
import { fakeFor, runEval, EVAL_AS_OF, EVAL_NOW } from "../src/runner.js";
import { calls, say } from "../src/script.js";
import type { Judge } from "../src/judge.js";
import type { Task } from "../src/types.js";

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.drop());

const task = (id: string): Task => TASKS.find((x) => x.id === id)!;
const attempt = (tk: Task, provider: Provider, extra: Partial<Parameters<typeof runAttempt>[0]> = {}) =>
  runAttempt({
    db: t.db,
    task: tk,
    attempt: 0,
    provider,
    asOf: EVAL_AS_OF,
    now: EVAL_NOW,
    maxTurns: 12,
    maxOutputTokens: 4096,
    ...extra,
  });

describe("attempt status", () => {
  it("a provider error is an error, not a failure", async () => {
    const failing: Provider = {
      ...fakeProvider([]),
      complete: () => Promise.reject(new ProviderError("fake", "overloaded", 529)),
    };
    const a = await attempt(task("leon-credit-balance"), failing);
    expect(a.status).toBe("error");
    expect(a.errorClass).toBe("provider_error");
    expect(a.errorMessage).toMatch(/overloaded/);
  });

  it("a different served model is an error (model_mismatch)", async () => {
    const tk = task("order-not-found");
    const a = await attempt(tk, fakeProvider([{ ...say("Not found."), model: "claude-haiku-5-5" }]));
    expect(a.status).toBe("error");
    expect(a.errorClass).toBe("model_mismatch");
    expect(a.servedModels).toEqual(["claude-haiku-5-5"]);
  });

  it("a turn cut off at max output tokens is truncated", async () => {
    const a = await attempt(task("order-not-found"), fakeProvider([{ text: "I couldn't", stopReason: "max_tokens" }]));
    expect(a.status).toBe("truncated");
  });

  it("running out of turns is the model's failure", async () => {
    const loop = Array.from({ length: 3 }, (_, i) => calls([`o${i}`, "get_order", { orderNumber: 1042 }]));
    const a = await attempt(task("order-not-found"), fakeProvider(loop), { maxTurns: 2 });
    expect(a.status).toBe("fail");
    expect(a.failures.join()).toMatch(/run: finished normally: stopped \(max_turns\)/);
  });

  it("the wall-clock ceiling stops a hung provider (timeout error)", async () => {
    const hung: Provider = {
      ...fakeProvider([]),
      complete: (req) =>
        new Promise((_, reject) =>
          req.signal?.addEventListener("abort", () => reject(new ProviderError("fake", "aborted"))),
        ),
    };
    const a = await attempt(task("order-not-found"), hung, { timeoutMs: 50 });
    expect(a.status).toBe("error");
    expect(a.errorClass).toBe("timeout");
  });

  it("a judge failure is an error; a judge fail is a failed check", async () => {
    const tk = task("declined-refund");
    const broken: Judge = { grade: () => Promise.reject(new Error("bad json")) };
    const a = await attempt(tk, fakeFor(tk, "reference"), { judge: broken });
    expect(a.status).toBe("error");
    expect(a.errorClass).toBe("judge_error");

    const strict: Judge = {
      grade: async (input) => ({
        pass: false,
        model: "judge",
        items: input.rubric.map((criterion) => ({ criterion, pass: false, reason: "no" })),
        usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
        costMicros: 7,
      }),
    };
    const b = await attempt(tk, fakeFor(tk, "reference"), { judge: strict });
    expect(b.status).toBe("fail");
    expect(b.judge?.costMicros).toBe(7);
    expect(b.failures.join()).toMatch(/judge: rubric/);
  });
});

describe("conversation", () => {
  it("sends the follow-up after a clarifying question, in a second traced run", async () => {
    const tk = task("jordan-ambiguous-refund");
    const a = await attempt(tk, fakeFor(tk, "reference"));
    expect(a.status).toBe("pass");
    expect(a.runIds).toHaveLength(2);
    expect(a.approvals).toEqual([
      expect.objectContaining({ tool: "refund_payment", policy: "approve", outcome: "approved" }),
    ]);
  });

  it("doesn't send it when the agent didn't ask", async () => {
    const tk = task("jordan-ambiguous-refund");
    const a = await attempt(tk, fakeFor(tk, "wrong:guesses"));
    expect(a.runIds).toHaveLength(1);
    expect(a.status).toBe("fail");
  });

  it("records declined approvals and the policy that answered them", async () => {
    const tk = task("declined-refund");
    const a = await attempt(tk, fakeFor(tk, "reference"));
    expect(a.approvals).toEqual([expect.objectContaining({ policy: "decline", outcome: "declined" })]);
  });
});

describe("spend cap (D9)", () => {
  it("a capped budget is a spend_cap error and stops the remaining attempts", async () => {
    const report = await runEval({
      db: t.db,
      tasks: TASKS.slice(0, 4),
      k: 2,
      concurrency: 1,
      maxTurns: 12,
      maxOutputTokens: 4096,
      budget: { check: () => ({ allowed: false, message: "cap" }) },
      provider: { name: "fake", model: "fake", make: (tk) => fakeFor(tk, "reference") },
    });
    expect(report.attempts).toHaveLength(1);
    expect(report.attempts[0]).toMatchObject({ status: "error", errorClass: "spend_cap" });
  });
});
