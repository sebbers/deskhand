/**
 * The support inbox (Phase 3 step 1): the list with status (D16) and one message with its replies.
 * "Draft a reply" starts an agent run for that message; the reply comes back as an approval card
 * with an editable text box, here and in the agent panel (D14, D15). Subjects, bodies and names are
 * the customer's own words and are rendered as plain text (D6).
 * Tests: test/Support.test.tsx.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useOutletContext, useParams, useSearchParams } from "react-router";
import { ApprovalCard } from "../agent/ApprovalCard";
import { Badge, StatusBadge } from "../components/Badge";
import { CustomerText } from "../components/CustomerText";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api, errorMessage } from "../lib/api";
import { formatDateTime } from "../lib/format";
import type { SupportStatus } from "../lib/types";
import type { ShellContext } from "./Shell";

const FILTERS: { value: SupportStatus | "all"; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "answered", label: "Answered" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All messages" },
];

const isStatus = (v: string | null): v is SupportStatus => v === "open" || v === "answered" || v === "closed";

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
  const [params, setParams] = useSearchParams();
  const raw = params.get("status");
  const filter: SupportStatus | "all" = raw === "all" ? "all" : isStatus(raw) ? raw : "open";
  const inbox = useQuery({
    queryKey: ["support", "list", filter],
    queryFn: () => api.supportMessages(filter === "all" ? null : filter),
    refetchInterval: 30_000,
  });
  const counts = inbox.data?.counts;

  return (
    <section className="page">
      <PageHeader title="Support">
        <label className="select">
          <span className="sr-only">Filter by status</span>
          <select
            value={filter}
            onChange={(e) => setParams(e.target.value === "open" ? {} : { status: e.target.value })}
          >
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
                {counts && f.value !== "all" ? ` (${counts[f.value]})` : ""}
              </option>
            ))}
          </select>
        </label>
      </PageHeader>
      <p className="page-lead">
        Messages customers sent in. Open one and ask the assistant for a draft; nothing goes to a customer until you
        approve it, and you can edit the text first.
      </p>
      {inbox.isPending ? (
        <Loading />
      ) : inbox.isError ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : inbox.data.items.length === 0 ? (
        <Empty>{filter === "all" ? "No support messages." : `No ${filter} messages.`}</Empty>
      ) : (
        <table className="table">
          <caption className="sr-only">Support messages, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Subject</th>
              <th scope="col">From</th>
              <th scope="col">Received</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {inbox.data.items.map((m) => (
              <tr key={m.id}>
                <th scope="row" className="wrap">
                  <Link to={`/support/${encodeURIComponent(m.id)}`}>{m.subject}</Link>
                </th>
                <td>
                  <Link to={`/customers/${encodeURIComponent(m.customer.id)}`}>{m.customer.name}</Link>
                  <span className="muted block">{m.customer.email}</span>
                </td>
                <td className="wrap-date">{formatDateTime(m.receivedAt)}</td>
                <td>
                  <StatusBadge status={m.status} />
                  {m.status === "answered" && m.answeredAt ? (
                    <span className="muted block">{formatDateTime(m.answeredAt)}</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {inbox.data?.truncated ? <p className="filter-note">Showing the newest 100 messages.</p> : null}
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

  return (
    <section className="page">
      <PageHeader title={m.subject} kicker={<Link to="/support">Support</Link>}>
        {m.status === "open" ? (
          <>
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
          </>
        ) : null}
      </PageHeader>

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

      <dl className="facts">
        <div>
          <dt>From</dt>
          <dd>
            <Link to={`/customers/${encodeURIComponent(m.customer.id)}`}>{m.customer.name}</Link>
            <span className="muted block">{m.customer.email}</span>
          </dd>
        </div>
        <div>
          <dt>Received</dt>
          <dd>{formatDateTime(m.receivedAt)}</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>
            <StatusBadge status={m.status} />
            {m.status === "answered" ? (
              <span className="muted block">
                by {m.answeredBy ?? "staff"}, {formatDateTime(m.answeredAt)}
              </span>
            ) : m.status === "closed" ? (
              <span className="muted block">
                without a reply, by {m.closedBy ?? "staff"}, {formatDateTime(m.closedAt)}
              </span>
            ) : null}
          </dd>
        </div>
      </dl>

      <Section title="Message">
        <CustomerText text={m.body} label="Message from the customer" />
      </Section>

      {waiting ? (
        <Section title="Draft waiting for your approval" count={m.pendingReplies.length}>
          <ul className="approval-list">
            {m.pendingReplies.map((a) => (
              <li key={a.id}>
                <ApprovalCard
                  actionId={a.id}
                  tool={a.tool}
                  summary={a.summary}
                  details={a.details ?? {}}
                  decision="pending"
                  source={a.source}
                  expiresAt={a.expiresAt}
                  onSettled={refresh}
                />
              </li>
            ))}
          </ul>
        </Section>
      ) : m.status === "open" && asked ? (
        <p className="notice notice-info" role="status">
          Asked the assistant for a draft. Follow it in the panel on the right; the draft will appear there and here.
        </p>
      ) : null}

      {m.replies.length > 0 ? (
        <Section title={m.replies.length === 1 ? "Reply sent" : "Replies sent"}>
          <ul className="notes">
            {m.replies.map((r) => (
              <li key={r.id}>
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
        </Section>
      ) : null}
    </section>
  );
}
