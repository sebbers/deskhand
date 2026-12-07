/**
 * Agent panel state: a pure reducer from run events (D12) to a chat transcript.
 *
 * - Every event except text_delta carries a seq. Per run we keep the highest seq applied and
 *   ignore anything at or below it, so a reconnect that replays stored events (Last-Event-ID /
 *   ?after=, or a trace fetched after an error) never duplicates steps (test/runState.test.ts).
 * - text_delta appends to the open assistant bubble; assistant_text (stored, with seq) replaces
 *   that bubble's text with the authoritative turn text, which also repairs deltas lost while the
 *   stream was down.
 * - Tool steps are keyed by callId and approvals by actionId, so a late tool_finished or
 *   approval_resolved updates the right entry.
 */
import type { ActionPreview, ApprovalClosedReason, RunEvent, ToolKind, Usage } from "../lib/types";
import { closedReasonForRun } from "./closedByRun";

export type IncomingEvent = RunEvent & { seq?: number; at?: string };

export type ApprovalDecision = "pending" | "approved" | "declined" | "expired";

export type ChatEntry =
  /** `display`: what the bubble shows when the request itself is only an id (Draft a reply). */
  | { kind: "user"; key: string; runId: string | null; text: string; display?: string }
  | { kind: "assistant"; key: string; runId: string; text: string; streaming: boolean; turn: number | null }
  | {
      kind: "tool";
      key: string;
      runId: string;
      callId: string;
      name: string;
      toolKind: ToolKind;
      input: unknown;
      status: "running" | "ok" | "error";
      result?: unknown;
      error?: { code: string; message: string };
      /** The tool's own time. A guarded tool's wait for a person is in waitMs, not here. */
      durationMs: number | null;
      waitMs?: number;
    }
  | {
      kind: "approval";
      key: string;
      runId: string;
      actionId: string;
      callId: string;
      tool: string;
      input: unknown;
      preview: ActionPreview;
      decision: ApprovalDecision;
      /** null until known. For an approval: did the action execute? */
      ok: boolean | null;
      /** Set when the run ended before anyone decided (closedByRun.ts). */
      reason?: ApprovalClosedReason;
      result?: unknown;
      error?: { code: string; message: string };
    }
  | {
      kind: "finish";
      key: string;
      runId: string;
      status: "finished" | "failed" | "stopped";
      reason: string | null;
      turns: number;
      usage: Usage;
      costMicros: number;
      model: string | null;
      /** Start to finish, including any wait for approval. */
      elapsedMs: number | null;
      /** How much of elapsedMs was a person deciding. */
      approvalWaitMs: number;
    }
  | { kind: "notice"; key: string; runId: string | null; tone: "error" | "info"; text: string };

export interface RunTrack {
  lastSeq: number;
  startedAt: number | null;
  model: string | null;
  finished: boolean;
}

export interface ChatState {
  conversationId: string | null;
  entries: ChatEntry[];
  runs: Record<string, RunTrack>;
  /** The run in progress (streaming or awaiting approval), if any. */
  activeRunId: string | null;
  /** True between sending a message and the API answering with a run id. */
  starting: boolean;
  /** What the polite live region should read next; announced on turn end, not per token. */
  announcement: { id: number; text: string } | null;
  counter: number;
}

export type ChatAction =
  | { type: "reset"; conversationId?: string | null }
  /** A run is being started before anything is shown for it (a fresh conversation, see startFresh). */
  | { type: "starting"; value: boolean }
  | { type: "user_message"; localKey: string; text: string; display?: string }
  /** A readable title for a run's request, from the server (a restored Draft-a-reply run). */
  | { type: "request_label"; runId: string; label: string }
  | { type: "run_created"; localKey: string; runId: string; conversationId: string }
  | { type: "run_not_started"; localKey: string; message: string }
  | { type: "event"; runId: string; event: IncomingEvent; receivedAt: number }
  | { type: "messages_fallback"; runId: string; messages: { role: "user" | "assistant"; text: string }[] }
  | { type: "approval_decided"; actionId: string; decision: "approved" | "declined"; ok: boolean | null }
  | { type: "notice"; text: string; tone?: "error" | "info"; runId?: string | null };

