/**
 * The way back to a conversation after "New conversation" (or after a page started its own): the
 * store's recent conversations, each named by its first request. Opening one shows it in the
 * column as a reload would, and the next message carries it on. While a run is in progress none
 * can be opened, for the same reason a new conversation cannot be started.
 * It lies over the transcript, not above it, and goes away by itself: on Escape, on a press
 * outside it, on its button, when a conversation is opened and when a run starts (AgentPanel).
 */
import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, type RefObject } from "react";
import { ErrorState, Loading } from "../components/States";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";

export const EARLIER_ID = "earlier-conversations";

export function EarlierConversations({
  currentId,
  blocked,
  onOpen,
  onClose,
  toggle,
}: {
  currentId: string | null;
  /** A run is in progress: the list can be read, nothing in it can be opened. */
  blocked: boolean;
  onOpen: (id: string) => void;
  /** Escape, or a press anywhere outside the list and its button. `refocus`: give the button the keyboard. */
  onClose: (refocus: boolean) => void;
  /** The button that opens and closes this: a press on it is its own business, not "outside". */
  toggle: RefObject<HTMLElement | null>;
}) {
  const ref = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      closeRef.current(true);
    };
    const onDown = (e: Event) => {
      const at = e.target as Node | null;
      if (!at || ref.current?.contains(at) || toggle.current?.contains(at)) return;
      // The press goes where it was aimed; the keyboard is not pulled back to the button.
      closeRef.current(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
    };
  }, [toggle]);
  // Under "runs": a run that starts or ends refreshes it with the other run lists.
  const list = useQuery({ queryKey: ["runs", "conversations"], queryFn: api.conversations });
  return (
    <section className="earlier" id={EARLIER_ID} ref={ref} aria-label="Earlier conversations">
      {list.isPending ? (
        <Loading />
      ) : list.isError ? (
        <ErrorState error={list.error} onRetry={() => void list.refetch()} />
      ) : list.data.items.length === 0 ? (
        <p className="muted small">No conversations in this store yet. Ask the assistant something to start one.</p>
      ) : (
        <>
          {blocked ? (
            <p className="muted small" role="note">
              A run is in progress. Wait for it or stop it to open another conversation.
            </p>
          ) : null}
          <ul className="earlier-list">
            {list.data.items.map((c) => {
              const open = c.id === currentId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    className="earlier-item"
                    disabled={blocked || open}
                    aria-current={open ? "true" : undefined}
                    onClick={() => onOpen(c.id)}
                  >
                    <span className="earlier-title">{c.title || "Conversation"}</span>
                    <span className="earlier-meta">
                      {formatDateTime(c.lastActivityAt)} · {c.runs} {c.runs === 1 ? "request" : "requests"}
                      {open ? " · open now" : c.active ? " · waiting for you" : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}
