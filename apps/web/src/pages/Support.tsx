/**
 * Support (Phase 3 step 1): one message as a conversation, with its status (D16), what the
 * lookups found and its replies. The list itself is pages/SupportInbox.tsx.
 * "Draft a reply" starts an agent run for that message; the reply comes back as an approval card
 * with an editable text box, here and in the agent panel (D14, D15). Subjects, bodies and names are
 * the customer's own words and are rendered as plain text (D6).
 * Tests: test/Support.test.tsx.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useParams } from "react-router";
import { useAgentActivity } from "../agent/activity";
import { ApprovalCard } from "../agent/ApprovalCard";
import { Badge, StatusBadge } from "../components/Badge";
import { CustomerText } from "../components/CustomerText";
import { PageHeader, useDocumentTitle } from "../components/Page";
import { ErrorState, Loading } from "../components/States";
import { api, errorMessage } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { lookupFacts } from "../lib/lookupFacts";
import type { ShellContext } from "./Shell";
import { SupportInbox } from "./SupportInbox";

/**
 * What "Draft a reply" sends to the agent. Only the message id goes in: the subject and body are
 * customer-written, and the staff member's message is the one channel the agent trusts (D6).
 */
export const draftRequest = (messageId: string) => `Draft a reply to support message ${messageId}.`;

/** What staff see for that request in the chat. Same wording as the API's requestLabel (Runs, trace). */
export const draftRequestLabel = (customerName: string, subject: string) =>
  `Draft a reply to ${customerName}: \u201c${subject}\u201d`;

/** What became of a draft that was never sent. Never worded as if anything reached the customer. */
const UNSENT = {
  declined: "A draft was declined",
  stopped: "The run was stopped before anyone decided on its draft",
  expired: "A draft expired with no decision",
} as const;

export function SupportPage() {
  useDocumentTitle("Support");
  const shell = useOutletContext<ShellContext | undefined>();
  return (
    <section className="page">
      <PageHeader title="Support" />
      <p className="page-lead">
        Messages customers sent in. Open one and ask the assistant for a draft; nothing goes to a customer until you
        approve it, and you can edit the text first.
      </p>
      {shell?.inboxColumn ? (
        <p className="state state-empty empty-pane">Pick a message from the inbox on the left to read it.</p>
      ) : (
        <SupportInbox inline />
      )}
    </section>
  );
}

/**
 * One message. React Router keeps the same element when only `:id` changes, so the page is keyed
 * by the id: the close confirmation, the "asked" note and the close request belong to one message
 * and must not show on the next.
 */
export function SupportMessagePage() {
  const { id = "" } = useParams();
  return <SupportMessage key={id} id={id} />;
}

