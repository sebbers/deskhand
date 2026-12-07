/**
 * The agent panel: chat transcript, streamed replies (D12), tool steps, inline approval cards
 * (D4), run footers, and the composer. State lives in useConversation / runState.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AgentLevelLink } from "../components/AgentLevelLink";
import { Badge } from "../components/Badge";
import { clearAgentActivity, setAgentActivity, type AgentActivity } from "./activity";
import { ApprovalCard } from "./ApprovalCard";
import { stepTitle } from "./describeStep";
import { EarlierConversations, EARLIER_ID } from "./EarlierConversations";
import { focusPageCard, usePageShows } from "./pageCards";
import { Composer } from "./Composer";
import { MessageText } from "./MessageText";
import { RunFooter } from "./RunFooter";
import { ToolStep } from "./ToolStep";
import { useConversation } from "./useConversation";
import type { AgentLevel } from "../lib/types";
import type { ChatEntry } from "./runState";

/**
 * Drawn from the seed fixtures (docs/SEED.md), so each one exercises a real story in the demo
 * store. They follow the store's agent level (D18): at draft_only, where a new demo store starts,
 * only reply drafts and lookups are offered, because a refund or a seat change would be refused.
 */
export const SUGGESTED_PROMPTS: Record<AgentLevel, string[]> = {
  draft_only: [
    "Draft a reply to Ada Park's message about order 1042",
    "Draft a reply to Felix Brandt, who says he was charged twice",
    "Order 1208 — what does the customer want?",
    "Order 1075 — which plan is Owen Castellanos on, and when does it renew?",
    "Order 1130 — how many seats has Rafael Dunmore used on his Saltgrass license?",
  ],
  actions_with_approval: [
    "Refund order 1042 but keep her license active",
    "Felix Brandt says he was charged twice — sort it out",
    "Cancel Owen Castellanos's subscription",
    "Order 1208 — what does the customer want?",
    "Rafael Dunmore is out of seats on his Saltgrass license. Can you give him 5?",
  ],
};

/** The setting is named and linked, never placed ("bottom left"): where it is depends on the width. */
const SUGGESTIONS_LEAD: Record<AgentLevel, ReactNode> = {
  draft_only: (
    <>
      Ask in plain English. At this store's agent level (Draft only) the assistant looks things up and drafts replies
      for you to edit and send. To let it propose refunds and other changes, set <AgentLevelLink /> to Actions with
      approval.
    </>
  ),
  actions_with_approval:
    "Ask in plain English. The assistant looks things up, and asks you before it moves money or takes anything away.",
};

/** A request from a page (the Support inbox's "Draft a reply"): a new `id` starts a new run. */
export interface AgentRequest {
  id: number;
  text: string;
  /** What the chat shows for it, when `text` is only an id. Never sent to the model. */
  display?: string;
}

/** What staff read when a page request (Draft a reply) did not start a run. */
function refusedText(r: { reason: "busy" | "failed"; message: string }): string {
  return r.reason === "busy"
    ? "The assistant is busy with another request. Wait for it to finish or stop it, then try again."
    : `${r.message} The conversation that was open is unchanged; try again.`;
}

