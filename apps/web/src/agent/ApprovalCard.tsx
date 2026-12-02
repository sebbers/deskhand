/**
 * The approval card (D4): what will happen, to whom, how much, and why. Approve / Decline call
 * POST /api/actions/:id/approve|decline; nothing the model can call approves an action. Used in
 * the agent panel (from approval_requested) and on the Approvals page (any source, incl. MCP).
 */
import { useEffect, useId, useRef, useState } from "react";
import { Badge } from "../components/Badge";
import { ApiError, api, errorMessage } from "../lib/api";
import { formatCents, formatDateTime, humanize, labelFor, prettyJson } from "../lib/format";
import type { DecideResponse } from "../lib/types";

export type CardDecision = "pending" | "approved" | "declined" | "expired" | "executed" | "failed";

export interface ApprovalCardProps {
  actionId: string;
  tool: string;
  summary: string;
  details: Record<string, unknown>;
  /** Current state as the server reported it (event or actions list). */
  decision: CardDecision;
  /** For an approved action: did it execute? null while unknown. */
  ok?: boolean | null;
  error?: { code: string; message: string } | string | null;
  source?: string;
  expiresAt?: string | null;
  /** Move keyboard focus to the card when it appears (new approval in the panel). */
  autoFocus?: boolean;
  /** Called after the API accepted the decision. */
  onDecided?: (decision: "approved" | "declined", res: DecideResponse) => void;
  /** Called after any attempt (success or not), e.g. to refetch the approvals list. */
  onSettled?: () => void;
}

/** Detail keys shown elsewhere on the card or not useful to a person. */
const HIDDEN = new Set(["policyNotes", "amount", "paymentId", "refundPaymentId", "customerId", "subscriptionId"]);

function formatValue(key: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (/Cents$/.test(key) && typeof value === "number" && Number.isSafeInteger(value)) return formatCents(value);
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return /At$/.test(key) ? formatDateTime(value) : value;
  if (Array.isArray(value) && value.every((v) => typeof v === "string" || typeof v === "number"))
    return value.join(", ");
  return prettyJson(value);
}

/** Policy notes plus the facts a person must not miss, emphasized on the card. */
const DETAIL_ORDER = [
  "customer",
  "customerName",
  "customerEmail",
  "orderNumber",
  "amountCents",
  "amount",
  "paymentAmountCents",
  "alreadyRefundedCents",
  "remainingAfterCents",
  "fullRefundOfPayment",
  "daysSinceOrder",
  "withinRefundWindow",
  "duplicateCharge",
  "reason",
];

function detailRank(key: string): number {
  const i = DETAIL_ORDER.indexOf(key);
  return i === -1 ? DETAIL_ORDER.length : i;
}

export function policyNotesOf(details: Record<string, unknown>): string[] {
  const notes: string[] = [];
  if (details.withinRefundWindow === false) {
    const days = typeof details.daysSinceOrder === "number" ? ` (${details.daysSinceOrder} days ago)` : "";
    notes.push(`This order is outside the 30-day refund window${days}.`);
  }
  if (details.duplicateCharge === true) notes.push("This payment is a duplicate charge.");
  if (Array.isArray(details.policyNotes)) {
    for (const n of details.policyNotes) if (typeof n === "string" && n) notes.push(n);
  }
  return notes;
}

function errorText(e: ApprovalCardProps["error"]): string | null {
  if (!e) return null;
  return typeof e === "string" ? e : e.message;
}