function SupportMessage({ id }: { id: string }) {
  const qc = useQueryClient();
  const shell = useOutletContext<ShellContext | undefined>();
  const [confirmClose, setConfirmClose] = useState(false);
  const [asked, setAsked] = useState(false);
  const message = useQuery({ queryKey: ["support", "message", id], queryFn: () => api.supportMessage(id) });
  // What the assistant is doing with this message's draft request, said here on the page: on a
  // narrow screen the assistant column is far below, and pressing "Draft a reply" would otherwise
  // look as if nothing happened.
  const activity = useAgentActivity();
  const mine = activity.request === draftRequest(id);
  const working = mine && activity.running;
  // Pressed, and the assistant has not picked the request up yet (or said why it won't).
  const handingOver = asked && !mine && !activity.refused;
  const hasDraft = (message.data?.pendingReplies.length ?? 0) > 0;
  // The press is answered once the request ran: what came of it is on the page from then on.
  const sawWork = useRef(false);
  useEffect(() => {
    if (!asked) sawWork.current = false;
    else if (working || hasDraft) sawWork.current = true;
    else if (sawWork.current) setAsked(false);
  }, [asked, working, hasDraft]);
  // The status is shown where the draft will be. Brought into view once, by the least scroll that
  // shows it, and only after the visitor pressed the button: never while they are just reading.
  const statusRef = useRef<HTMLParagraphElement>(null);
  const statusShown = (working || handingOver) && !hasDraft;
  useEffect(() => {
    if (statusShown && asked) statusRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [statusShown, asked]);
  useDocumentTitle(message.data ? `Support: ${message.data.subject}` : "Support message");
  // What the lookups behind the waiting draft found, read from that run's stored tool results.
  const draftRunId = message.data?.pendingReplies.find((a) => a.runId)?.runId ?? null;
  const draftRun = useQuery({
    queryKey: ["runs", "trace", draftRunId],
    queryFn: () => api.run(draftRunId!),
    enabled: draftRunId !== null,
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["support"] });
    void qc.invalidateQueries({ queryKey: ["actions"] });
  };
  const close = useMutation({
    mutationFn: () => api.closeSupportMessage(id),
    onSuccess: () => setConfirmClose(false),
    onSettled: refresh,
  });

  if (message.isPending)
    return (
      <section className="page">
        <Loading />
      </section>
    );
  if (message.isError)
    return (
      <section className="page">
        <ErrorState error={message.error} onRetry={() => void message.refetch()} />
        <p>
          <Link to="/support">Back to Support</Link>
        </p>
      </section>
    );

  const m = message.data;
  const waiting = m.pendingReplies.length > 0;
  const facts = lookupFacts(draftRun.data?.events ?? []);
  const unsent = m.unsentDrafts ?? [];

  const firstName = m.customer.name.trim().split(/\s+/)[0] || "The customer";

  return (
    <section className="page convo-page">
      <header className="page-head">
        <div>
          {/* The way back to the list, where the list is not already beside the message. */}
          {shell?.inboxColumn ? null : (
            <p className="page-kicker">
              <Link to="/support">
                <span aria-hidden="true">←</span> Inbox
              </Link>
            </p>
          )}
          <h1>{m.subject}</h1>
          <p className="page-sub">
            <Link to={`/customers/${encodeURIComponent(m.customer.id)}`}>{m.customer.name}</Link> · {m.customer.email} ·{" "}
            {formatDateTime(m.receivedAt)}
          </p>
          <p className="page-sub">
            <StatusBadge status={m.status} />{" "}
            {m.status === "answered" ? (
              <span>
                by {m.answeredBy ?? "staff"}, {formatDateTime(m.answeredAt)}
              </span>
            ) : m.status === "closed" ? (
              <span>
                without a reply, by {m.closedBy ?? "staff"}, {formatDateTime(m.closedAt)}
              </span>
            ) : null}
          </p>
        </div>
        {m.status === "open" ? (
          <div className="page-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={waiting || working || handingOver || !shell}
              title={
                waiting
                  ? "A draft is already waiting for your approval"
                  : working || handingOver
                    ? "The assistant is working on a draft"
                    : undefined
              }
              onClick={() => {
                shell?.askAgent(draftRequest(m.id), draftRequestLabel(m.customer.name, m.subject));
                setAsked(true);
              }}
            >
              Draft a reply
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setConfirmClose(true)}>
              Close without reply
            </button>
          </div>
        ) : null}
      </header>

      {confirmClose ? (
        <div className="confirm-bar" role="group" aria-label="Close this message">
          <p>Close this message without sending a reply? The customer gets nothing.</p>
          <div className="row">
            <button
              type="button"
              className="btn btn-danger btn-small"
              disabled={close.isPending}
              onClick={() => close.mutate()}
            >
              {close.isPending ? "Closing…" : "Close message"}
            </button>
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmClose(false)}>
              Cancel
            </button>
          </div>
          {close.isError ? (
            <p className="form-error" role="alert">
              {errorMessage(close.error)}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="convo">
        <section className="convo-theirs" aria-label="Message">
          <CustomerText text={m.body} label={`${firstName} wrote (message from the customer)`} />
        </section>

        {facts.length > 0 ? (
          <ul className="fact-pills" aria-label="What the assistant's lookups found">
            {facts.map((f) => (
              <li key={f.key} className={`pill${f.tone === "neutral" ? "" : ` pill-${f.tone}`}`}>
                {f.text}
              </li>
            ))}
          </ul>
        ) : null}

        {waiting ? (
          <section className="convo-ours" aria-labelledby="draft-waiting">
            <h2 className="convo-label" id="draft-waiting">
              Draft waiting for your approval
              <span className="section-count">{m.pendingReplies.length}</span>
            </h2>
            <ul className="approval-list">
              {m.pendingReplies.map((a) => (
                <li key={a.id}>
                  <ApprovalCard
                    actionId={a.id}
                    tool={a.tool}
                    summary={a.summary}
                    details={a.details ?? {}}
                    decision="pending"
                    onPage
                    source={a.source}
                    expiresAt={a.expiresAt}
                    onSettled={refresh}
                  />
                </li>
              ))}
            </ul>
          </section>
        ) : m.status === "open" && statusShown ? (
          <p className="notice notice-info draft-status" role="status" ref={statusRef}>
            <span className="spinner" aria-hidden="true" />
            <span>
              <strong>The assistant is reading the message and looking things up…</strong>{" "}
              {activity.step && working ? (
                <span className="draft-status-step">
                  {/* "Looking up order 1214…" while it runs, "Looked up order 1214." once done. */}
                  Latest step: {activity.step}
                  {activity.step.endsWith("…") ? "" : "."}{" "}
                </span>
              ) : null}
              <span className="draft-status-step">The draft will appear here for you to edit and send.</span>
            </span>
          </p>
        ) : m.status === "open" && asked && activity.refused ? (
          <p className="notice notice-error" role="alert">
            No draft was started. {activity.refused}
          </p>
        ) : m.status === "open" && mine && activity.ended && unsent.length === 0 ? (
          // The run ended and left no draft at all (stopped or failed while it was looking things up).
          <p className="notice notice-info" role="status">
            {activity.ended === "finished"
              ? "The assistant finished without writing a draft; its answer is in the assistant panel."
              : "The assistant stopped before it wrote a draft."}{" "}
            Nothing was sent. You can ask again with Draft a reply.
          </p>
        ) : null}

        {unsent.length > 0 ? (
          <section className="convo-unsent" aria-label="Drafts that were not sent">
            <ul>
              {unsent.map((d) => (
                <li key={d.id}>
                  <details className="inline-details unsent-draft">
                    <summary>
                      {UNSENT[d.outcome]}, {formatDateTime(d.at)}. Nothing was sent.
                      <span className="unsent-open"> Read the draft</span>
                    </summary>
                    {d.draftedBody ? (
                      <p className="reply-text reply-text-draft">{d.draftedBody}</p>
                    ) : (
                      <p className="muted small">The drafted text was not kept.</p>
                    )}
                    <p className="muted small">
                      This text was never sent to {firstName}.
                      {d.runId ? (
                        <>
                          {" "}
                          <Link to={`/runs/${encodeURIComponent(d.runId)}`}>How the assistant wrote it</Link>
                        </>
                      ) : null}
                    </p>
                  </details>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {m.replies.length > 0 ? (
          <section className="convo-ours" aria-labelledby="replies-sent">
            <h2 className="convo-label" id="replies-sent">
              {m.replies.length === 1 ? "Reply sent" : "Replies sent"}
            </h2>
            <ul className="approval-list">
              {m.replies.map((r) => (
                <li key={r.id} className="sent-reply">
                  <p className="message-meta">
                    <span>
                      <strong>{r.subject}</strong>
                      <span className="muted block">
                        to {r.to} · sent by {r.sentBy}
                        {r.pendingActionId ? " (drafted by the assistant)" : ""}
                      </span>
                    </span>
                    <span className="muted">{formatDateTime(r.sentAt)}</span>
                  </p>
                  <p className="reply-text">{r.sentBody}</p>
                  {r.edited ? (
                    <details className="inline-details">
                      <summary>
                        <Badge tone="info">Edited before sending</Badge> Show the assistant's draft
                      </summary>
                      <p className="reply-text reply-text-draft">{r.draftedBody}</p>
                    </details>
                  ) : r.pendingActionId ? (
                    <p className="muted small">Sent as drafted.</p>
                  ) : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </section>
  );
}