export function AgentPanel({
  model,
  rehearsal = false,
  onUnauthenticated,
  request,
  agentLevel,
}: {
  model?: string;
  /** The scripted provider is answering (no model): said plainly at the top of the column. */
  rehearsal?: boolean;
  onUnauthenticated?: () => void;
  request?: AgentRequest | null;
  /** D18: picks the suggestions. Until it is known the draft_only ones show; they work at both levels. */
  agentLevel?: AgentLevel;
}) {
  const queryClient = useQueryClient();
  const convo = useConversation({ onUnauthenticated });
  const { state } = convo;
  /** Why the last page request did not start a run, if it didn't. */
  const [refused, setRefused] = useState<string | null>(null);
  const handled = useRef(0);
  const startFreshRef = useRef(convo.startFresh);
  startFreshRef.current = convo.startFresh;

  // Each page request starts its own conversation, once. If a run is in progress it isn't started
  // (the staff member is told to finish or stop that run first).
  useEffect(() => {
    if (!request || request.id === handled.current || convo.restoring) return;
    handled.current = request.id;
    setRefused(null);
    void startFreshRef
      .current(request.text, request.display)
      .then((r) => setRefused(r.started ? null : refusedText(r)));
  }, [request, convo.restoring]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const running = state.activeRunId !== null;
  const [earlierOpen, setEarlierOpen] = useState(false);
  const earlierToggle = useRef<HTMLButtonElement>(null);

  // What the latest request is doing, for the page beside this column (agent/activity.ts).
  const activity = latestActivity(state.entries, running, state.starting, refused);
  useEffect(() => {
    setAgentActivity(activity);
  }, [activity.request, activity.running, activity.step, activity.ended, activity.refused]);
  useEffect(() => clearAgentActivity, []);
  // A run starting (from here or from a page) is what the column is for now: the list gets out of its way.
  const busy = running || state.starting;
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (busy && !wasBusy.current) setEarlierOpen(false);
    wasBusy.current = busy;
  }, [busy]);

  // Keep the transcript pinned to the bottom while new content arrives, unless the reader scrolled
  // up. Not while an approval card is waiting: the reader is about to click in it (or is editing a
  // reply), and nothing may move under the pointer. A card is brought into view once, when it
  // arrives, and after that only the reader scrolls until it is decided.
  const shownApprovals = useRef(new Set<string>());
  const wasWaiting = useRef(false);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const waiting = state.entries.filter((e) => e.kind === "approval" && e.decision === "pending");
    if (waiting.length === 0) {
      // Decided: follow the rest of the run again.
      if (wasWaiting.current) stickRef.current = true;
      wasWaiting.current = false;
      // Nothing asked yet: the suggestions are read from their top, not their end.
      if (stickRef.current) el.scrollTop = state.entries.length === 0 ? 0 : el.scrollHeight;
      return;
    }
    wasWaiting.current = true;
    const fresh = waiting.filter((e) => !shownApprovals.current.has(e.key));
    if (fresh.length === 0) return;
    for (const e of fresh) shownApprovals.current.add(e.key);
    // Its top, so the header and summary are read first; a tall card is not scrolled to its end.
    const cards = el.querySelectorAll<HTMLElement>(".approval-card:not(.approval-card-decided), .approval-pointer");
    const card = cards[cards.length - 1];
    if (!card) return;
    const top = card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop;
    el.scrollTop = Math.max(0, Math.min(top - 8, el.scrollHeight));
    stickRef.current = false;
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
          {/* In plain words: an empty column invites a question; a transcript is how it got here. */}
          <h2 className="agent-title">{state.entries.length === 0 ? "Ask the assistant" : "How it got here"}</h2>
          {model || rehearsal ? (
            <p className="agent-model">
              {rehearsal ? (
                <>
                  <Badge tone="warn">Rehearsal mode</Badge>
                  <span>scripted replies, no model</span>
                </>
              ) : null}
              {model ? (
                <span>
                  <span className="sr-only">Model: </span>
                  <code>{model}</code>
                </span>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="agent-head-actions">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={convo.newConversation}
            disabled={running || (state.entries.length === 0 && !state.conversationId)}
          >
            New conversation
          </button>
          {/* A new conversation hides the open one; this is where it, and the others, are found again. */}
          <button
            type="button"
            ref={earlierToggle}
            className="btn btn-ghost btn-small"
            aria-expanded={earlierOpen}
            aria-controls={EARLIER_ID}
            onClick={() => setEarlierOpen((o) => !o)}
          >
            Earlier conversations
          </button>
        </div>
      </header>

      {earlierOpen ? (
        <div className="earlier-anchor">
          <EarlierConversations
            toggle={earlierToggle}
            onClose={(refocus) => {
              setEarlierOpen(false);
              if (refocus) earlierToggle.current?.focus();
            }}
            currentId={state.conversationId}
            blocked={running || state.starting}
            onOpen={(id) => {
              if (!convo.openConversation(id)) return;
              setRefused(null);
              setEarlierOpen(false);
              stickRef.current = true;
              earlierToggle.current?.focus();
            }}
          />
        </div>
      ) : null}

      <div className="agent-scroll" ref={scrollRef} onScroll={onScroll}>
        {convo.restoring ? (
          <p className="state state-loading" role="status">
            <span className="spinner" aria-hidden="true" /> Restoring the conversation…
          </p>
        ) : state.entries.length === 0 ? (
          <Suggestions
            level={agentLevel ?? "draft_only"}
            onPick={(p) => void convo.send(p)}
            disabled={running || state.starting}
          />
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
                    void queryClient.invalidateQueries({ queryKey: ["support"] });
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

      {refused ? (
        <p className="notice notice-error agent-refused" role="alert">
          {refused}
        </p>
      ) : null}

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

/** The latest request and where its run has got to, from the transcript. */
function latestActivity(
  entries: ChatEntry[],
  running: boolean,
  starting: boolean,
  refused: string | null,
): AgentActivity {
  let from = -1;
  for (let i = entries.length - 1; i >= 0 && from < 0; i--) if (entries[i]!.kind === "user") from = i;
  const asked = entries[from];
  const since = from < 0 ? [] : entries.slice(from + 1);
  const steps = since.filter((e) => e.kind === "tool");
  const step = steps[steps.length - 1];
  const finish = since.find((e) => e.kind === "finish");
  return {
    request: asked?.kind === "user" ? asked.text : null,
    running: running || starting,
    // While a request is being started the transcript may still be the previous conversation's:
    // its last step is not this request's.
    step: !starting && step?.kind === "tool" ? stepTitle(step) : null,
    ended: !running && !starting && finish?.kind === "finish" ? finish.status : null,
    refused,
  };
}

function hasOpenBubble(entries: ChatEntry[]) {
  const last = entries[entries.length - 1];
  return (last?.kind === "assistant" && last.streaming) || (last?.kind === "approval" && last.decision === "pending");
}

function Suggestions({
  level,
  onPick,
  disabled,
}: {
  level: AgentLevel;
  onPick: (p: string) => void;
  disabled: boolean;
}) {
  return (
    <div className="suggestions">
      <p className="suggestions-lead">{SUGGESTIONS_LEAD[level]}</p>
      <p className="suggestions-title" id="suggestions-title">
        Try one of these
      </p>
      <ul aria-labelledby="suggestions-title">
        {SUGGESTED_PROMPTS[level].map((p) => (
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
          {entry.display ?? entry.text}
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
      return <PanelApproval entry={entry} focusApproval={focusApproval} onDecided={onDecided} />;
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

type ApprovalEntry = Extract<ChatEntry, { kind: "approval" }>;

/**
 * An approval in the column. When the open page already shows this action as a card (a draft on
 * its support message), the column does not draw the same card a second time beside it: it says
 * the run stopped here and points at the card. Everywhere else, and once decided, it is the card.
 */
function PanelApproval({
  entry,
  focusApproval,
  onDecided,
}: {
  entry: ApprovalEntry;
  focusApproval: boolean;
  onDecided: (actionId: string, decision: "approved" | "declined", ok: boolean | null) => void;
}) {
  const onPage = usePageShows(entry.actionId) && entry.decision === "pending";
  // The full card had the keyboard and was just replaced by this pointer: the card on the page
  // takes the keyboard, so the person is not dropped at the top of the document.
  useEffect(() => {
    if (onPage && focusApproval && (document.activeElement === document.body || document.activeElement === null))
      focusPageCard(entry.actionId);
  }, [onPage, focusApproval, entry.actionId]);

  if (onPage) {
    return (
      <div className="approval-pointer" role="group" aria-label="Waiting for your approval">
        <p className="approval-pointer-title">
          {entry.tool === "reply_to_customer"
            ? "The draft is on the page, waiting for you."
            : "Waiting for you on the page."}
        </p>
        <p className="approval-pointer-summary">{entry.preview.summary}</p>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => focusPageCard(entry.actionId)}>
          {entry.tool === "reply_to_customer" ? "Go to the draft" : "Go to the card"}
        </button>
      </div>
    );
  }
  return (
    <ApprovalCard
      actionId={entry.actionId}
      tool={entry.tool}
      summary={entry.preview.summary}
      details={entry.preview.details}
      decision={entry.decision}
      ok={entry.ok}
      reason={entry.reason}
      result={entry.result}
      error={entry.error ?? null}
      autoFocus={focusApproval}
      onDecided={(decision, res) =>
        onDecided(entry.actionId, decision, res.status === "declined" ? true : res.status === "executed")
      }
    />
  );
}
