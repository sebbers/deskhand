/**
 * Drives the agent panel: sends messages, follows a run's SSE stream (D12), restores the
 * conversation after a reload, and reconnects without duplicating events (dedupe by seq in
 * runState.ts).
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { ApiError, api, errorMessage, runEventsUrl } from "../lib/api";
import type { RunEvent, RunSummary } from "../lib/types";
import { chatReducer, initialChatState, lastSeqOf, type ChatState, type IncomingEvent } from "./runState";

export const CONVERSATION_KEY = "deskhand.conversationId";

const EVENT_TYPES: RunEvent["type"][] = [
  "run_started",
  "text_delta",
  "assistant_text",
  "turn_finished",
  "tool_started",
  "tool_finished",
  "approval_requested",
  "approval_resolved",
  "run_finished",
];

const ACTIVE: RunSummary["status"][] = ["running", "awaiting_approval"];

const isFinished = (events: IncomingEvent[]) => events.some((e) => e.type === "run_finished");
const maxSeq = (events: IncomingEvent[]) => events.reduce((m, e) => Math.max(m, e.seq ?? 0), 0);

function readStoredId(): string | null {
  try {
    return sessionStorage.getItem(CONVERSATION_KEY);
  } catch {
    return null;
  }
}

function writeStoredId(id: string | null) {
  try {
    if (id) sessionStorage.setItem(CONVERSATION_KEY, id);
    else sessionStorage.removeItem(CONVERSATION_KEY);
  } catch {
    // storage unavailable (private mode): the conversation just won't survive a reload
  }
}

/** Readable text for a run that couldn't start (429 rate_limited / spend_cap, 409 conflict). */
export function startErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === "rate_limited")
      return `Rate limit reached: ${err.message} Each demo session can start a limited number of agent runs per hour.`;
    if (err.code === "spend_cap") return `Spending limit reached: ${err.message}`;
    if (err.code === "conflict") return "This conversation already has a run in progress. Wait for it or stop it.";
  }
  return `Couldn't start the run: ${errorMessage(err)}`;
}

export type FreshStart = { started: true } | { started: false; reason: "busy" | "failed"; message: string };

export interface Conversation {
  state: ChatState;
  /** True while restoring a conversation after a reload. */
  restoring: boolean;
  /** Starts a run in the current conversation. False when it did not start. */
  send: (text: string) => Promise<boolean>;
  /**
   * Starts a run in a new conversation (the Support inbox's "Draft a reply" starts each draft in
   * its own). The current conversation is dropped only once the run has started: when it can't
   * start, the answer says whether the assistant was busy or the start failed, and nothing changes.
   */
  startFresh: (text: string, display?: string) => Promise<FreshStart>;
  stop: () => Promise<void>;
  newConversation: () => void;
  /**
   * Shows an earlier conversation of this store in place of the open one, to read or to carry on
   * (the next message continues it). False while a run is in progress: nothing changes then.
   */
  openConversation: (id: string) => boolean;
  markDecided: (actionId: string, decision: "approved" | "declined", ok: boolean | null) => void;
}

