/**
 * What the assistant is doing right now, for the page beside it. On a phone the assistant column
 * is far below the page, so a page that asked for something ("Draft a reply") says here, where the
 * visitor is looking, that work is under way and which step it is on. In memory only; the
 * assistant column publishes it (AgentPanel) and pages read it. Tests: test/deadEnds.test.tsx.
 */
import { useSyncExternalStore } from "react";

export interface AgentActivity {
  /** The latest request's text as sent to the assistant, or null when nothing was asked. */
  request: string | null;
  /** That request is being started, is running, or is waiting for a person. */
  running: boolean;
  /** The step it is on or last finished, in plain words ("Looking up order 1214…"). */
  step: string | null;
  /** How that request's run ended, once it has. */
  ended: "finished" | "failed" | "stopped" | null;
  /** Why the latest request from a page did not start, when it didn't. */
  refused: string | null;
}

const IDLE: AgentActivity = { request: null, running: false, step: null, ended: null, refused: null };
let current = IDLE;
const listeners = new Set<() => void>();

export function setAgentActivity(next: AgentActivity): void {
  const same = (Object.keys(next) as (keyof AgentActivity)[]).every((k) => next[k] === current[k]);
  if (same) return;
  current = next;
  listeners.forEach((l) => l());
}

export const clearAgentActivity = () => setAgentActivity(IDLE);

export function useAgentActivity(): AgentActivity {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => current,
    () => IDLE,
  );
}
