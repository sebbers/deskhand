/**
 * An approval that no person decided: its run ended while it was waiting. The stored status is
 * "declined" (and "expired" means the approval window ran out), so the wording comes from the
 * recorded reason: approval_resolved.reason in a run's events, or the action's decidedBy
 * ("system: ...") in the approvals list.
 */
import type { ApprovalClosedReason } from "../lib/types";

export const CLOSED_BY_RUN: Record<ApprovalClosedReason, { label: string; text: string }> = {
  run_stopped: {
    label: "Run stopped",
    text: "The run was stopped before anyone decided. Nothing was done.",
  },
  run_interrupted: {
    label: "Run interrupted",
    text: "The server restarted while this was waiting, which ended the run. Nothing was done.",
  },
  run_failed: {
    label: "Run failed",
    text: "The run failed while this was waiting. Nothing was done.",
  },
};

const BY_SYSTEM: Record<string, ApprovalClosedReason> = {
  "system: run stopped": "run_stopped",
  "system: interrupted": "run_interrupted",
  "system: internal_error": "run_failed",
};

/** The reason behind an action's decidedBy, or null when a person (or the clock) decided it. */
export function closedReasonOf(decidedBy: string | null | undefined): ApprovalClosedReason | null {
  return (decidedBy && BY_SYSTEM[decidedBy]) || null;
}

/** How a finished run closes an approval nobody answered. */
export function closedReasonForRun(status: string): ApprovalClosedReason | null {
  return status === "stopped" ? "run_stopped" : status === "failed" ? "run_interrupted" : null;
}
