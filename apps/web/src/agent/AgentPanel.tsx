/**
 * The agent panel: chat transcript, streamed replies (D12), tool steps, inline approval cards
 * (D4), run footers, and the composer. State lives in useConversation / runState.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useLayoutEffect, useRef } from "react";
import { ApprovalCard } from "./ApprovalCard";
import { Composer } from "./Composer";
import { MessageText } from "./MessageText";
import { RunFooter } from "./RunFooter";
import { ToolStep } from "./ToolStep";
import { useConversation } from "./useConversation";
import type { ChatEntry } from "./runState";

/** Drawn from the seed fixtures (docs/SEED.md), so each one exercises a real story in the demo store. */
export const SUGGESTED_PROMPTS = [
  "Refund order 1042 but keep her license active",
  "Felix Brandt says he was charged twice — sort it out",
  "Cancel Owen Castellanos's subscription",
  "Order 1208 — what does the customer want?",
  "Rafael Dunmore is out of seats on his Saltgrass license. Can you give him 5?",
];

export function AgentPanel({ model, onUnauthenticated }: { model?: string; onUnauthenticated?: () => void }) {
  const queryClient = useQueryClient();
  const convo = useConversation({ onUnauthenticated });
  const { state } = convo;
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const running = state.activeRunId !== null;

  // Keep the transcript pinned to the bottom while new content arrives, unless the reader scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [state.entries]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (el) stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  // The newest pending approval gets focus when it arrives live; ones restored after a reload don't
  // steal focus on page load.
  const restoredKeys = useRef<Set<string> | null>(null);
  if (!convo.restoring && restoredKeys.current === null) {
    restoredKeys.current = new Set(state.entries.map((e) => e.key));
  }

  const lastPending = [...state.entries].reverse().find((e) => e.kind === "approval" && e.decision === "pending");

  return (
    <aside className="agent-panel" aria-label="Support agent">
      <header className="agent-head">
        <div>
          <h2 className="agent-title">Assistant</h2>
          {model ? <p className="agent-model">{model}</p> : null}
        </div>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={convo.newConversation}
          disabled={running || (state.entries.length === 0 && !state.conversationId)}
        >
          New conversation
        </button>
      </header>

      <div className="agent-scroll" ref={scrollRef} onScroll={onScroll}>
        {convo.restoring ? (
          <p className="state state-loading" role="status">
            <span className="spinner" aria-hidden="true" /> Restoring the conversation…
          </p>
        ) : state.entries.length === 0 ? (
          <Suggestions onPick={(p) => void convo.send(p)} disabled={running || state.starting} />
        ) : (
          <ol className="transcript" aria-label="Conversation">
            {state.entries.map((entry) => (
              <li key={entry.key} className={`entry entry-${entry.kind}`}>
                <Entry
                  entry={entry}
                  focusApproval={entry === lastPending && !restoredKeys.current?.has(entry.key)}
                  onDecided={(actionId, decision, ok) => {
                    convo.markDecided(actionId, decision, ok);
                    void queryClient.invalidateQueries({ queryKey: ["actions"] });
                  }}
                />
              </li>
            ))}
            {state.starting || (running && !hasOpenBubble(state.entries)) ? (
              <li className="entry entry-thinking" aria-hidden="true">
                <span className="dots">
                  <span />
                  <span />
                  <span />
                </span>
              </li>
            ) : null}
          </ol>
        )}
      </div>

      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {state.announcement?.text ?? ""}
      </div>

      <Composer
        running={running}
        disabled={state.starting || convo.restoring}
        onSend={convo.send}
        onStop={() => void convo.stop()}
      />
    </aside>
  );
}

function hasOpenBubble(entries: ChatEntry[]) {
  const last = entries[entries.length - 1];
  return (last?.kind === "assistant" && last.streaming) || (last?.kind === "approval" && last.decision === "pending");
}

function Suggestions({ onPick, disabled }: { onPick: (p: string) => void; disabled: boolean }) {
  return (
    <div className="suggestions">
      <p className="suggestions-lead">
        Ask in plain English. The assistant looks things up, and asks you before it moves money or takes anything away.
      </p>
      <p className="suggestions-title" id="suggestions-title">
        Try one of these
      </p>
      <ul aria-labelledby="suggestions-title">
        {SUGGESTED_PROMPTS.map((p) => (
          <li key={p}>
            <button type="button" className="suggestion" disabled={disabled} onClick={() => onPick(p)}>
              {p}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Entry({
  entry,
  focusApproval,
  onDecided,
}: {
  entry: ChatEntry;
  focusApproval: boolean;
  onDecided: (actionId: string, decision: "approved" | "declined", ok: boolean | null) => void;
}) {
  switch (entry.kind) {
    case "user":
      return (
        <div className="bubble bubble-user">
          <span className="sr-only">You: </span>
          {entry.text}
        </div>
      );
    case "assistant":
      return (
        <div className={`bubble bubble-assistant${entry.streaming ? " is-streaming" : ""}`}>
          <span className="sr-only">Assistant: </span>
          <MessageText text={entry.text} />
          {entry.streaming ? <span className="caret" aria-hidden="true" /> : null}
        </div>
      );
    case "tool":
      return <ToolStep entry={entry} />;
    case "approval":
      return (
        <ApprovalCard
          actionId={entry.actionId}
          tool={entry.tool}
          summary={entry.preview.summary}
          details={entry.preview.details}
          decision={entry.decision}
          ok={entry.ok}
          error={entry.error ?? null}
          autoFocus={focusApproval}
          onDecided={(decision, res) =>
            onDecided(entry.actionId, decision, res.status === "declined" ? true : res.status === "executed")
          }
        />
      );
    case "finish":
      return <RunFooter entry={entry} />;
    case "notice":
      return (
        <p className={`notice notice-${entry.tone}`} role={entry.tone === "error" ? "alert" : "note"}>
          {entry.text}
        </p>
      );
  }
}
