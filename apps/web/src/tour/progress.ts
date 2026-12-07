/**
 * What the checklist remembers in the browser, per store: that a run trace was opened (nothing in
 * the store records a page view), and whether the checklist is hidden or folded to its next step. Everything else comes from
 * the store itself (GET /api/tour). A reset makes a new store id, so both start again.
 */
import { useCallback, useSyncExternalStore } from "react";

export interface TourLocal {
  traceOpened: boolean;
  /** Put away behind the "Try it" button in the store strip. */
  hidden: boolean;
  /** All five steps listed (true) or only the next one (false). Null until the visitor or a step decides. */
  open: boolean | null;
}

const EMPTY: TourLocal = { traceOpened: false, hidden: false, open: null };
const key = (storeId: string) => `deskhand.tour.${storeId}`;
const listeners = new Set<() => void>();
/** Parsed values by raw string, so useSyncExternalStore gets a stable object between changes. */
const parsed = new Map<string, TourLocal>();

function read(storeId: string): TourLocal {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(key(storeId));
  } catch {
    // Storage is unavailable (private mode): the checklist still works, it just forgets on reload.
  }
  if (!raw) return EMPTY;
  const hit = parsed.get(raw);
  if (hit) return hit;
  let value = EMPTY;
  try {
    const v = JSON.parse(raw) as Partial<TourLocal> | null;
    value = {
      traceOpened: v?.traceOpened === true,
      hidden: v?.hidden === true,
      open: typeof v?.open === "boolean" ? v.open : null,
    };
  } catch {
    // Not ours or corrupted: start again.
  }
  parsed.set(raw, value);
  return value;
}

export function updateTourLocal(storeId: string, change: Partial<TourLocal>) {
  const next = { ...read(storeId), ...change };
  try {
    localStorage.setItem(key(storeId), JSON.stringify(next));
  } catch {
    // See read().
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useTourLocal(storeId: string): [TourLocal, (change: Partial<TourLocal>) => void] {
  const value = useSyncExternalStore(subscribe, () => read(storeId));
  const update = useCallback((change: Partial<TourLocal>) => updateTourLocal(storeId, change), [storeId]);
  return [value, update];
}
