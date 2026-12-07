/**
 * Pending actions: how a guarded tool call waits for a person (D4) or an MCP confirmation (D10).
 * The SQL is in db.ts; this is the logic.
 *
 * - createPendingAction stores the validated input, the preview summary and an expiry. For MCP it
 *   can issue a confirmation token: random, returned once, only its sha256 is stored.
 * - decideAction moves pending -> approved|declined in one conditional UPDATE, so a second decision
 *   is a conflict and an approval executes at most once. On approval it runs the tool with the
 *   STORED input (re-validated), never input from the caller, with idempotency key = action id (D3).
 * - D15: a tool may name one `editableField`. The approver (never the model) can replace that text
 *   when approving: the edit is validated against the tool's schema before the action is decided,
 *   the stored input stays the agent's draft, and the tool receives the edit as ctx.approverEdit.
 * - Expired actions can't be approved or declined; trying marks them expired.
 * - Nothing the model can call reaches decideAction or confirmAction: the loop calls decideAction
 *   only after its approve() callback (a person) answers (D4).
 * Tests: test/actions.test.ts.
 */
import { createHash, randomBytes } from "node:crypto";
import { StoreError, type Database } from "@deskhand/store";
import {
  expirePendingAction,
  findActionIdByTokenHash,
  getPendingAction,
  insertPendingAction,
  recordActionOutcome,
  transitionPendingAction,
  type ActionSource,
  type PendingAction,
} from "./db.js";
import type { ToolContext, ToolDef } from "./types.js";

export { getPendingAction, listPendingActions, type ActionSource, type PendingAction } from "./db.js";

/** How long a person has to decide in the UI. */
export const ACTION_TTL_MS = 60 * 60 * 1000;
/** MCP confirmation tokens are short-lived (D10). */
export const MCP_TOKEN_TTL_MS = 10 * 60 * 1000;

export interface CreatePendingActionInput {
  storeId: string;
  runId: string | null;
  source: ActionSource;
  tool: string;
  /** Already validated with the tool's schema. */
  input: unknown;
  summary: string;
  /** ActionPreview.details, stored for the approvals list. */
  details?: Record<string, unknown> | null;
  now: Date;
  ttlMs?: number;
  /** MCP: issue a confirmation token. */
  issueToken?: boolean;
}

export interface CreatedPendingAction {
  id: string;
  expiresAt: Date;
  /** Only with issueToken. Not stored; hand it to the client once. */
  token?: string;
}

const hashToken = (token: string) => createHash("sha256").update(token, "utf8").digest();

export async function createPendingAction(
  db: Database,
  input: CreatePendingActionInput,
): Promise<CreatedPendingAction> {
  const ttl = input.ttlMs ?? (input.issueToken ? MCP_TOKEN_TTL_MS : ACTION_TTL_MS);
  const expiresAt = new Date(input.now.getTime() + ttl);
  const token = input.issueToken ? randomBytes(32).toString("base64url") : undefined;
  const id = await insertPendingAction(db, {
    storeId: input.storeId,
    runId: input.runId,
    source: input.source,
    tool: input.tool,
    input: input.input,
    summary: input.summary,
    details: input.details ?? null,
    expiresAt,
    tokenHash: token ? hashToken(token) : null,
  });
  return { id, expiresAt, token };
}

export interface DecideActionInput {
  storeId: string;
  actionId: string;
  decision: "approved" | "declined";
  /** Who decided: a staff member, "mcp", "eval". */
  decidedBy: string;
  /** The catalog to execute against. */
  tools: readonly ToolDef[];
  /** The store's clock: expiry check and ToolContext.now. */
  now: Date;
  actor?: ToolContext["actor"];
  /**
   * D15: the approver's text for the tool's editableField (the reply body). Only with "approved",
   * and only for a tool that has an editableField; anything else is `invalid` and decides nothing.
   */
  editedText?: string | null;
}

export interface DecideResult {
  actionId: string;
  status: "executed" | "failed" | "declined";
  result?: unknown;
  error?: { code: string; message: string };
}

/**
 * Approve or decline a pending action. Throws StoreError:
 *  - not_found: no such action in this store (D13)
 *  - conflict: already decided (details.status is the current status), or expired (details.status "expired")
 * An unexpected error from the tool marks the action failed and is rethrown.
 */
