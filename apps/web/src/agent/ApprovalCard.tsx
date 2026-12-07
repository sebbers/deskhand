/**
 * The approval card (D4): what will happen, to whom, how much, and why. Approve / Decline call
 * POST /api/actions/:id/approve|decline; nothing the model can call approves an action. Used in
 * the agent panel (from approval_requested) and on the Approvals page (any source, incl. MCP).
 *
 * A reply to a customer (D14) shows the full text in a box the approver can edit before sending
 * (D15). An edited text goes to the API as `editedText`; the server keeps the draft and stores
 * both. The edited text lives in replyEdits.ts, keyed by action, so two cards for the same action
 * (agent panel and support message page) show and send the same text.
 *
 * Once decided, the card says so at the top (Sent, Approved, Declined, Expired, Failed) and its
 * buttons are gone: a resolved card must not read as one still waiting. "Reset to the draft" sits
 * at the top of the text box, away from Send, and can be undone.
 * Tests: test/ApprovalCard.test.tsx.
 */
import type { ApprovalClosedReason } from "../lib/types";
import { replyCaret } from "../tour/replyCaret";
import { CLOSED_BY_RUN } from "./closedByRun";
import { showOnPage } from "./pageCards";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { Badge } from "../components/Badge";
import { ApiError, api, errorMessage } from "../lib/api";
import { formatCents, formatDateTime, humanize, labelFor, prettyJson } from "../lib/format";
import type { DecideResponse } from "../lib/types";
import { useReplyEdit } from "./replyEdits";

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
  /** The run ended before anyone decided: the card says that, not "Declined". */
  reason?: ApprovalClosedReason | null;
  error?: { code: string; message: string } | string | null;
  source?: string;
  expiresAt?: string | null;
  /** Move keyboard focus to the card when it appears (new approval in the panel). */
  autoFocus?: boolean;
  /** This card is on the page itself (a draft on its message): the panel points here (pageCards). */
  onPage?: boolean;
  /**
   * What the action returned once it ran (approval_resolved or the actions list). For a sent reply
   * it holds the text that went out and whether the approver edited it, which is all a reloaded
   * page knows: edits made before sending are kept in memory only.
   */
  result?: unknown;
  /** Called after the API accepted the decision. */
  onDecided?: (decision: "approved" | "declined", res: DecideResponse) => void;
  /** Called after any attempt (success or not), e.g. to refetch the approvals list. */
  onSettled?: () => void;
}

/** Detail keys shown elsewhere on the card or not useful to a person. */
const HIDDEN = new Set([
  "policyNotes",
  "amount",
  "paymentId",
  "refundPaymentId",
  "customerId",
  "subscriptionId",
  // reply_to_customer: the text has its own box, the id its own link.
  "replyBody",
  "messageId",
]);

export const REPLY_TOOL = "reply_to_customer";
export const REPLY_MAX_CHARS = 5000;

/** The drafted reply on a reply_to_customer card, or null for every other action. */
function replyDraftOf(tool: string, details: Record<string, unknown>): string | null {
  return tool === REPLY_TOOL && typeof details.replyBody === "string" ? details.replyBody : null;
}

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
  "messageSubject",
  "messageReceivedAt",
  "replySubject",
  "orderNumber",
  "amountCents",
  "amount",
  "paymentAmountCents",
  "alreadyRefundedCents",
  "remainingAfterCents",
  "fullRefundOfPayment",
  "orderTotalCents",
  "orderPaidCents",
  "orderPaidAfterCents",
  "daysSinceOrder",
  "withinRefundWindow",
  "duplicateCharge",
  "reason",
];

/** Labels that say which amount is meant: this payment, or the order as a whole. */
const LABELS: Record<string, string> = {
  paymentAmountCents: "This payment",
  alreadyRefundedCents: "Already refunded on this payment",
  remainingAfterCents: "Left on this payment after",
  orderTotalCents: "Order total",
  orderPaidCents: "Paid on the order now",
  orderPaidAfterCents: "Paid on the order after",
  duplicateCharge: "Refunds a duplicate charge",
  fullRefundOfPayment: "Full refund of this payment",
};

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
  if (Array.isArray(details.policyNotes)) {
    for (const n of details.policyNotes) if (typeof n === "string" && n) notes.push(n);
  }
  // The store's own note says it in full; this is for a preview that carries only the flag.
  if (details.duplicateCharge === true && !notes.some((n) => /charged twice|duplicate/i.test(n))) {
    notes.unshift("This refund returns a duplicate charge.");
  }
  return notes;
}

