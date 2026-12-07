/**
 * Whether the layout is the stacked one (800 px and under: rail, page, store strip and assistant
 * one under another). There the store strip is below the whole page, so anything a visitor must
 * be able to reach without scrolling to the end is also offered at the top of the page.
 * Where matchMedia is missing (tests) the layout is the wide one.
 */
import { useSyncExternalStore } from "react";

export const STACKED_QUERY = "(max-width: 800px)";

const query = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(STACKED_QUERY) : null);

function subscribe(onChange: () => void) {
  const q = query();
  q?.addEventListener("change", onChange);
  return () => q?.removeEventListener("change", onChange);
}

export function useStacked(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? false,
    () => false,
  );
}