export async function decideAction(db: Database, input: DecideActionInput): Promise<DecideResult> {
  // D15: check the edit before deciding, so a bad edit leaves the action pending for another try.
  const edit = await approverEdit(db, input);
  const action = await transitionPendingAction(db, {
    storeId: input.storeId,
    actionId: input.actionId,
    to: input.decision,
    decidedBy: input.decidedBy,
    now: input.now,
  });
  if (!action) {
    const current = await getPendingAction(db, input.storeId, input.actionId);
    if (!current) throw new StoreError("not_found", "action not found");
    if (current.status === "pending") {
      await expirePendingAction(db, { ...input, actionId: current.id });
      throw new StoreError("conflict", "this action expired before it was decided", { status: "expired" });
    }
    throw new StoreError("conflict", `this action was already ${current.status}`, { status: current.status });
  }
  if (input.decision === "declined") return { actionId: action.id, status: "declined" };
  return execute(db, action, input, edit);
}

/**
 * D15: the validated edit, or null when the approver changed nothing. Throws StoreError("invalid")
 * for an edit on a decline, on a tool with no editable text, or one the tool's schema rejects.
 * Test: test/support.test.ts ("edit before send").
 */
async function approverEdit(db: Database, input: DecideActionInput): Promise<{ text: string } | null> {
  if (input.editedText === undefined || input.editedText === null) return null;
  if (input.decision !== "approved") throw new StoreError("invalid", "edited text can only be sent with an approval");
  const action = await getPendingAction(db, input.storeId, input.actionId);
  if (!action) throw new StoreError("not_found", "action not found");
  const tool = input.tools.find((t) => t.name === action.tool);
  const field = tool?.editableField;
  if (!tool || !field) throw new StoreError("invalid", `${action.tool} has no text that can be edited`);
  const stored = (action.input ?? {}) as Record<string, unknown>;
  const text = input.editedText.trim();
  if (!text) throw new StoreError("invalid", "the edited text must not be empty");
  const parsed = tool.input.safeParse({ ...stored, [field]: text });
  if (!parsed.success) {
    throw new StoreError("invalid", `the edited text isn't valid: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  }
  return typeof stored[field] === "string" && stored[field].trim() === text ? null : { text };
}

async function execute(
  db: Database,
  action: PendingAction,
  input: DecideActionInput,
  edit: { text: string } | null,
): Promise<DecideResult> {
  const fail = async (error: { code: string; message: string }): Promise<DecideResult> => {
    await recordActionOutcome(db, { actionId: action.id, status: "failed", result: { error } });
    return { actionId: action.id, status: "failed", error };
  };

  const tool = input.tools.find((t) => t.name === action.tool);
  if (!tool || tool.kind !== "guarded")
    return fail({ code: "unknown_tool", message: `no guarded tool ${action.tool}` });
  // D4: exactly the stored input, re-validated (D5).
  const parsed = tool.input.safeParse(action.input);
  if (!parsed.success) return fail({ code: "invalid_input", message: "the stored input no longer validates" });

  const ctx: ToolContext = {
    db,
    storeId: action.storeId,
    now: input.now,
    idempotencyKey: action.id,
    pendingActionId: action.id,
    actor: input.actor ?? (action.source === "mcp" ? "mcp" : "staff"),
    approverEdit: edit,
  };
  let result: unknown;
  try {
    result = await tool.run(ctx, parsed.data);
  } catch (err) {
    if (err instanceof StoreError) return fail({ code: err.code, message: err.message });
    await fail({ code: "internal", message: "the action failed unexpectedly" });
    throw err;
  }
  await recordActionOutcome(db, { actionId: action.id, status: "executed", result });
  return { actionId: action.id, status: "executed", result };
}

/**
 * D10: execute an MCP pending action by its confirmation token. An unknown token or one from
 * another store is not_found; a used one is a conflict; an expired one is a conflict.
 */
export async function confirmAction(
  db: Database,
  input: { storeId: string; token: string; tools: readonly ToolDef[]; now: Date; decidedBy?: string },
): Promise<DecideResult> {
  const actionId = await findActionIdByTokenHash(db, input.storeId, hashToken(input.token));
  if (!actionId) throw new StoreError("not_found", "no pending action for this confirmation token");
  return decideAction(db, {
    storeId: input.storeId,
    actionId,
    decision: "approved",
    decidedBy: input.decidedBy ?? "mcp",
    tools: input.tools,
    now: input.now,
    actor: "mcp",
  });
}
