/**
 * The demo's "Try it" checklist: five things a first-time visitor can do in about a minute, and
 * what each one's button does. Pure logic, no React: tests in test/tour.test.ts.
 *
 * A step is done when the store says so (GET /api/tour reads sent replies, refused calls and
 * approved actions from the rows the product keeps), so ticks survive a reload and don't depend
 * on the order the steps were done in. Opening a trace leaves nothing in the store, so that one
 * step is remembered in the browser, per store (tour/progress.ts). Reset store makes a new store:
 * every step starts again.
 *
 * No step dead-ends: when the thing a step needs is gone (the message was answered, the order
 * was refunded, no run exists yet) its action falls back to something that still works, and
 * `hint` says what will happen.
 */
import type { AgentLevel, TourState } from "../lib/types";

export type TourStepId = "draft" | "send" | "refuse" | "approve" | "trace";

export interface TourAction {
  /** Where to take the visitor first. */
  go?: string;
  /** Set the store's agent level before asking (the button's label says so). */
  setLevel?: AgentLevel;
  /** A request to start in the assistant panel, and what the chat shows for it. */
  ask?: { text: string; display?: string };
  /** Put the cursor in the draft's text box once the page is open. */
  focusReply?: boolean;
}

export interface TourStep {
  id: TourStepId;
  title: string;
  /** Why this matters to someone running a store. One line. */
  why: string;
  done: boolean;
  /** The button's text. */
  label: string;
  /** Shown under the button when it will do something other than the obvious. */
  hint: string | null;
  action: TourAction;
}

/** Same wording as Support.tsx: the request carries the id only (D6), the chat shows the label. */
const draftRequest = (id: string) => `Draft a reply to support message ${id}.`;
const draftLabel = (customerName: string, subject: string) => `Draft a reply to ${customerName}: “${subject}”`;

const WHY: Record<TourStepId, string> = {
  draft:
    "The assistant reads the message and looks up the order before it writes, so the draft states facts from your own records.",
  send: "Nothing reaches a customer without a person. You can change every word first.",
  refuse:
    "At Draft only, the assistant cannot propose anything that moves money. That limit is a setting you control and the app enforces, not a line in a prompt.",
  approve:
    "Even at the higher level it only proposes. The card shows the amount and your policy, and the money moves when you press Approve.",
  trace:
    "Every lookup, proposal and decision is recorded with its cost and time, so you can check afterwards what happened and why.",
};

export function tourSteps(tour: TourState, level: AgentLevel | undefined, traceOpened: boolean): TourStep[] {
  const startDraft: TourAction | null = tour.draftMessage
    ? {
        go: `/support/${tour.draftMessage.id}`,
        ask: {
          text: draftRequest(tour.draftMessage.id),
          display: draftLabel(tour.draftMessage.customerName, tour.draftMessage.subject),
        },
      }
    : null;
  const openDraft: TourAction | null = tour.pendingReplyMessageId
    ? { go: `/support/${tour.pendingReplyMessageId}`, focusReply: true }
    : null;
  const inbox: TourAction = { go: "/support?status=all" };
  // Controls are named, never placed on the screen: where they are depends on the width. The
  // checklist makes "Reset store" a link to the button (TryIt).
  const noMessages = "Every message has been answered or closed. Reset store gives you a fresh inbox.";

  const draft: TourStep = {
    id: "draft",
    title: "Draft a reply to a customer",
    why: WHY.draft,
    done: tour.done.drafted,
    ...(openDraft
      ? { label: "Open the draft", hint: "A draft is already waiting for you.", action: openDraft }
      : startDraft
        ? {
            label: tour.done.drafted ? "Draft another" : "Draft one now",
            hint: `Opens ${tour.draftMessage!.customerName}’s message and asks the assistant for a draft.`,
            action: startDraft,
          }
        : { label: "Open the inbox", hint: noMessages, action: inbox }),
  };

  const send: TourStep = {
    id: "send",
    title: "Edit it and send it",
    why: WHY.send,
    done: tour.done.sent,
    ...(openDraft
      ? {
          label: "Go to the draft",
          hint: "Change the text if you like, then press Send reply.",
          action: openDraft,
        }
      : startDraft
        ? {
            label: tour.done.sent ? "Draft another to send" : "Get a draft to send",
            hint: "No draft is waiting, so this asks for one first.",
            action: startDraft,
          }
        : { label: "Open the inbox", hint: noMessages, action: inbox }),
  };

  const noOrders = "Every order has been refunded in full. Reset store starts again.";
  const refuse: TourStep = {
    id: "refuse",
    title: "Ask for a refund and see it refused",
    why: WHY.refuse,
    done: tour.done.refused,
    ...(tour.refuseOrder === null
      ? { label: "Open orders", hint: noOrders, action: { go: "/orders" } }
      : level === "draft_only"
        ? {
            label: `Ask to refund order ${tour.refuseOrder}`,
            hint: "The agent level is Draft only, so the assistant will say no.",
            action: { ask: { text: `Refund order ${tour.refuseOrder}` } },
          }
        : {
            label: `Set Draft only and ask to refund order ${tour.refuseOrder}`,
            hint: "The agent level is Actions with approval now. This sets it back to Draft only first.",
            action: { setLevel: "draft_only" as const, ask: { text: `Refund order ${tour.refuseOrder}` } },
          }),
  };

  const approve: TourStep = {
    id: "approve",
    title: "Raise the agent level and approve a refund",
    why: WHY.approve,
    done: tour.done.approved,
    ...(tour.pendingActionWaiting
      ? {
          label: "Open the waiting approval",
          hint: "An action is waiting. Press Approve on its card.",
          action: { go: "/approvals" },
        }
      : tour.approveOrder === null
        ? { label: "Open orders", hint: noOrders, action: { go: "/orders" } }
        : level === "actions_with_approval"
          ? {
              label: `Ask to refund order ${tour.approveOrder}`,
              hint: "The assistant will ask you to approve. Press Approve on the card in the panel.",
              action: { ask: { text: `Refund order ${tour.approveOrder}` } },
            }
          : {
              label: `Set Actions with approval and ask to refund order ${tour.approveOrder}`,
              hint: "This changes the Agent level setting, then asks. Press Approve on the card in the panel.",
              action: {
                setLevel: "actions_with_approval" as const,
                ask: { text: `Refund order ${tour.approveOrder}` },
              },
            }),
  };

  const trace: TourStep = {
    id: "trace",
    title: "See everything the agent did",
    why: WHY.trace,
    done: traceOpened,
    ...(tour.latestRunId
      ? { label: "Open the latest run trace", hint: null, action: { go: `/runs/${tour.latestRunId}` } }
      : {
          label: "Open the list of runs",
          hint: "Nothing has run yet. Do any of the other steps and its trace appears here.",
          action: { go: "/runs" },
        }),
  };

  return [draft, send, refuse, approve, trace];
}

export const doneCount = (steps: readonly TourStep[]) => steps.filter((s) => s.done).length;

/** The first step not done yet: the one the collapsed checklist names. */
export const nextStep = (steps: readonly TourStep[]) => steps.find((s) => !s.done) ?? null;
