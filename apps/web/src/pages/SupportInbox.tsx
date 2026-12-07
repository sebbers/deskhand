/**
 * The inbox list: who wrote, the subject, when, and whether a draft is waiting. It stays visible
 * as a column while a message is open (Shell); on narrower screens it is the body of /support.
 * Subjects and names are the customer's own words and are rendered as plain text (D6).
 * Tests: test/Support.test.tsx.
 */
import { useQuery } from "@tanstack/react-query";
import { NavLink, useNavigate, useSearchParams } from "react-router";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import type { SupportMessageItem, SupportStatus } from "../lib/types";

const FILTERS: { value: SupportStatus | "all"; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "answered", label: "Answered" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All messages" },
];

const isStatus = (v: string | null): v is SupportStatus => v === "open" || v === "answered" || v === "closed";

/** What the list says under a message's subject. */
export function inboxState(m: SupportMessageItem): { text: string; waiting: boolean } {
  if (m.status === "answered") return { text: `Answered ${formatDate(m.answeredAt)}`, waiting: false };
  if (m.status === "closed") return { text: "Closed without a reply", waiting: false };
  return m.draftWaiting ? { text: "Draft waiting for you", waiting: true } : { text: "No draft yet", waiting: false };
}

export function SupportInbox({ inline = false }: { inline?: boolean }) {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const raw = params.get("status");
  const filter: SupportStatus | "all" = raw === "all" ? "all" : isStatus(raw) ? raw : "open";
  const search = filter === "open" ? "" : `?status=${filter}`;
  const inbox = useQuery({
    queryKey: ["support", "list", filter],
    queryFn: () => api.supportMessages(filter === "all" ? null : filter),
    refetchInterval: 30_000,
  });
  const counts = inbox.data?.counts;

  return (
    <section className={`inbox${inline ? " inbox-inline" : ""}`} aria-labelledby="inbox-title">
      <div className="inbox-head">
        <h2 id="inbox-title">Inbox</h2>
        <label>
          <span className="sr-only">Filter by status</span>
          <select
            value={filter}
            // Changing the filter shows that list: an open message stays reachable from it.
            onChange={(e) =>
              void navigate({
                pathname: "/support",
                search: e.target.value === "open" ? "" : `?status=${e.target.value}`,
              })
            }
          >
            {FILTERS.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
                {counts && f.value !== "all" ? ` (${counts[f.value]})` : ""}
              </option>
            ))}
          </select>
        </label>
      </div>
      {inbox.isPending ? (
        <Loading />
      ) : inbox.isError ? (
        <ErrorState error={inbox.error} onRetry={() => void inbox.refetch()} />
      ) : inbox.data.items.length === 0 ? (
        <Empty>{filter === "all" ? "No support messages." : `No ${filter} messages.`}</Empty>
      ) : (
        <ul className="inbox-list" aria-label="Support messages, newest first">
          {inbox.data.items.map((m) => {
            const state = inboxState(m);
            return (
              <li key={m.id}>
                <NavLink
                  to={{ pathname: `/support/${encodeURIComponent(m.id)}`, search }}
                  className={({ isActive }) => `inbox-item${isActive ? " is-active" : ""}`}
                >
                  <span className="inbox-who">
                    <span>{m.customer.name}</span>
                    <span className="inbox-date">{formatDate(m.receivedAt)}</span>
                  </span>
                  <span className="inbox-subject">{m.subject}</span>
                  <span className={`inbox-state${state.waiting ? " is-waiting" : ""}`}>{state.text}</span>
                </NavLink>
              </li>
            );
          })}
        </ul>
      )}
      {inbox.data?.truncated ? <p className="filter-note">Showing the newest 100 messages.</p> : null}
    </section>
  );
}
