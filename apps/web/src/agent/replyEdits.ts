/**
 * The approver's edits to drafted replies (D15), one text per pending action, shared by every
 * approval card that shows that action. The same reply can be on screen twice (in the agent panel
 * and on the support message page); both cards read and write this one value, so what is typed in
 * one is what the other shows and what either one sends.
 *
 * "Reset to the draft" keeps the text it discarded until the approver types again or the action is
 * decided, so one misplaced click can be undone.
 *
 * Kept in memory for the page's lifetime only: a reload goes back to the stored draft.
 * Tests: test/ApprovalCard.test.tsx ("one text for two cards", "reset can be undone").
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";

const edits = new Map<string, string>();
/** The edit a reset threw away, per action, while it can still be brought back. */
const discarded = new Map<string, string>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const notify = () => {
  for (const l of listeners) l();
};

export interface ReplyEdit {
  /** The edited text; null means "as drafted". */
  text: string | null;
  /** Typing: sets the text (null for the draft) and forgets any discarded edit. */
  set: (text: string | null) => void;
  /** Back to the draft, keeping the edit for undo. */
  reset: () => void;
  /** True after a reset, until the approver types again. */
  canUndo: boolean;
  /** Restores the edit the last reset discarded. */
  undo: () => void;
}

export function useReplyEdit(actionId: string): ReplyEdit {
  const text = useSyncExternalStore(subscribe, () => edits.get(actionId) ?? null);
  const canUndo = useSyncExternalStore(subscribe, () => discarded.has(actionId));
  const set = useCallback(
    (next: string | null) => {
      if (next === null) edits.delete(actionId);
      else edits.set(actionId, next);
      discarded.delete(actionId);
      notify();
    },
    [actionId],
  );
  const reset = useCallback(() => {
    const current = edits.get(actionId);
    if (current === undefined) return;
    discarded.set(actionId, current);
    edits.delete(actionId);
    notify();
  }, [actionId]);
  const undo = useCallback(() => {
    const previous = discarded.get(actionId);
    if (previous === undefined) return;
    edits.set(actionId, previous);
    discarded.delete(actionId);
    notify();
  }, [actionId]);
  return useMemo(() => ({ text, set, reset, canUndo, undo }), [text, set, reset, canUndo, undo]);
}

/** Forgets every edit (tests, and a store reset). */
export function clearReplyEdits() {
  edits.clear();
  discarded.clear();
  notify();
}