export function ApprovalCard(props: ApprovalCardProps) {
  const { actionId, tool, summary, details, autoFocus, onDecided, onSettled } = props;
  const headingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const [busy, setBusy] = useState<"approved" | "declined" | null>(null);
  const [local, setLocal] = useState<{ decision: "approved" | "declined"; res: DecideResponse } | null>(null);
  const [failure, setFailure] = useState<{ message: string; locked: boolean } | null>(null);

  const serverDecision = props.decision;
  const decided = serverDecision !== "pending" || local !== null || failure?.locked === true;
  const disabled = decided || busy !== null;

  useEffect(() => {
    if (autoFocus && serverDecision === "pending") headingRef.current?.focus();
    // Focus once, when the card first appears.
  }, []);

  async function decide(decision: "approved" | "declined") {
    if (disabled) return;
    setBusy(decision);
    setFailure(null);
    try {
      const res = decision === "approved" ? await api.approve(actionId) : await api.decline(actionId);
      setLocal({ decision, res });
      onDecided?.(decision, res);
    } catch (err) {
      const locked = err instanceof ApiError && err.status === 409;
      setFailure({
        message: locked ? "This action was already decided or has expired." : errorMessage(err),
        locked,
      });
    } finally {
      setBusy(null);
      onSettled?.();
    }
  }

  const notes = policyNotesOf(details);
  // Postgres jsonb stores keys in its own order, so a reloaded card would shuffle its rows.
  // Show the most important facts first, in a fixed order, then the rest alphabetically.
  const rows = Object.entries(details)
    .filter(([k, v]) => !HIDDEN.has(k) && v !== null && v !== undefined)
    .sort(([a], [b]) => detailRank(a) - detailRank(b) || a.localeCompare(b));

  // Outcome: prefer what the server said (approval_resolved / actions list), else our own call's answer.
  let outcome: { tone: "ok" | "danger" | "neutral" | "info"; text: string } | null = null;
  const err =
    errorText(props.error) ?? (typeof local?.res.error === "string" ? local.res.error : local?.res.error?.message);
  const d = serverDecision !== "pending" ? serverDecision : (local?.decision ?? null);
  if (d === "approved" || d === "executed" || d === "failed") {
    const ok =
      d === "executed" ? true : d === "failed" ? false : (props.ok ?? (local ? local.res.status === "executed" : null));
    if (ok === true) outcome = { tone: "ok", text: "Approved and carried out." };
    else if (ok === false) outcome = { tone: "danger", text: `Approved, but it failed: ${err ?? "unknown error"}` };
    else outcome = { tone: "info", text: "Approved. Carrying it out…" };
  } else if (d === "declined") outcome = { tone: "neutral", text: "Declined. Nothing was done." };
  else if (d === "expired") outcome = { tone: "neutral", text: "Expired before anyone decided. Nothing was done." };

  return (
    <section
      className={`approval-card${decided ? " approval-card-decided" : ""}`}
      aria-labelledby={headingId}
      data-testid="approval-card"
    >
      <header className="approval-head">
        <span className="approval-kicker">
          Needs your approval
          {props.source ? <Badge tone="neutral">{props.source === "mcp" ? "MCP" : props.source}</Badge> : null}
          <Badge tone="accent">{humanize(tool)}</Badge>
        </span>
        <h3 id={headingId} ref={headingRef} tabIndex={-1} className="approval-summary">
          {summary}
        </h3>
      </header>

      {notes.length > 0 ? (
        <ul className="approval-policy" aria-label="Policy notes">
          {notes.map((n) => (
            <li key={n}>
              <strong>{n}</strong>
            </li>
          ))}
        </ul>
      ) : null}

      {rows.length > 0 ? (
        <dl className="approval-details">
          {rows.map(([k, v]) => (
            <div key={k} className="approval-detail">
              <dt>{labelFor(k)}</dt>
              <dd>{formatValue(k, v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {props.expiresAt && !decided ? (
        <p className="approval-expiry">Expires {formatDateTime(props.expiresAt)}</p>
      ) : null}

      <div className="approval-actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled}
          aria-busy={busy === "approved"}
          onClick={() => void decide("approved")}
        >
          {busy === "approved" ? "Approving…" : "Approve"}
        </button>
        <button
          type="button"
          className="btn btn-secondary"
          disabled={disabled}
          aria-busy={busy === "declined"}
          onClick={() => void decide("declined")}
        >
          {busy === "declined" ? "Declining…" : "Decline"}
        </button>
      </div>

      <div aria-live="polite" className="approval-outcome-region">
        {failure ? (
          <p className="approval-outcome approval-outcome-danger" role="alert">
            {failure.message}
          </p>
        ) : null}
        {outcome ? <p className={`approval-outcome approval-outcome-${outcome.tone}`}>{outcome.text}</p> : null}
      </div>
    </section>
  );
}
