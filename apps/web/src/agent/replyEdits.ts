/**
 * The approver's edits to drafted replies (D15), one text per pending action, shared by every
 * approval card that shows that action. The same reply can be on screen twice (in the agent panel
 * and on the support message page); both cards read and write this one value, so what is typed in
 * one is what the other shows and what either one sends.
 *
 * Kept in memory for the page's lifetime only: a reload goes back to the stored draft.
 * Tests: test/ApprovalCard.test.tsx ("one text for two cards").
 */
import { useCallback, useSyncExternalStore } from "react";

const edits = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function write(actionId: string, text: string | null) {
  if (text === null) edits.delete(actionId);
  else edits.set(actionId, text);
  for (const l of listeners) l();
}

/** The edited text for this action (null: not edited, show the draft) and its setter. */
export function useReplyEdit(actionId: string): [string | null, (text: string | null) => void] {
  const text = useSyncExternalStore(subscribe, () => edits.get(actionId) ?? null);
  const set = useCallback((next: string | null) => write(actionId, next), [actionId]);
  return [text, set];
}

/** Forgets every edit (tests, and a store reset). */
export function clearReplyEdits() {
  edits.clear();
  for (const l of listeners) l();
}
