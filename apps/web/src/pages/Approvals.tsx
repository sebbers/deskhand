/** Pending and recent guarded actions from any source (chat, MCP, evals), decided here too (D4). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router";
import { Badge, StatusBadge } from "../components/Badge";
import { JsonBlock } from "../components/JsonBlock";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { ApprovalCard } from "../agent/ApprovalCard";
import { CLOSED_BY_RUN, closedReasonOf } from "../agent/closedByRun";
import { api } from "../lib/api";
import { formatDateTime, humanize } from "../lib/format";

export function ApprovalsPage() {
  useDocumentTitle("Approvals");
  const qc = useQueryClient();
  const pending = useQuery({
    queryKey: ["actions", "pending"],
    queryFn: () => api.actions("pending"),
    refetchInterval: 10_000,
  });
  const all = useQuery({ queryKey: ["actions", "all"], queryFn: () => api.actions() });
  const refresh = () => void qc.invalidateQueries({ queryKey: ["actions"] });
  const recent = (all.data?.items ?? []).filter((a) => a.status !== "pending");

  return (
    <section className="page">
      <PageHeader title="Approvals" />
      <p className="page-lead">
        Refunds, cancellations, revoked licenses, credits and seat changes wait here for a person, whether the agent in
        this app asked or an MCP client did.
      </p>

      <Section title="Waiting for you" count={pending.data?.items.length}>
        {pending.isPending ? (
          <Loading />
        ) : pending.isError ? (
          <ErrorState error={pending.error} onRetry={() => void pending.refetch()} />
        ) : pending.data.items.length === 0 ? (
          <Empty>Nothing is waiting for approval.</Empty>
        ) : (
          <ul className="approval-list">
            {pending.data.items.map((a) => (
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
                {a.runId ? (
                  <p className="approval-meta">
                    Requested {formatDateTime(a.createdAt)} ·{" "}
                    <Link to={`/runs/${encodeURIComponent(a.runId)}`}>View run</Link>
                  </p>
                ) : (
                  <p className="approval-meta">Requested {formatDateTime(a.createdAt)}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Recent decisions">
        {all.isPending ? (
          <Loading />
        ) : all.isError ? (
          <ErrorState error={all.error} onRetry={() => void all.refetch()} />
        ) : recent.length === 0 ? (
          <Empty>No decisions yet.</Empty>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Action</th>
                <th scope="col">Source</th>
                <th scope="col">Status</th>
                <th scope="col">Decided</th>
                <th scope="col">Details</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((a) => (
                <tr key={a.id}>
                  <th scope="row" className="wrap">
                    <span className="block">{a.summary}</span>
                    <span className="muted">{humanize(a.tool)}</span>
                  </th>
                  <td>{a.source === "mcp" ? "MCP" : a.source}</td>
                  <td>
                    {closedReasonOf(a.decidedBy) ? (
                      <Badge tone="neutral">{CLOSED_BY_RUN[closedReasonOf(a.decidedBy)!].label}</Badge>
                    ) : (
                      <StatusBadge status={a.status} />
                    )}
                  </td>
                  <td>
                    {formatDateTime(a.decidedAt)}
                    {closedReasonOf(a.decidedBy) ? (
                      <span className="muted block">nobody decided</span>
                    ) : a.decidedBy ? (
                      <span className="muted block">by {a.decidedBy}</span>
                    ) : null}
                  </td>
                  <td>
                    <details className="inline-details">
                      <summary>Input and result</summary>
                      <JsonBlock label="Input" value={a.input} />
                      <JsonBlock label="Result" value={a.result ?? undefined} />
                      {a.runId ? <Link to={`/runs/${encodeURIComponent(a.runId)}`}>View run</Link> : null}
                    </details>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>
    </section>
  );
}
