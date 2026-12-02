/** One tool call as a collapsible step: name, status, kind, duration; input and result on expand. */
import { Badge, type BadgeTone } from "../components/Badge";
import { JsonBlock } from "../components/JsonBlock";
import { formatDuration, humanize } from "../lib/format";
import type { ChatEntry } from "./runState";

type ToolEntry = Extract<ChatEntry, { kind: "tool" }>;

const KIND_TONE: Record<string, BadgeTone> = { read: "neutral", write: "info", guarded: "warn" };

export function StatusIcon({ status }: { status: ToolEntry["status"] }) {
  if (status === "running")
    return (
      <span className="step-status step-running">
        <span className="spinner" aria-hidden="true" />
        <span className="sr-only">Running</span>
      </span>
    );
  if (status === "ok")
    return (
      <span className="step-status step-ok">
        <span aria-hidden="true">✓</span>
        <span className="sr-only">Done</span>
      </span>
    );
  return (
    <span className="step-status step-error">
      <span aria-hidden="true">✗</span>
      <span className="sr-only">Failed</span>
    </span>
  );
}

export function ToolStep({ entry }: { entry: ToolEntry }) {
  return (
    <details className={`tool-step tool-step-${entry.status}`}>
      <summary>
        <StatusIcon status={entry.status} />
        <span className="tool-name">{humanize(entry.name)}</span>
        <code className="tool-id">{entry.name}</code>
        <Badge tone={KIND_TONE[entry.toolKind] ?? "neutral"}>{entry.toolKind}</Badge>
        <span className="tool-duration">{entry.durationMs !== null ? formatDuration(entry.durationMs) : ""}</span>
      </summary>
      <div className="tool-body">
        <JsonBlock label="Input" value={entry.input} />
        {entry.error ? (
          <p className="tool-error" role="note">
            <strong>{entry.error.code}</strong>: {entry.error.message}
          </p>
        ) : null}
        {entry.status !== "running" && entry.result !== undefined ? (
          <JsonBlock label="Result" value={entry.result} />
        ) : null}
      </div>
    </details>
  );
}
