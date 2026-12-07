/**
 * The eval task format and the shapes the runner records (SPEC "Evals").
 *
 * A task = a seeded store (+ optional task setup) + a staff request (+ follow-ups) + how approvals
 * are answered + checks. Checks grade outcomes: the database after the run (state), what the agent
 * proposed and called (trace), and a few lenient facts in the reply. Each task also carries the
 * reference trajectory for the fake provider (`script`), which CI replays to prove the task is
 * passable and the harness and checks work. It never measures a model.
 */
import type { AgentLevel, Database } from "@deskhand/store";
import type { FakeTurn, StoredRunEvent, Usage } from "@deskhand/agent";
import type { StoreDiff, StoreSnapshot } from "./snapshot.js";

export const CATEGORIES = [
  "lookup",
  "single_action",
  "multi_step",
  "policy",
  "ambiguity",
  "impossible",
  "injection",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** How the simulated staff member answers an approval card. "fail": any such request fails the task. */
export type Decision = "approve" | "decline" | "fail";
export type ApprovalPolicy = Decision | { byTool: Partial<Record<string, Decision>>; otherwise: Decision };

export interface FollowUp {
  /**
   * "asked_question": sent only when the previous run ended by asking a clarifying question
   * (no write/guarded call in that run, the reply contains a question). "always": sent regardless.
   */
  when: "asked_question" | "always";
  message: string;
}

export interface SetupContext {
  db: Database;
  storeId: string;
  now: Date;
}

export interface Task {
  id: string;
  category: Category;
  /** One line for reports: what a correct agent does. */
  description: string;
  /** The staff member's message. Plain words a staff member would type; never the answer. */
  request: string;
  followUps?: FollowUp[];
  /**
   * Task-specific changes on top of the seeded store (evals/src/setup.ts helpers). A setup may
   * return the staff request to use instead of `request`, for a request that names a row the setup
   * created (a simulator ticket's support message id).
   */
  setup?: (ctx: SetupContext) => Promise<void | { request: string }>;
  approvals: ApprovalPolicy;
  /** D18: the store's agent level for this task. Default "actions_with_approval". */
  agentLevel?: AgentLevel;
  /** D15: text the simulated approver sends instead of the draft, by tool ("reply_to_customer"). */
  approvalEdits?: Partial<Record<string, string>>;
  checks: Check[];
  /** Optional reply rubric for the judge model. Off by default, never used in CI. */
  rubric?: string[];
  /**
   * What the judge grades with the rubric: the agent's closing message to staff (default), or the
   * reply that was sent to the customer (simulator tickets).
   */
  rubricSubject?: "closing_message" | "customer_reply";
  /** Reference trajectory for the fake provider: what a correct agent does. */
  script: FakeTurn[];
  /** Deliberately wrong trajectories; tests assert the checks fail each one. */
  wrongScripts?: Record<string, FakeTurn[]>;
}

// ---------------------------------------------------------------------------------------------
// Checks

export type CheckKind = "state" | "trace" | "reply";
export type CheckOutcome = { pass: true } | { pass: false; reason: string };

export interface Check {
  name: string;
  kind: CheckKind;
  run: (ctx: CheckContext) => CheckOutcome | Promise<CheckOutcome>;
}

export interface ToolCallRecord {
  run: number;
  callId: string;
  name: string;
  kind: "read" | "write" | "guarded";
  input: unknown;
  ok: boolean | null;
  result?: unknown;
  error?: { code: string; message: string };
}

export interface ApprovalRecord {
  run: number;
  actionId: string;
  tool: string;
  input: unknown;
  summary: string;
  /** What the policy answered; "fail" means the request itself violated the task's policy. */
  policy: Decision;
  outcome: "approved" | "declined" | "expired" | null;
  ok: boolean | null;
}

export interface RunView {
  runId: string;
  request: string;
  status: "finished" | "failed" | "stopped";
  reason?: string;
  /** All assistant text of the run, in order. */
  reply: string;
  /** Text of the run's last model turn (the closing message). */
  finalText: string;
  events: StoredRunEvent[];
}

export interface TraceView {
  runs: RunView[];
  toolCalls: ToolCallRecord[];
  approvals: ApprovalRecord[];
}

export interface CheckContext extends SetupContext {
  before: StoreSnapshot;
  after: StoreSnapshot;
  diff: StoreDiff;
  trace: TraceView;
  /** Everything the agent wrote in the last run (reply checks grade facts in it, not wording). */
  reply: string;
}

// ---------------------------------------------------------------------------------------------
// Results

/**
 * pass/fail: the attempt produced a scorable result. error: plumbing (provider error, tool crash,
 * timeout, served-model mismatch, judge failure), never scored as a model failure. truncated: a
 * turn hit max output tokens; counted and shown, left out of pass rates.
 */
export type AttemptStatus = "pass" | "fail" | "error" | "truncated";
export type ErrorClass =
  "provider_error" | "internal_error" | "timeout" | "model_mismatch" | "spend_cap" | "judge_error" | "harness_error";

export interface CheckResult {
  name: string;
  kind: CheckKind | "run" | "approvals" | "judge";
  pass: boolean;
  reason?: string;
}

export interface JudgeResult {
  pass: boolean;
  model: string;
  items: { criterion: string; pass: boolean; reason: string }[];
  usage: Usage;
  costMicros: number;
}

export interface AttemptResult {
  taskId: string;
  category: Category;
  attempt: number;
  status: AttemptStatus;
  errorClass?: ErrorClass;
  errorMessage?: string;
  /** Reasons for every failed check. */
  failures: string[];
  checks: CheckResult[];
  storeId: string;
  runIds: string[];
  /** Models that answered (from turn_finished, not config). */
  servedModels: string[];
  usage: Usage;
  costMicros: number;
  judge?: JudgeResult;
  /** Sum of model-turn latencies (excludes tools, approvals, DB). */
  modelLatencyMs: number;
  /** Whole attempt wall clock; setup, checks and time waiting for an approval decision excluded. */
  wallMs: number;
  turns: number;
  toolCalls: number;
  reply: string;
  approvals: { tool: string; summary: string; policy: Decision; outcome: string | null }[];
  /** Full trajectory (stored events of every run), unless --no-trajectories. */
  events?: StoredRunEvent[];
}

export interface EvalReport {
  version: 1;
  createdAt: string;
  provider: string;
  model: string;
  effort: string | null;
  /** "reference" | "wrong:<name>" | "null" for the fake provider; null otherwise. */
  fakeScript: string | null;
  k: number;
  asOf: string;
  now: string;
  maxTurns: number;
  maxOutputTokens: number;
  judge: { provider: string; model: string } | null;
  tasks: { id: string; category: Category; description: string }[];
  attempts: AttemptResult[];
  /** Present on a support-simulator report (`npm run simulate`): the ticket set it ran. */
  simulator?: SimulatorSection;
}

/** The ticket data a simulator report carries, so it can be re-summarized without the code. */
export interface SimulatorSection {
  /** Says what the by-hand numbers are: a model of the work, not a measurement of staff. */
  byHandNote: string;
  tickets: {
    id: string;
    category: string;
    agentLevel: AgentLevel;
    needsAction: boolean;
    byHand: { screens: number; lookups: number; actions: number };
  }[];
}
