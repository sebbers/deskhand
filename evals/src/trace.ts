/**
 * Turns the stored run events (D8) of an attempt's runs into the view trace checks read: tool
 * calls, approval requests with the policy's answer, and each run's reply. Built from what
 * listRunEvents returns, so checks grade the trace as stored, not an in-memory copy.
 */
import type { StoredRunEvent } from "@deskhand/agent";
import type { ApprovalRecord, Decision, RunView, ToolCallRecord, TraceView } from "./types.js";

export interface RawRun {
  runId: string;
  request: string;
  events: StoredRunEvent[];
}

export function buildTrace(runs: RawRun[], policyByAction: Map<string, Decision>): TraceView {
  const views: RunView[] = [];
  const toolCalls: ToolCallRecord[] = [];
  const approvals: ApprovalRecord[] = [];

  runs.forEach((raw, run) => {
    const texts: { turn: number; text: string }[] = [];
    let lastTurn = 0;
    let finished: Extract<StoredRunEvent, { type: "run_finished" }> | undefined;
    const callsById = new Map<string, ToolCallRecord>();
    const approvalsById = new Map<string, ApprovalRecord>();

    for (const e of raw.events) {
      switch (e.type) {
        case "assistant_text":
          texts.push({ turn: e.turn, text: e.text });
          break;
        case "turn_finished":
          lastTurn = e.turn;
          break;
        case "tool_started": {
          const rec: ToolCallRecord = { run, callId: e.callId, name: e.name, kind: e.kind, input: e.input, ok: null };
          callsById.set(e.callId, rec);
          toolCalls.push(rec);
          break;
        }
        case "tool_finished": {
          const rec = callsById.get(e.callId);
          if (rec) {
            rec.ok = e.ok;
            if (e.result !== undefined) rec.result = e.result;
            if (e.error) rec.error = e.error;
          }
          break;
        }
        case "approval_requested": {
          const rec: ApprovalRecord = {
            run,
            actionId: e.actionId,
            tool: e.tool,
            input: e.input,
            summary: e.preview.summary,
            policy: policyByAction.get(e.actionId) ?? "decline",
            outcome: null,
            ok: null,
          };
          approvalsById.set(e.actionId, rec);
          approvals.push(rec);
          break;
        }
        case "approval_resolved": {
          const rec = approvalsById.get(e.actionId);
          if (rec) {
            rec.outcome = e.decision;
            rec.ok = e.ok;
          }
          break;
        }
        case "run_finished":
          finished = e;
          break;
      }
    }
    const reply = texts.map((t) => t.text).join("\n\n");
    const finalText = texts
      .filter((t) => t.turn === lastTurn)
      .map((t) => t.text)
      .join("\n\n");
    const view: RunView = {
      runId: raw.runId,
      request: raw.request,
      status: finished?.status ?? "failed",
      reply,
      finalText,
      events: raw.events,
    };
    const reason = finished ? finished.reason : "no run_finished event";
    if (reason) view.reason = reason;
    views.push(view);
  });

  return { runs: views, toolCalls, approvals };
}
