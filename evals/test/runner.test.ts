import { describe, expect, it } from "vitest";
import { TASKS } from "../tasks/index.js";
import { estimateMaxCostMicros, scriptFor, selectTasks } from "../src/runner.js";

describe("runner helpers", () => {
  it("selects tasks by id, glob and category", () => {
    expect(selectTasks(TASKS, { tasks: "leon-credit" }).map((t) => t.id)).toEqual(["leon-credit"]);
    expect(selectTasks(TASKS, { tasks: "nadia-*" }).every((t) => t.id.startsWith("nadia-"))).toBe(true);
    expect(selectTasks(TASKS, { category: "ambiguity" }).every((t) => t.category === "ambiguity")).toBe(true);
    expect(selectTasks(TASKS, {})).toHaveLength(TASKS.length);
  });

  it("estimates the worst case: k × runs × maxTurns × (input + max output) at list price", () => {
    const tasks = selectTasks(TASKS, { tasks: "leon-credit,jordan-ambiguous-refund" }); // 1 + 2 runs
    const est = estimateMaxCostMicros({
      tasks,
      k: 3,
      maxTurns: 12,
      maxOutputTokens: 4096,
      inputTokensPerTurn: 10_000,
      price: { input: 1_000_000, output: 5_000_000, cacheRead: 0, cacheWrite: 0 },
    });
    expect(est.turns).toBe(3 * 3 * 12);
    // per turn: 10k × $1/M + 4096 × $5/M = $0.03048
    expect(est.micros).toBe(108 * 30_480);
  });

  it("picks scripts", () => {
    const t = TASKS.find((x) => x.id === "leon-credit")!;
    expect(scriptFor(t, "reference")).toBe(t.script);
    expect(scriptFor(t, "wrong:dollars-as-cents")).toBe(t.wrongScripts!["dollars-as-cents"]);
    expect(scriptFor(t, "wrong:nope")).toBeNull();
    expect(scriptFor(t, "null")).not.toBeNull();
  });
});
