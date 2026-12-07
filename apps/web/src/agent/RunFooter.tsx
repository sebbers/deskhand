/** Small summary after run_finished: model, turns, tokens, cost (micro-dollars), time; plus any stop notice. */
import { Link } from "react-router";
import { formatDuration, formatInt, formatMicros, workAndWait } from "../lib/format";
import { stopNotice, type ChatEntry } from "./runState";

type FinishEntry = Extract<ChatEntry, { kind: "finish" }>;

export function RunFooter({ entry }: { entry: FinishEntry }) {
  const notice = stopNotice(entry.status, entry.reason);
  const tokens = entry.usage.inputTokens + entry.usage.outputTokens;
  const time = entry.elapsedMs !== null ? workAndWait(entry.elapsedMs, entry.approvalWaitMs) : null;
  return (
    <div className="run-footer">
      {notice ? (
        <p className={`run-notice ${entry.status === "failed" ? "run-notice-error" : "run-notice-warn"}`} role="note">
          {notice}
        </p>
      ) : null}
      <p className="run-meta">
        {entry.model ? <span>{entry.model}</span> : null}
        <span>
          {entry.turns} {entry.turns === 1 ? "turn" : "turns"}
        </span>
        <span title={`${formatInt(entry.usage.inputTokens)} in · ${formatInt(entry.usage.outputTokens)} out`}>
          {formatInt(tokens)} tokens
        </span>
        <span>{formatMicros(entry.costMicros)}</span>
        {time ? <span title="Time the assistant spent working">{formatDuration(time.workMs)} working</span> : null}
        {time && time.waitMs > 0 ? <span>{formatDuration(time.waitMs)} waiting for you</span> : null}
        <Link to={`/runs/${encodeURIComponent(entry.runId)}`}>Trace</Link>
      </p>
    </div>
  );
}