export const initialChatState = (conversationId: string | null = null): ChatState => ({
  conversationId,
  entries: [],
  runs: {},
  activeRunId: null,
  starting: false,
  announcement: null,
  counter: 0,
});

/** What each stop reason means for a staff member. Mirrors STOP_NOTICES in packages/agent (server code). */
export const STOP_NOTICES: Record<string, string> = {
  max_turns: "The assistant stopped after reaching the limit on steps for one request. Ask again to continue.",
  spend_cap: "The assistant is paused: today's spending limit for model calls has been reached.",
  refusal: "The model declined to continue with this request.",
  max_tokens: "The model's reply was cut off by the output limit, so nothing in it was carried out.",
  aborted: "The run was stopped.",
  other: "The model stopped unexpectedly.",
  provider_error: "The model provider returned an error.",
  internal_error: "Something went wrong while running a tool.",
  unpriced_model: "This model has no configured price, so runs are disabled for it.",
};

export function stopNotice(status: string, reason: string | null | undefined): string | null {
  if (reason) return STOP_NOTICES[reason] ?? `The run stopped: ${reason.replace(/_/g, " ")}.`;
  if (status === "failed") return "The run failed.";
  if (status === "stopped") return "The run was stopped.";
  return null;
}

const track = (state: ChatState, runId: string): RunTrack =>
  state.runs[runId] ?? { lastSeq: 0, startedAt: null, model: null, finished: false };

function lastIndex<T>(arr: T[], pred: (x: T) => boolean): number {
  for (let i = arr.length - 1; i >= 0; i--) if (pred(arr[i]!)) return i;
  return -1;
}

function replaceAt(entries: ChatEntry[], i: number, entry: ChatEntry): ChatEntry[] {
  const next = entries.slice();
  next[i] = entry;
  return next;
}

/** Closes any open (streaming) assistant bubble of a run. */
function closeStreaming(entries: ChatEntry[], runId: string): ChatEntry[] {
  let changed = false;
  const next = entries.map((e) => {
    if (e.kind === "assistant" && e.runId === runId && e.streaming) {
      changed = true;
      return { ...e, streaming: false };
    }
    return e;
  });
  return changed ? next : entries;
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case "reset":
      return initialChatState(action.conversationId ?? null);

    case "starting":
      return { ...state, starting: action.value };

    case "user_message":
      return {
        ...state,
        starting: true,
        entries: [
          ...state.entries,
          {
            kind: "user",
            key: `u:${action.localKey}`,
            runId: null,
            text: action.text,
            ...(action.display ? { display: action.display } : {}),
          },
        ],
      };

    case "request_label":
      return {
        ...state,
        entries: state.entries.map((e) =>
          e.kind === "user" && e.runId === action.runId ? { ...e, display: action.label } : e,
        ),
      };

    case "run_created": {
      const entries = state.entries.map((e) =>
        e.kind === "user" && e.key === `u:${action.localKey}` ? { ...e, runId: action.runId } : e,
      );
      return {
        ...state,
        starting: false,
        conversationId: action.conversationId,
        activeRunId: action.runId,
        runs: { ...state.runs, [action.runId]: track(state, action.runId) },
        entries,
      };
    }

    case "run_not_started": {
      const n = state.counter + 1;
      return {
        ...state,
        starting: false,
        counter: n,
        entries: [
          ...state.entries,
          { kind: "notice", key: `n:${n}`, runId: null, tone: "error", text: action.message },
        ],
        announcement: { id: n, text: action.message },
      };
    }

    case "notice": {
      const n = state.counter + 1;
      return {
        ...state,
        counter: n,
        entries: [
          ...state.entries,
          {
            kind: "notice",
            key: `n:${n}`,
            runId: action.runId ?? null,
            tone: action.tone ?? "info",
            text: action.text,
          },
        ],
        announcement: { id: n, text: action.text },
      };
    }

    case "messages_fallback": {
      // A run whose trace couldn't be loaded: show its text transcript (API.md conversations).
      const n = state.counter + 1;
      const added: ChatEntry[] = action.messages.map((m, i) =>
        m.role === "user"
          ? { kind: "user", key: `u:${action.runId}:${i}`, runId: action.runId, text: m.text }
          : {
              kind: "assistant",
              key: `a:${action.runId}:m${i}`,
              runId: action.runId,
              text: m.text,
              streaming: false,
              turn: null,
            },
      );
      return { ...state, counter: n, entries: [...state.entries, ...added] };
    }

    case "approval_decided": {
      const i = lastIndex(state.entries, (e) => e.kind === "approval" && e.actionId === action.actionId);
      if (i < 0) return state;
      const e = state.entries[i] as Extract<ChatEntry, { kind: "approval" }>;
      if (e.decision !== "pending") return state;
      return { ...state, entries: replaceAt(state.entries, i, { ...e, decision: action.decision, ok: action.ok }) };
    }

    case "event":
      return applyEvent(state, action.runId, action.event, action.receivedAt);
  }
}

