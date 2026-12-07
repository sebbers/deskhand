/**
 * Which pending actions the open page is already showing as a card (a draft on its support
 * message). The assistant column then points at that card instead of drawing the same card a
 * second time beside it. In memory only; a card registers while it is on the page and pending.
 * Tests: test/AgentPanel.test.tsx.
 */
import { useSyncExternalStore } from "react";

const shown = new Map<string, () => void>();
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** The page shows this action; `focus` moves the keyboard to its card. Returns the undo. */
export function showOnPage(actionId: string, focus: () => void): () => void {
  shown.set(actionId, focus);
  changed();
  return () => {
    if (shown.get(actionId) !== focus) return;
    shown.delete(actionId);
    changed();
  };
}

export function focusPageCard(actionId: string): void {
  shown.get(actionId)?.();
}

export function usePageShows(actionId: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      listeners.add(onChange);
      return () => listeners.delete(onChange);
    },
    () => shown.has(actionId),
    () => false,
  );
}
