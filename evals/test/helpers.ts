import type { AttemptResult, AttemptStatus, Category } from "../src/types.js";

/** A minimal attempt row for report and stats tests. */
export function attempt(taskId: string, category: Category, status: AttemptStatus, extra: Partial<AttemptResult> = {}) {
  return {
    taskId,
    category,
    attempt: 0,
    status,
    failures: status === "fail" ? ["x"] : [],
    checks: [],
    storeId: "s",
    runIds: ["r"],
    servedModels: ["m"],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costMicros: 1000,
    modelLatencyMs: 100,
    wallMs: 200,
    turns: 2,
    toolCalls: 1,
    reply: "",
    approvals: [],
    ...extra,
  } satisfies AttemptResult;
}