function applyEvent(state: ChatState, runId: string, ev: IncomingEvent, receivedAt: number): ChatState {
  const t = track(state, runId);
  const seq = ev.type === "text_delta" ? null : typeof ev.seq === "number" ? ev.seq : null;
  if (seq !== null && seq <= t.lastSeq) return state; // already applied (replay after reconnect)
  if (t.finished && ev.type === "text_delta") return state;
  const nextTrack: RunTrack = seq !== null ? { ...t, lastSeq: seq } : t;
  const at = ev.at ? Date.parse(ev.at) : NaN;
  const when = Number.isNaN(at) ? receivedAt : at;
  let s: ChatState = { ...state, runs: { ...state.runs, [runId]: nextTrack } };
  const entries = s.entries;

  switch (ev.type) {
    case "run_started": {
      s.runs[runId] = { ...nextTrack, startedAt: when, model: ev.model };
      const hasUser = entries.some((e) => e.kind === "user" && e.runId === runId);
      if (!hasUser && ev.request) {
        s = { ...s, entries: [...entries, { kind: "user", key: `u:${runId}`, runId, text: ev.request }] };
      }
      if (!nextTrack.finished) s.activeRunId = runId;
      return s;
    }

    case "text_delta": {
      const last = entries[entries.length - 1];
      if (last && last.kind === "assistant" && last.runId === runId && last.streaming) {
        return { ...s, entries: replaceAt(entries, entries.length - 1, { ...last, text: last.text + ev.text }) };
      }
      const n = s.counter + 1;
      return {
        ...s,
        counter: n,
        entries: [
          ...entries,
          { kind: "assistant", key: `a:${runId}:${n}`, runId, text: ev.text, streaming: true, turn: null },
        ],
      };
    }

    case "assistant_text": {
      const i = lastIndex(entries, (e) => e.kind === "assistant" && e.runId === runId && e.streaming);
      const n = s.counter + 1;
      const announcement = { id: n, text: ev.text };
      if (i >= 0) {
        const e = entries[i] as Extract<ChatEntry, { kind: "assistant" }>;
        return {
          ...s,
          counter: n,
          announcement,
          entries: replaceAt(entries, i, { ...e, text: ev.text, streaming: false, turn: ev.turn }),
        };
      }
      return {
        ...s,
        counter: n,
        announcement,
        entries: [
          ...entries,
          { kind: "assistant", key: `a:${runId}:t${ev.turn}`, runId, text: ev.text, streaming: false, turn: ev.turn },
        ],
      };
    }

    case "turn_finished":
      s.runs[runId] = { ...nextTrack, model: ev.model };
      return { ...s, entries: closeStreaming(entries, runId) };

    case "tool_started": {
      const closed = closeStreaming(entries, runId);
      const i = closed.findIndex((e) => e.kind === "tool" && e.runId === runId && e.callId === ev.callId);
      if (i >= 0) return { ...s, entries: closed };
      return {
        ...s,
        entries: [
          ...closed,
          {
            kind: "tool",
            key: `t:${runId}:${ev.callId}`,
            runId,
            callId: ev.callId,
            name: ev.name,
            toolKind: ev.kind,
            input: ev.input,
            status: "running",
            durationMs: null,
          },
        ],
      };
    }

    case "tool_finished": {
      const i = entries.findIndex((e) => e.kind === "tool" && e.runId === runId && e.callId === ev.callId);
      const base: Extract<ChatEntry, { kind: "tool" }> =
        i >= 0
          ? (entries[i] as Extract<ChatEntry, { kind: "tool" }>)
          : {
              kind: "tool",
              key: `t:${runId}:${ev.callId}`,
              runId,
              callId: ev.callId,
              name: ev.name,
              toolKind: "read",
              input: undefined,
              status: "running",
              durationMs: null,
            };
      const updated: ChatEntry = {
        ...base,
        status: ev.ok ? "ok" : "error",
        result: ev.result,
        error: ev.error,
        durationMs: ev.durationMs,
        ...(ev.waitMs ? { waitMs: ev.waitMs } : {}),
      };
      return { ...s, entries: i >= 0 ? replaceAt(entries, i, updated) : [...entries, updated] };
    }

    case "approval_requested": {
      if (entries.some((e) => e.kind === "approval" && e.actionId === ev.actionId)) return s;
      const n = s.counter + 1;
      return {
        ...s,
        counter: n,
        announcement: { id: n, text: `Approval needed: ${ev.preview.summary}` },
        entries: [
          ...closeStreaming(entries, runId),
          {
            kind: "approval",
            key: `p:${ev.actionId}`,
            runId,
            actionId: ev.actionId,
            callId: ev.callId,
            tool: ev.tool,
            input: ev.input,
            preview: ev.preview,
            decision: "pending",
            ok: null,
          },
        ],
      };
    }

    case "approval_resolved": {
      const i = entries.findIndex((e) => e.kind === "approval" && e.actionId === ev.actionId);
      if (i < 0) return s;
      const e = entries[i] as Extract<ChatEntry, { kind: "approval" }>;
      return {
        ...s,
        entries: replaceAt(entries, i, {
          ...e,
          decision: ev.decision,
          ok: ev.ok,
          reason: ev.reason,
          result: ev.result,
          error: ev.error,
        }),
      };
    }

    case "run_finished": {
      const r = s.runs[runId]!;
      // A run ends once. A second run_finished (two processes closing the same run across a
      // restart) adds no second footer.
      if (t.finished) return s;
      s.runs[runId] = { ...r, finished: true };
      const notice = stopNotice(ev.status, ev.reason);
      const n = s.counter + 1;
      return {
        ...s,
        counter: n,
        activeRunId: s.activeRunId === runId ? null : s.activeRunId,
        announcement: { id: n, text: notice ?? "The assistant finished." },
        entries: [
          // An approval nobody answered cannot be answered after its run has ended.
          ...closeStreaming(entries, runId).map((e) =>
            e.kind === "approval" && e.runId === runId && e.decision === "pending"
              ? closedReasonForRun(ev.status)
                ? { ...e, decision: "declined" as const, ok: null, reason: closedReasonForRun(ev.status)! }
                : { ...e, decision: "expired" as const, ok: null }
              : e,
          ),
          {
            kind: "finish",
            key: `f:${runId}`,
            runId,
            status: ev.status,
            reason: ev.reason ?? null,
            turns: ev.turns,
            usage: ev.usage,
            costMicros: ev.costMicros,
            model: r.model,
            elapsedMs: r.startedAt !== null ? Math.max(0, when - r.startedAt) : null,
            approvalWaitMs: ev.approvalWaitMs ?? 0,
          },
        ],
      };
    }
  }
}

/** Highest seq applied for a run: where a reconnect resumes (?after=). */
export const lastSeqOf = (state: ChatState, runId: string) => state.runs[runId]?.lastSeq ?? 0;
