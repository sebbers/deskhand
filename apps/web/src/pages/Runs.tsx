import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router";
import { StatusBadge } from "../components/Badge";
import { PageHeader, useDocumentTitle } from "../components/Page";
import { Empty, ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatDateTime, formatDuration, formatInt, formatMicros, totalTokens, workAndWait } from "../lib/format";
import { firstMessageOf } from "../lib/types";

export function RunsPage() {
  useDocumentTitle("Runs");
  const runs = useQuery({
    queryKey: ["runs", "list"],
    queryFn: () => api.runs({ limit: 50 }),
    refetchInterval: 15_000,
  });

  return (
    <section className="page">
      <PageHeader title="Runs" />
      <p className="page-lead">Every agent run is traced: turns, tool calls, approvals, tokens, cost and latency.</p>
      {runs.isPending ? (
        <Loading />
      ) : runs.isError ? (
        <ErrorState error={runs.error} onRetry={() => void runs.refetch()} />
      ) : runs.data.items.length === 0 ? (
        <Empty>No runs yet. Ask the assistant something in the panel on the right.</Empty>
      ) : (
        <table className="table">
          <caption className="sr-only">Agent runs, newest first</caption>
          <thead>
            <tr>
              <th scope="col">Request</th>
              <th scope="col">Status</th>
              <th scope="col">Model</th>
              <th scope="col" className="num">
                Turns
              </th>
              <th scope="col" className="num">
                Tokens
              </th>
              <th scope="col" className="num">
                Cost
              </th>
              <th scope="col" className="num">
                Agent time
              </th>
              <th scope="col">Started</th>
            </tr>
          </thead>
          <tbody>
            {runs.data.items.map((r) => {
              const elapsed = r.finishedAt ? Date.parse(r.finishedAt) - Date.parse(r.startedAt) : NaN;
              const time = Number.isNaN(elapsed) ? null : workAndWait(elapsed, r.approvalWaitMs);
              const msg = r.requestLabel || firstMessageOf(r);
              return (
                <tr key={r.id}>
                  <th scope="row" className="run-request">
                    <Link to={`/runs/${encodeURIComponent(r.id)}`}>{msg || <span className="muted">(run)</span>}</Link>
                  </th>
                  <td>
                    <StatusBadge status={r.status} />
                  </td>
                  <td className="mono-ish">{r.model}</td>
                  <td className="num">{r.turns}</td>
                  <td className="num">{formatInt(totalTokens(r.usage))}</td>
                  <td className="num">{formatMicros(r.costMicros)}</td>
                  <td className="num">
                    {time ? formatDuration(time.workMs) : "—"}
                    {time && time.waitMs > 0 ? (
                      <span className="muted block">+ {formatDuration(time.waitMs)} approval</span>
                    ) : null}
                  </td>
                  <td className="wrap-date">{formatDateTime(r.startedAt)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
