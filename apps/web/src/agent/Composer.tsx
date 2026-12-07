/**
 * Message composer. Enter sends, Shift+Enter adds a newline. While a run is active sending is
 * disabled (the draft can still be edited) and a Stop button replaces Send.
 */
import { useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

export interface ComposerProps {
  /** A run is in progress (streaming or waiting for approval). */
  running: boolean;
  /** Sending is not possible right now (message being submitted, store restoring...). */
  disabled?: boolean;
  onSend: (text: string) => Promise<boolean> | boolean;
  onStop?: () => void;
  placeholder?: string;
}

export const MAX_MESSAGE = 4000;

export function Composer({ running, disabled = false, onSend, onStop, placeholder }: ComposerProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();
  const blocked = running || disabled || sending;
  const canSend = !blocked && text.trim().length > 0 && text.length <= MAX_MESSAGE;

  async function submit() {
    if (!canSend) return;
    setSending(true);
    try {
      const ok = await onSend(text.trim());
      if (ok) setText("");
    } finally {
      setSending(false);
      ref.current?.focus();
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    void submit();
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void submit();
  }

  return (
    <form className="composer" onSubmit={onSubmit} aria-label="Message the assistant">
      <label htmlFor={`${hintId}-input`} className="sr-only">
        Message
      </label>
      <textarea
        id={`${hintId}-input`}
        ref={ref}
        className="composer-input"
        value={text}
        rows={3}
        maxLength={MAX_MESSAGE}
        placeholder={placeholder ?? "Ask the assistant about an order, a customer, a refund…"}
        aria-describedby={hintId}
        aria-disabled={blocked || undefined}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-bar">
        <span id={hintId} className="composer-hint">
          {running ? "The assistant is working…" : "Enter to send · Shift+Enter for a new line"}
        </span>
        {running && onStop ? (
          <button type="button" className="btn btn-danger" onClick={onStop}>
            Stop
          </button>
        ) : (
          <button type="submit" className="btn btn-primary" disabled={!canSend}>
            {sending ? "Sending…" : "Send"}
          </button>
        )}
      </div>
    </form>
  );
}
