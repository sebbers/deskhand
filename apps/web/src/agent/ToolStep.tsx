/**
 * One tool call as a collapsible step: name, status, kind, duration; input and result on expand.
 * A call refused by the store's agent level (D18) also gets a line for the staff member, outside
 * the collapsed step, saying what to change to allow it.
 */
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

/** The error code of a call the agent level refused (packages/agent/src/level.ts). */
export const AGENT_LEVEL_ERROR = "agent_level";

export function ToolStep({ entry }: { entry: ToolEntry }) {
  return (
    <>
      <ToolDetails entry={entry} />
      {entry.error?.code === AGENT_LEVEL_ERROR ? (
        <p className="notice notice-info tool-level-hint" role="note">
          <strong>
            Not done: {humanize(entry.name).toLowerCase()} is off at this store's agent level (Draft only).
          </strong>{" "}
          Nothing was changed. To let the assistant propose it, set <em>Agent level</em>, at the bottom left, to{" "}
          <em>Actions with approval</em> and ask again. It will still wait for your approval.
        </p>
      ) : null}
    </>
  );
}

function ToolDetails({ entry }: { entry: ToolEntry }) {
  return (
    <details className={`tool-step tool-step-${entry.status}`}>
      <summary>
        <StatusIcon status={entry.status} />
        <span className="tool-name">{humanize(entry.name)}</span>
        <code className="tool-id">{entry.name}</code>
        <Badge tone={KIND_TONE[entry.toolKind] ?? "neutral"}>{entry.toolKind}</Badge>
        <span className="tool-duration">
          {entry.durationMs !== null ? formatDuration(entry.durationMs) : ""}
          {entry.waitMs ? (
            <span className="tool-wait"> + {formatDuration(entry.waitMs)} waiting for approval</span>
          ) : null}
        </span>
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
