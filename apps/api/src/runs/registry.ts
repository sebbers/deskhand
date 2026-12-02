/**
 * In-process registry of runs that are executing in this server (one API instance; D12).
 *
 * Each live run holds:
 *  - its AbortController (POST /api/runs/:id/stop),
 *  - the SSE listeners (every event, with its stored seq; text_delta has seq null),
 *  - the approvals it is waiting on: the loop's approve() callback parks a promise here, and the
 *    HTTP approve/decline route resolves it after it has decided the action.
 *
 * Exactly-once execution (D4): the route calls decideAction first. Its conditional UPDATE
 * (pending -> approved) lets only one caller win; only the winner runs the tool. The route then
 * resolves the waiting approve() with the same answer; the loop calls decideAction too, gets a
 * conflict, and reads the stored outcome instead (loop.ts currentOutcome). If the route's decision
 * lands before the loop has parked its promise, it is kept in `early` and handed over on arrival.
 * Tests: apps/api/test/runs.test.ts.
 */
import type { ApprovalAnswer, RunEvent } from "@deskhand/agent";

export type RunListener = (event: RunEvent, seq: number | null) => void;

export class LiveRun {
  readonly controller = new AbortController();
  /** True once run_finished has been stored and broadcast. */
  finished = false;
  /** Settles when the run's work (including saving its messages) is over. */
  done: Promise<void> = Promise.resolve();
  private listeners = new Set<RunListener>();
  private waiting = new Map<string, { resolve: (a: ApprovalAnswer) => void; timer: NodeJS.Timeout }>();
  private early = new Map<string, ApprovalAnswer>();

  constructor(
    readonly runId: string,
    readonly storeId: string,
    readonly conversationId: string | null,
  ) {}

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  subscribe(listener: RunListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  broadcast(event: RunEvent, seq: number | null): void {
    if (event.type === "run_finished") this.finished = true;
    for (const l of [...this.listeners]) {
      try {
        l(event, seq);
      } catch {
        // One broken stream never affects the run or the other streams.
      }
    }
  }

  /**
   * The loop's approve(): resolves when a person decides through the API, or with "declined" just
   * after the action expires (the loop's decideAction then records it as expired).
   */
  waitForDecision(actionId: string, expiresAt: Date, now: Date): Promise<ApprovalAnswer> {
    const early = this.early.get(actionId);
    if (early) {
      this.early.delete(actionId);
      return Promise.resolve(early);
    }
    return new Promise((resolve) => {
      const ms = Math.max(expiresAt.getTime() - now.getTime(), 0) + 1000;
      const timer = setTimeout(() => this.resolveDecision(actionId, "declined"), ms);
      timer.unref();
      this.waiting.set(actionId, { resolve, timer });
    });
  }

  /** Hands a decision that has already been recorded to the waiting loop. */
  resolveDecision(actionId: string, answer: ApprovalAnswer): void {
    const w = this.waiting.get(actionId);
    if (!w) {
      this.early.set(actionId, answer);
      return;
    }
    clearTimeout(w.timer);
    this.waiting.delete(actionId);
    w.resolve(answer);
  }

  stop(): void {
    this.controller.abort();
  }

  dispose(): void {
    for (const w of this.waiting.values()) clearTimeout(w.timer);
    this.waiting.clear();
    this.early.clear();
    this.listeners.clear();
  }
}

export class RunRegistry {
  private runs = new Map<string, LiveRun>();

  add(run: LiveRun): void {
    this.runs.set(run.runId, run);
  }

  /** The live run, only when it belongs to this store (D13). */
  get(storeId: string, runId: string): LiveRun | undefined {
    const r = this.runs.get(runId);
    return r && r.storeId === storeId ? r : undefined;
  }

  /** Any live run by id (used by the approval routes after the action's store was checked). */
  byId(runId: string): LiveRun | undefined {
    return this.runs.get(runId);
  }

  forConversation(conversationId: string): LiveRun | undefined {
    for (const r of this.runs.values()) if (r.conversationId === conversationId) return r;
    return undefined;
  }

  remove(runId: string): void {
    const r = this.runs.get(runId);
    this.runs.delete(runId);
    r?.dispose();
  }

  get size(): number {
    return this.runs.size;
  }

  /** Session reset: stop the store's runs before the store is deleted. */
  async stopStore(storeId: string): Promise<void> {
    const runs = [...this.runs.values()].filter((r) => r.storeId === storeId);
    for (const r of runs) r.stop();
    await Promise.allSettled(runs.map((r) => r.done));
  }

  /** Server shutdown: stop every run and wait for them to record their end. */
  async stopAll(): Promise<void> {
    const all = [...this.runs.values()];
    for (const r of all) r.stop();
    await Promise.allSettled(all.map((r) => r.done));
  }
}
