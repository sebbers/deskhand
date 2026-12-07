/**
 * The contracts every track builds against. Change them only with a note in the track's report.
 *
 * - Tools (D7): defined once with a zod v4 schema. Schema convention so the same schema is strict
 *   on Anthropic and OpenAI: every property is required; "optional" means `.nullable()`, never
 *   `.optional()`; objects are closed (z.object is converted with additionalProperties: false);
 *   money is an integer number of cents (D1).
 * - Providers: a neutral message format, so the loop, events and traces don't depend on a vendor.
 * - Events: what the loop emits, what SSE streams (D12) and what traces store (D8).
 */
import type { Database } from "@deskhand/store";
import type { z } from "zod";

// ---------------------------------------------------------------------------------------------
// Tools

export type ToolKind = "read" | "write" | "guarded";

export interface ToolContext {
  db: Database;
  /** Every query is scoped to this store (D13). */
  storeId: string;
  /** The store's clock. Services use this, never Date.now(), so evals are reproducible. */
  now: Date;
  /**
   * For write and guarded tools: the D3 idempotency key. The loop uses `${runId}:${callId}`;
   * an approved action uses its pending action id; MCP uses a hash of the request id.
   */
  idempotencyKey: string;
  /** Who asked: shown in notes and on approvals. */
  actor: "agent" | "staff" | "mcp";
  /** Set when an approved pending action executes, so refunds and credits link back to it (D4). */
  pendingActionId?: string | null;
  /**
   * D15: set when the approver changed the text of the tool's `editableField` on the approval card.
   * `input` is still the stored draft; the tool sends `approverEdit.text` and records both.
   */
  approverEdit?: { text: string } | null;
}

/** What a guarded tool shows on the approval card before anything happens. */
export interface ActionPreview {
  /** One line, plain English, with amounts and names: "Refund $24.00 to Ada Park (order 1042)". */
  summary: string;
  /** Structured facts for the card: customer, order, amounts, policy notes ("outside the 30-day window"). */
  details: Record<string, unknown>;
}

export interface ToolDef<I extends z.ZodObject = z.ZodObject> {
  name: string;
  /** Written for the model: what it does, when to use it, what it returns. */
  description: string;
  kind: ToolKind;
  input: I;
  /**
   * Guarded tools only: check the action can happen and describe it, without changing anything.
   * Throws StoreError when it can't (refund over the remaining amount, license already revoked).
   */
  preview?: (ctx: ToolContext, input: z.infer<I>) => Promise<ActionPreview>;
  /**
   * Guarded tools only (D15): the one string input field a person may rewrite on the approval card
   * before approving ("body" for reply_to_customer). Tools without it execute exactly the stored
   * input (D4). The edit comes from the approver, never from the model.
   */
  editableField?: string;
  /** Does the work. Results are JSON. Customer-written text is wrapped with `untrusted()` (D6). */
  run: (ctx: ToolContext, input: z.infer<I>) => Promise<unknown>;
}

/** Marks customer-written text in a tool result (D6). The system prompt explains the marker. */
export interface Untrusted {
  untrusted_customer_text: string;
}
export const untrusted = (text: string): Untrusted => ({ untrusted_customer_text: text });

// ---------------------------------------------------------------------------------------------
// Provider-neutral messages

export type Block =
  | { type: "text"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown }
  | { type: "tool_result"; id: string; content: string; isError: boolean };

export interface Message {
  role: "user" | "assistant";
  blocks: Block[];
  /**
   * The provider's own assistant content (Anthropic content blocks with thinking, OpenAI output
   * items), echoed back unchanged when the same provider sees this message again.
   */
  native?: { provider: string; model: string; content: unknown };
}

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema from z.toJSONSchema, closed objects, all properties required. */
  parameters: Record<string, unknown>;
}

export interface ModelRequest {
  system: string;
  tools: ToolSpec[];
  messages: Message[];
  maxOutputTokens: number;
  signal?: AbortSignal;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "refusal" | "other";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
}

export interface ModelResponse {
  message: Message;
  stopReason: StopReason;
  usage: Usage;
  /** The model that answered (may differ from the one asked after a fallback). */
  model: string;
}

export interface Provider {
  /** "anthropic" | "openai" | "fake" */
  readonly name: string;
  readonly model: string;
  /** One model turn, streamed: onText gets text deltas as they arrive. */
  complete(req: ModelRequest, onText: (delta: string) => void): Promise<ModelResponse>;
  /** Cost of one turn in millionths of a dollar, from configured prices (integer, D8). */
  costMicros(usage: Usage, model: string): number;
}

// ---------------------------------------------------------------------------------------------
// Run events (D8, D12). Every event except text_delta is stored in run_events with a seq.

export type RunEvent =
  | { type: "run_started"; runId: string; provider: string; model: string; request: string }
  | { type: "text_delta"; text: string }
  | { type: "assistant_text"; turn: number; text: string }
  | {
      type: "turn_finished";
      turn: number;
      model: string;
      stopReason: StopReason;
      usage: Usage;
      costMicros: number;
      latencyMs: number;
    }
  | { type: "tool_started"; callId: string; name: string; kind: ToolKind; input: unknown }
  | {
      type: "tool_finished";
      callId: string;
      name: string;
      ok: boolean;
      result?: unknown;
      error?: { code: string; message: string };
      /** Time the tool itself took. For a guarded tool this leaves out the wait for a person. */
      durationMs: number;
      /** Guarded tools: how long the call waited for a person to approve or decline. */
      waitMs?: number;
    }
  | {
      type: "approval_requested";
      actionId: string;
      callId: string;
      tool: string;
      input: unknown;
      preview: ActionPreview;
    }
  | {
      type: "approval_resolved";
      actionId: string;
      decision: "approved" | "declined" | "expired";
      ok: boolean;
      /**
       * Set when no person decided: the run ended while the approval was waiting (stopped by
       * staff, cut off by a server restart, or failed). The stored status is still "declined";
       * "expired" is kept for an approval window that ran out.
       */
      reason?: ApprovalClosedReason;
      result?: unknown;
      error?: { code: string; message: string };
    }
  | {
      type: "run_finished";
      status: "finished" | "failed" | "stopped";
      /** Why it stopped when it wasn't a normal finish: "max_turns", "spend_cap", "refusal"... */
      reason?: string;
      turns: number;
      usage: Usage;
      costMicros: number;
      /** Total time the run waited for approvals; absent when it never waited. */
      approvalWaitMs?: number;
    };

/** A stored event as the API returns it. */
export type StoredRunEvent = RunEvent & { seq: number; at: string };

/** Why an approval was closed without a person deciding it (approval_resolved.reason). */
export type ApprovalClosedReason = "run_stopped" | "run_interrupted" | "run_failed";
