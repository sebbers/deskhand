/**
 * Whether the Support inbox fits as its own column beside an open message and the assistant.
 * Below 1200 px it does not: the list is shown in the page on /support instead, and an open
 * message has a link back to it. Where matchMedia is missing (tests) the layout is the wide one.
 */
import { useSyncExternalStore } from "react";

export const WIDE_INBOX_QUERY = "(min-width: 1200px)";

const query = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia(WIDE_INBOX_QUERY) : null);

function subscribe(onChange: () => void) {
  const q = query();
  q?.addEventListener("change", onChange);
  return () => q?.removeEventListener("change", onChange);
}

export function useWideInbox(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query()?.matches ?? true,
    () => true,
  );
}
