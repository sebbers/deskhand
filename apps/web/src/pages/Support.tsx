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
  // "Asked the assistant for a draft" is true until that draft has come and gone (declined,
  // stopped or expired): after that the note would point at a draft that no longer exists.
  const hasDraft = (message.data?.pendingReplies.length ?? 0) > 0;
  const sawDraft = useRef(false);
  useEffect(() => {
    if (!asked) sawDraft.current = false;
    else if (hasDraft) sawDraft.current = true;
    else if (sawDraft.current) setAsked(false);
  }, [asked, hasDraft]);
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
              disabled={waiting || !shell}
              title={waiting ? "A draft is already waiting for your approval" : undefined}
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
        ) : m.status === "open" && asked ? (
          <p className="notice notice-info" role="status">
            Asked the assistant for a draft. Follow it in the panel on the right; the draft will appear there and here.
          </p>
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