export function useConversation(opts: { onUnauthenticated?: () => void } = {}): Conversation {
  const queryClient = useQueryClient();
  const [state, dispatch] = useReducer(chatReducer, null, () => initialChatState(readStoredId()));
  const stateRef = useRef(state);
  stateRef.current = state;
  const sourceRef = useRef<{ runId: string; es: EventSource } | null>(null);
  const retryRef = useRef<{ timer: ReturnType<typeof setTimeout> | null; attempts: number }>({
    timer: null,
    attempts: 0,
  });
  const [restoring, setRestoring] = useState(Boolean(state.conversationId));
  const onUnauthRef = useRef(opts.onUnauthenticated);
  onUnauthRef.current = opts.onUnauthenticated;

  const handleError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onUnauthRef.current?.();
  }, []);

  const disconnect = useCallback(() => {
    sourceRef.current?.es.close();
    sourceRef.current = null;
    if (retryRef.current.timer) clearTimeout(retryRef.current.timer);
    retryRef.current = { timer: null, attempts: 0 };
  }, []);

  const applyEvents = useCallback((runId: string, events: IncomingEvent[]) => {
    const now = Date.now();
    for (const event of events) dispatch({ type: "event", runId, event, receivedAt: now });
  }, []);

  const connect = useCallback(
    (runId: string, after?: number) => {
      sourceRef.current?.es.close();
      const es = new EventSource(runEventsUrl(runId, Math.max(after ?? 0, lastSeqOf(stateRef.current, runId))));
      sourceRef.current = { runId, es };
      for (const type of EVENT_TYPES) {
        es.addEventListener(type, (msg: MessageEvent<string>) => {
          let event: IncomingEvent;
          try {
            event = JSON.parse(msg.data) as IncomingEvent;
          } catch {
            return;
          }
          // The SSE id is the seq (absent for text_delta, whose lastEventId is the previous event's).
          if (type !== "text_delta" && typeof event.seq !== "number" && msg.lastEventId) {
            const seq = Number(msg.lastEventId);
            if (Number.isSafeInteger(seq)) event = { ...event, seq };
          }
          retryRef.current.attempts = 0;
          dispatch({ type: "event", runId, event, receivedAt: Date.now() });
          if (type === "approval_requested" || type === "approval_resolved") {
            void queryClient.invalidateQueries({ queryKey: ["actions"] });
            // A drafted or sent reply changes what the Support inbox shows for its message.
            void queryClient.invalidateQueries({ queryKey: ["support"] });
          }
          if (type === "run_finished") {
            es.close();
            if (sourceRef.current?.es === es) sourceRef.current = null;
            void queryClient.invalidateQueries({ queryKey: ["runs"] });
            // A finished run may have changed orders, refunds, licenses...
            void queryClient.invalidateQueries({ predicate: (q) => q.queryKey[0] !== "session" });
          }
        });
      }
      es.onerror = () => {
        // CONNECTING: the browser retries by itself and sends Last-Event-ID. CLOSED: it gave up
        // (e.g. a 4xx); fetch the trace so far, then resume after the last seq (D12).
        if (es.readyState !== EventSource.CLOSED) return;
        if (sourceRef.current?.es !== es) return;
        sourceRef.current = null;
        const attempt = ++retryRef.current.attempts;
        if (attempt > 5) {
          dispatch({
            type: "notice",
            tone: "error",
            runId,
            text: "Lost the connection to this run. Reload the page to see where it got to.",
          });
          return;
        }
        retryRef.current.timer = setTimeout(
          () => {
            api
              .run(runId)
              .then((trace) => {
                applyEvents(runId, trace.events);
                if (!isFinished(trace.events) && ACTIVE.includes(trace.run.status))
                  connect(runId, maxSeq(trace.events));
              })
              .catch((err: unknown) => {
                handleError(err);
                if (!(err instanceof ApiError && (err.status === 401 || err.status === 404))) connect(runId);
              });
          },
          Math.min(1000 * 2 ** (attempt - 1), 10_000),
        );
      };
    },
    [applyEvents, handleError, queryClient],
  );

  // Shows a stored conversation: replay each run's trace, then follow the run still in progress
  // from its last seq. Used on mount (the one kept in sessionStorage) and by openConversation.
  const loadToken = useRef(0);
  const load = useCallback(
    async (id: string) => {
      const token = ++loadToken.current;
      const stale = () => token !== loadToken.current;
      setRestoring(true);
      try {
        const convo = await api.conversation(id);
        if (stale()) return;
        const runs = [...convo.runs].sort((a, b) => a.startedAt.localeCompare(b.startedAt));
        const traces = await Promise.all(runs.map((r) => api.run(r.id).catch(() => null)));
        if (stale()) return;
        dispatch({ type: "reset", conversationId: id });
        runs.forEach((r, i) => {
          const trace = traces[i];
          const label = trace?.run.requestLabel ?? r.requestLabel;
          if (trace) applyEvents(r.id, trace.events);
          else
            dispatch({
              type: "messages_fallback",
              runId: r.id,
              messages: convo.messages.filter((m) => m.runId === r.id),
            });
          if (label) dispatch({ type: "request_label", runId: r.id, label });
        });
        const activeIndex = runs.findIndex(
          (r, i) => ACTIVE.includes(r.status) && !(traces[i] && isFinished(traces[i].events)),
        );
        const active = runs[activeIndex];
        if (active) connect(active.id, maxSeq(traces[activeIndex]?.events ?? []));
      } catch (err) {
        if (stale()) return;
        handleError(err);
        writeStoredId(null);
        dispatch({ type: "reset" });
      } finally {
        if (!stale()) setRestoring(false);
      }
    },
    [applyEvents, connect, handleError],
  );

  useEffect(() => {
    const id = stateRef.current.conversationId;
    if (id) void load(id);
    return () => {
      loadToken.current += 1;
      disconnect();
    };
    // Mount only: later conversations are started by send() or opened by openConversation().
  }, []);

  useEffect(() => () => disconnect(), [disconnect]);

  const send = useCallback(
    async (text: string) => {
      const message = text.trim();
      const s = stateRef.current;
      if (!message || s.activeRunId || s.starting) return false;
      const previous = s.conversationId;
      const localKey = `${Date.now()}-${s.counter}`;
      dispatch({ type: "user_message", localKey, text: message });
      try {
        const { runId, conversationId } = await api.startRun(message, previous);
        writeStoredId(conversationId);
        dispatch({ type: "run_created", localKey, runId, conversationId });
        connect(runId, 0);
        void queryClient.invalidateQueries({ queryKey: ["runs"] });
        return true;
      } catch (err) {
        handleError(err);
        dispatch({ type: "run_not_started", localKey, message: startErrorMessage(err) });
        return false;
      }
    },
    [connect, disconnect, handleError, queryClient],
  );

  const startFresh = useCallback(
    async (text: string, display?: string): Promise<FreshStart> => {
      const message = text.trim();
      const s = stateRef.current;
      if (!message || s.activeRunId || s.starting) {
        return { started: false, reason: "busy", message: "A run is already in progress." };
      }
      dispatch({ type: "starting", value: true });
      let created: { runId: string; conversationId: string };
      try {
        created = await api.startRun(message, null);
      } catch (err) {
        handleError(err);
        dispatch({ type: "starting", value: false });
        return { started: false, reason: "failed", message: startErrorMessage(err) };
      }
      // The run exists: only now leave the conversation that was open.
      loadToken.current += 1;
      setRestoring(false);
      disconnect();
      writeStoredId(created.conversationId);
      const localKey = `${Date.now()}-fresh`;
      dispatch({ type: "reset" });
      dispatch({ type: "user_message", localKey, text: message, display });
      dispatch({ type: "run_created", localKey, runId: created.runId, conversationId: created.conversationId });
      connect(created.runId, 0);
      void queryClient.invalidateQueries({ queryKey: ["runs"] });
      return { started: true };
    },
    [connect, disconnect, handleError, queryClient],
  );

  const stop = useCallback(async () => {
    const runId = stateRef.current.activeRunId;
    if (!runId) return;
    try {
      await api.stopRun(runId);
    } catch (err) {
      handleError(err);
      dispatch({ type: "notice", tone: "error", runId, text: `Couldn't stop the run: ${errorMessage(err)}` });
    }
  }, [handleError]);

  const newConversation = useCallback(() => {
    loadToken.current += 1;
    setRestoring(false);
    disconnect();
    writeStoredId(null);
    dispatch({ type: "reset" });
  }, [disconnect]);

  const openConversation = useCallback(
    (id: string) => {
      const s = stateRef.current;
      if (s.activeRunId || s.starting) return false;
      if (s.conversationId === id) return true;
      disconnect();
      writeStoredId(id);
      void load(id);
      return true;
    },
    [disconnect, load],
  );

  /** An approval card got an answer from the approvals API; approval_resolved confirms it later. */
  const markDecided = useCallback((actionId: string, decision: "approved" | "declined", ok: boolean | null) => {
    dispatch({ type: "approval_decided", actionId, decision, ok });
  }, []);

  return { state, restoring, send, startFresh, stop, newConversation, openConversation, markDecided };
}