/** The sent text and edited flag in a reply_to_customer result; undefined fields when it has none. */
function sentReplyOf(result: unknown): { sentBody?: string; edited?: boolean } | null {
  if (!result || typeof result !== "object") return null;
  const r = result as { sentBody?: unknown; edited?: unknown };
  return {
    sentBody: typeof r.sentBody === "string" ? r.sentBody : undefined,
    edited: typeof r.edited === "boolean" ? r.edited : undefined,
  };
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
  const replyId = useId();
  const draft = replyDraftOf(tool, details);
  // One text per action, shared with any other card showing it; null means "as drafted".
  const reply = useReplyEdit(actionId);
  const replyEdit = reply.text;
  const setReplyEdit = reply.set;
  const messageId = typeof details.messageId === "string" ? details.messageId : null;

  const serverDecision = props.decision;
  const decided = serverDecision !== "pending" || local !== null || failure?.locked === true;
  // Once sent, the result is the record: the text that went out and whether it was edited.
  const sent = sentReplyOf(draft === null ? undefined : (props.result ?? local?.res.result));
  const replyText = (decided ? sent?.sentBody : undefined) ?? replyEdit ?? draft ?? "";
  const setReplyText = (text: string) => setReplyEdit(text === draft ? null : text);
  const edited = draft !== null && ((decided ? sent?.edited : undefined) ?? replyText.trim() !== draft.trim());
  const replyInvalid = draft !== null && (replyText.trim().length === 0 || replyText.length > REPLY_MAX_CHARS);
  const disabled = decided || busy !== null;

  useEffect(() => {
    if (autoFocus && serverDecision === "pending")
      headingRef.current?.focus({ preventScroll: !!headingRef.current.closest(".agent-scroll") });
    // Focus once, when the card first appears.
  }, []);

  const pendingOnPage = !!props.onPage && serverDecision === "pending" && local === null;
  useEffect(() => {
    if (!pendingOnPage) return;
    return showOnPage(actionId, () => {
      headingRef.current?.scrollIntoView?.({ block: "center" });
      headingRef.current?.focus({ preventScroll: true });
    });
  }, [pendingOnPage, actionId]);

  async function decide(decision: "approved" | "declined") {
    if (disabled) return;
    setBusy(decision);
    setFailure(null);
    try {
      // D15: send the approver's text only when they changed it; otherwise the stored draft is sent.
      const res =
        decision === "approved"
          ? await api.approve(actionId, edited ? replyText.trim() : undefined)
          : await api.decline(actionId);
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
    const sentEdited = sent?.edited;
    if (ok === true && draft !== null) {
      outcome = {
        tone: "ok",
        text: sentEdited === true ? "Sent with your edits." : sentEdited === false ? "Sent as drafted." : "Sent.",
      };
    } else if (ok === true) outcome = { tone: "ok", text: "Approved and carried out." };
    else if (ok === false) outcome = { tone: "danger", text: `Approved, but it failed: ${err ?? "unknown error"}` };
    else outcome = { tone: "info", text: "Approved. Carrying it out…" };
  } else if (d === "declined" && props.reason) outcome = { tone: "neutral", text: CLOSED_BY_RUN[props.reason].text };
  else if (d === "declined") outcome = { tone: "neutral", text: "Declined. Nothing was done." };
  else if (d === "expired") outcome = { tone: "neutral", text: "Expired before anyone decided. Nothing was done." };

  // The state shown at the top of the card.
  let state: { label: string; tone: "pending" | "ok" | "danger" | "neutral" | "info" } = {
    label: "Needs your approval",
    tone: "pending",
  };
  if (outcome) {
    const label =
      d === "declined"
        ? props.reason
          ? CLOSED_BY_RUN[props.reason].label
          : "Declined"
        : d === "expired"
          ? "Expired"
          : outcome.tone === "ok"
            ? draft !== null
              ? "Sent"
              : "Approved and done"
            : outcome.tone === "danger"
              ? "Approved, but failed"
              : "Approved";
    state = { label, tone: outcome.tone };
  } else if (failure?.locked) {
    state = { label: "Already decided", tone: "neutral" };
  }

  return (
    <section
      className={`approval-card${decided ? ` approval-card-decided approval-card-${state.tone}` : ""}`}
      data-state={state.label}
      aria-labelledby={headingId}
      data-testid="approval-card"
    >
      <header className="approval-head">
        <span className={`approval-kicker approval-kicker-${state.tone}`} data-testid="approval-state">
          {state.label}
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
              <dt>{LABELS[k] ?? labelFor(k)}</dt>
              <dd>{formatValue(k, v)}</dd>
            </div>
          ))}
        </dl>
      ) : null}

      {draft !== null ? (
        <div className="approval-reply">
          <div className="approval-reply-head">
            <label htmlFor={replyId} className="approval-reply-label">
              {decided ? "Reply text" : "Reply text (you can edit it before sending)"}
            </label>
            {/* Up here, away from Send: a click that misses Send must not land on this. The slot
                keeps its space while empty, so the first keystroke moves nothing below it. */}
            {!decided ? (
              !edited && reply.canUndo ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-small approval-reset"
                  disabled={busy !== null}
                  onClick={reply.undo}
                >
                  Undo reset
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-ghost btn-small approval-reset"
                  disabled={busy !== null || !edited}
                  style={edited ? undefined : { visibility: "hidden" }}
                  onClick={reply.reset}
                >
                  Reset to the draft
                </button>
              )
            ) : null}
          </div>
          <textarea
            id={replyId}
            className="approval-reply-text"
            value={replyText}
            rows={Math.min(Math.max(replyText.split("\n").length + 1, 6), 16)}
            readOnly={decided}
            disabled={busy !== null}
            maxLength={REPLY_MAX_CHARS}
            spellCheck
            onChange={(e) => setReplyText(e.target.value)}
          />
          <p className="approval-reply-meta">
            {decided ? (
              edited ? (
                <Badge tone="info">Edited</Badge>
              ) : (
                <span>As drafted by the assistant.</span>
              )
            ) : (
              // Both notes share one cell and only one shows: the row is as tall as the taller,
              // so switching between them when typing starts moves nothing.
              <span className="approval-reply-note">
                <span style={edited ? { visibility: "hidden" } : undefined} aria-hidden={edited}>
                  Written by the assistant. You can change any of it.
                </span>
                <span style={edited ? undefined : { visibility: "hidden" }} aria-hidden={!edited}>
                  <Badge tone="info">Edited</Badge> Your text is what will be sent.
                </span>
              </span>
            )}
            {replyText.trim().length === 0 && !decided ? <span role="alert">The reply can't be empty.</span> : null}
            {messageId ? <Link to={`/support/${encodeURIComponent(messageId)}`}>View the message</Link> : null}
          </p>
        </div>
      ) : null}

      {props.expiresAt && !decided ? (
        <p className="approval-expiry">Expires {formatDateTime(props.expiresAt)}</p>
      ) : null}

      <div aria-live="polite" className="approval-outcome-region">
        {failure ? (
          <p className="approval-outcome approval-outcome-danger" role="alert">
            {failure.message}
          </p>
        ) : null}
        {outcome ? <p className={`approval-outcome approval-outcome-${outcome.tone}`}>{outcome.text}</p> : null}
      </div>
      {!decided ? (
        <div className="approval-actions">
          <button
            type="button"
            className="btn btn-primary"
            disabled={disabled || replyInvalid}
            aria-busy={busy === "approved"}
            onClick={() => void decide("approved")}
          >
            {draft !== null
              ? busy === "approved"
                ? "Sending…"
                : edited
                  ? "Send edited reply"
                  : "Send reply"
              : busy === "approved"
                ? "Approving…"
                : "Approve"}
          </button>
          {draft !== null ? (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={disabled}
              onClick={() => {
                // Puts the cursor in the text, at the end of the body and before the signature.
                const box = document.getElementById(replyId) as HTMLTextAreaElement | null;
                if (!box) return;
                box.focus({ preventScroll: true });
                const at = replyCaret(box.value);
                box.setSelectionRange?.(at, at);
                box.scrollIntoView?.({ block: "nearest" });
              }}
            >
              Edit
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            disabled={disabled}
            aria-busy={busy === "declined"}
            onClick={() => void decide("declined")}
          >
            {busy === "declined" ? "Declining…" : "Decline"}
          </button>
          <span className="approval-actions-note">
            {draft !== null ? "Nothing is sent until you approve." : "Nothing changes until you approve."}
          </span>
        </div>
      ) : null}
    </section>
  );
}
