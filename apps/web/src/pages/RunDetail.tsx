/** Trace viewer (D8): the run's stored events as a timeline, with per-turn usage and totals. */
import { useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { Badge, StatusBadge } from "../components/Badge";
import { JsonBlock } from "../components/JsonBlock";
import { PageHeader, Section, useDocumentTitle } from "../components/Page";
import { ErrorState, Loading } from "../components/States";
import { policyNotesOf } from "../agent/ApprovalCard";
import { CLOSED_BY_RUN } from "../agent/closedByRun";
import { MessageText } from "../agent/MessageText";
import { stopNotice } from "../agent/runState";
import { StatusIcon } from "../agent/ToolStep";
import { api } from "../lib/api";
import { useSession } from "../lib/session";
import { updateTourLocal } from "../tour/progress";
import {
  formatDateTime,
  formatDuration,
  formatInt,
  formatMicros,
  humanize,
  totalTokens,
  workAndWait,
} from "../lib/format";
import type { StoredRunEvent } from "../lib/types";

type Ev<T extends StoredRunEvent["type"]> = Extract<StoredRunEvent, { type: T }>;

type Row =
  | { kind: "event"; ev: StoredRunEvent }
  | { kind: "tool"; started: Ev<"tool_started">; finished: Ev<"tool_finished"> | null }
  | { kind: "approval"; requested: Ev<"approval_requested">; resolved: Ev<"approval_resolved"> | null };

/** Pairs tool_started/finished by callId and approval requested/resolved by actionId. */
export function buildTimeline(events: StoredRunEvent[]): Row[] {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  const finished = new Map<string, Ev<"tool_finished">>();
  const resolved = new Map<string, Ev<"approval_resolved">>();
  for (const e of sorted) {
    if (e.type === "tool_finished") finished.set(e.callId, e);
    if (e.type === "approval_resolved") resolved.set(e.actionId, e);
  }
  const rows: Row[] = [];
  const seenTools = new Set<string>();
  const seenApprovals = new Set<string>();
  for (const e of sorted) {
    if (e.type === "text_delta") continue;
    if (e.type === "tool_started") {
      seenTools.add(e.callId);
      rows.push({ kind: "tool", started: e, finished: finished.get(e.callId) ?? null });
    } else if (e.type === "tool_finished") {
      if (!seenTools.has(e.callId)) rows.push({ kind: "event", ev: e });
    } else if (e.type === "approval_requested") {
      seenApprovals.add(e.actionId);
      rows.push({ kind: "approval", requested: e, resolved: resolved.get(e.actionId) ?? null });
    } else if (e.type === "approval_resolved") {
      if (!seenApprovals.has(e.actionId)) rows.push({ kind: "event", ev: e });
    } else rows.push({ kind: "event", ev: e });
  }
  return rows;
}

function rowSeq(r: Row) {
  return r.kind === "event" ? r.ev : r.kind === "tool" ? r.started : r.requested;
}

export function RunDetailPage() {
  const { runId = "" } = useParams();
  useDocumentTitle("Run trace");
  const trace = useQuery({
    queryKey: ["runs", "trace", runId],
    queryFn: () => api.run(runId),
    refetchInterval: (q) => {
      const s = q.state.data?.run.status;
      return s === "running" || s === "awaiting_approval" ? 2000 : false;
    },
  });

  // The demo checklist's last step: a trace was actually opened and shown (tour/steps.ts).
  const storeId = useSession().data?.storeId;
  const shown = trace.data?.run.id;
  useEffect(() => {
    if (storeId && shown) updateTourLocal(storeId, { traceOpened: true });
  }, [storeId, shown]);

  if (trace.isPending) return <Loading />;
  if (trace.isError)
    return (
      <section className="page">
        <PageHeader title="Run" kicker={<Link to="/runs">Runs</Link>} />
        <ErrorState error={trace.error} onRetry={() => void trace.refetch()} />
      </section>
    );

  const { run, events } = trace.data;
  const t0 = Date.parse(run.startedAt);
  const elapsed = run.finishedAt ? Date.parse(run.finishedAt) - t0 : NaN;
  const time = Number.isNaN(elapsed) ? null : workAndWait(elapsed, run.approvalWaitMs);
  const rows = buildTimeline(events);
  const started = events.find((e): e is Ev<"run_started"> => e.type === "run_started");
  const turnsWithUsage = events.filter((e): e is Ev<"turn_finished"> => e.type === "turn_finished");
  const toolCount = events.filter((e) => e.type === "tool_started").length;

  return (
    <section className="page">
      <PageHeader title="Run trace" kicker={<Link to="/runs">Runs</Link>}>
        <StatusBadge status={run.status} />
      </PageHeader>
      {run.requestLabel || started?.request ? (
        <blockquote className="run-request-quote">
          {run.requestLabel || started?.request}
          {/* The label is for people. What the model was given is the id-only request below it. */}
          {run.requestLabel && started?.request ? (
            <span className="run-request-raw">Sent to the assistant as: {started.request}</span>
          ) : null}
        </blockquote>
      ) : null}

      <dl className="facts facts-wide">
        <div>
          <dt>Model</dt>
          <dd className="mono-ish">
            {run.provider} · {run.model}
          </dd>
        </div>
        <div>
          <dt>Turns · tool calls</dt>
          <dd>
            {run.turns} · {toolCount}
          </dd>
        </div>
        <div>
          <dt>Tokens</dt>
          <dd>
            {formatInt(totalTokens(run.usage))}
            <span className="muted block">
              {formatInt(run.usage.inputTokens)} in · {formatInt(run.usage.outputTokens)} out ·{" "}
              {formatInt(run.usage.cacheReadTokens)} cache read · {formatInt(run.usage.cacheWriteTokens)} cache write
            </span>
          </dd>
        </div>
        <div>
          <dt>Cost</dt>
          <dd className="num-lg">{formatMicros(run.costMicros)}</dd>
        </div>
        <div>
          <dt>Agent time</dt>
          <dd>
            {time ? formatDuration(time.workMs) : "running…"}
            {time && time.waitMs > 0 ? (
              <span className="muted block">+ {formatDuration(time.waitMs)} waiting for approval</span>
            ) : null}
            <span className="muted block">{formatDateTime(run.startedAt)}</span>
          </dd>
        </div>
        {run.conversationId ? (
          <div>
            <dt>Conversation</dt>
            <dd className="mono-ish small">{run.conversationId}</dd>
          </div>
        ) : null}
      </dl>
      {run.error ? (
        <p className="notice notice-error" role="note">
          {stopNotice("failed", run.error) ?? run.error}
        </p>
      ) : null}

      {turnsWithUsage.length > 0 ? (
        <Section title="Turns" count={turnsWithUsage.length}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Turn</th>
                <th scope="col">Model</th>
                <th scope="col">Stop reason</th>
                <th scope="col" className="num">
                  In
                </th>
                <th scope="col" className="num">
                  Out
                </th>
                <th scope="col" className="num">
                  Cache read
                </th>
                <th scope="col" className="num">
                  Cost
                </th>
                <th scope="col" className="num">
                  Latency
                </th>
              </tr>
            </thead>
            <tbody>
              {turnsWithUsage.map((t) => (
                <tr key={t.seq}>
                  <th scope="row">{t.turn}</th>
                  <td className="mono-ish">{t.model}</td>
                  <td>{t.stopReason.replace(/_/g, " ")}</td>
                  <td className="num">{formatInt(t.usage.inputTokens)}</td>
                  <td className="num">{formatInt(t.usage.outputTokens)}</td>
                  <td className="num">{formatInt(t.usage.cacheReadTokens)}</td>
                  <td className="num">{formatMicros(t.costMicros)}</td>
                  <td className="num">{formatDuration(t.latencyMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      ) : null}

      <Section title="Timeline" count={rows.length}>
        <ol className="timeline">
          {rows.map((r) => {
            const head = rowSeq(r);
            const offset = Date.parse(head.at) - t0;
            return (
              <li key={head.seq} className={`tl tl-${r.kind === "event" ? r.ev.type : r.kind}`}>
                <span className="tl-time" title={formatDateTime(head.at)}>
                  {Number.isNaN(offset) ? "" : `+${formatDuration(Math.max(0, offset))}`}
                </span>
                <div className="tl-body">
                  <TimelineRow row={r} />
                </div>
              </li>
            );
          })}
        </ol>
      </Section>
    </section>
  );
}

function TimelineRow({ row }: { row: Row }) {
  if (row.kind === "tool") {
    const f = row.finished;
    const status = !f ? "running" : f.ok ? "ok" : "error";
    return (
      <details className={`tool-step tool-step-${status}`}>
        <summary>
          <StatusIcon status={status} />
          <span className="tool-name">{humanize(row.started.name)}</span>
          <code className="tool-id">{row.started.name}</code>
          <Badge tone={row.started.kind === "guarded" ? "warn" : row.started.kind === "write" ? "info" : "neutral"}>
            {row.started.kind}
          </Badge>
          <span className="tool-duration">
            {f ? formatDuration(f.durationMs) : ""}
            {f?.waitMs ? <span className="tool-wait"> + {formatDuration(f.waitMs)} waiting for approval</span> : null}
          </span>
        </summary>
        <div className="tool-body">
          <JsonBlock label="Input" value={row.started.input} />
          {f?.error ? (
            <p className="tool-error">
              <strong>{f.error.code}</strong>: {f.error.message}
            </p>
          ) : null}
          {f && f.result !== undefined ? <JsonBlock label="Result" value={f.result} /> : null}
        </div>
      </details>
    );
  }
  if (row.kind === "approval") {
    const { requested: q, resolved: r } = row;
    const notes = policyNotesOf(q.preview.details);
    return (
      <div className="tl-approval">
        <p className="tl-label">
          Approval requested <Badge tone="accent">{humanize(q.tool)}</Badge>
        </p>
        <p className="tl-summary">{q.preview.summary}</p>
        {notes.length ? (
          <ul className="approval-policy">
            {notes.map((n) => (
              <li key={n}>
                <strong>{n}</strong>
              </li>
            ))}
          </ul>
        ) : null}
        <p>
          {r ? (
            <>
              {r.reason ? (
                <>
                  <Badge tone="neutral">{CLOSED_BY_RUN[r.reason].label}</Badge> {CLOSED_BY_RUN[r.reason].text}
                </>
              ) : (
                <StatusBadge status={r.decision} />
              )}{" "}
              {r.decision === "approved"
                ? r.ok
                  ? "Carried out."
                  : `Failed: ${r.error?.message ?? "unknown error"}`
                : null}
            </>
          ) : (
            <StatusBadge status="pending" />
          )}
        </p>
        <details className="inline-details">
          <summary>Details</summary>
          <JsonBlock label="Preview details" value={q.preview.details} />
          <JsonBlock label="Input" value={q.input} />
          {r?.result !== undefined ? <JsonBlock label="Result" value={r.result} /> : null}
        </details>
      </div>
    );
  }
  const e = row.ev;
  switch (e.type) {
    case "run_started":
      return (
        <p className="tl-label">
          Run started · {e.provider} · <span className="mono-ish">{e.model}</span>
        </p>
      );
    case "assistant_text":
      return (
        <div>
          <p className="tl-label">Assistant · turn {e.turn}</p>
          <div className="tl-text">
            <MessageText text={e.text} />
          </div>
        </div>
      );
    case "turn_finished":
      return (
        <p className="tl-label tl-muted">
          Turn {e.turn} finished ({e.stopReason.replace(/_/g, " ")}) · {formatInt(e.usage.inputTokens)} in ·{" "}
          {formatInt(e.usage.outputTokens)} out · {formatMicros(e.costMicros)} · {formatDuration(e.latencyMs)}
        </p>
      );
    case "run_finished": {
      const notice = stopNotice(e.status, e.reason);
      return (
        <div>
          <p className="tl-label">
            Run {e.status} · {e.turns} turns · {formatInt(totalTokens(e.usage))} tokens · {formatMicros(e.costMicros)}
          </p>
          {notice ? <p className="run-notice run-notice-warn">{notice}</p> : null}
        </div>
      );
    }
    case "tool_finished":
      return <p className="tl-label">Tool {e.name} finished</p>;
    case "approval_resolved":
      return (
        <p className="tl-label">
          {e.reason ? `Approval closed: ${CLOSED_BY_RUN[e.reason].label.toLowerCase()}` : `Approval ${e.decision}`}
        </p>
      );
    default:
      return <JsonBlock value={e} />;
  }
}
