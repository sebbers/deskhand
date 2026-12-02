/** Small summary after run_finished: model, turns, tokens, cost (micro-dollars), time; plus any stop notice. */
import { Link } from "react-router";
import { formatDuration, formatInt, formatMicros } from "../lib/format";
import { stopNotice, type ChatEntry } from "./runState";

type FinishEntry = Extract<ChatEntry, { kind: "finish" }>;

export function RunFooter({ entry }: { entry: FinishEntry }) {
  const notice = stopNotice(entry.status, entry.reason);
  const tokens = entry.usage.inputTokens + entry.usage.outputTokens;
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
        {entry.elapsedMs !== null ? <span>{formatDuration(entry.elapsedMs)}</span> : null}
        <Link to={`/runs/${encodeURIComponent(entry.runId)}`}>Trace</Link>
      </p>
    </div>
  );
}
