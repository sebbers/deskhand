/**
 * A mention of a control in the store strip (the Agent level setting, the Reset store button)
 * that takes the reader to it. The text never says where on the screen the control is: that
 * differs by width (under the page on a wide screen, further down on a phone). Pressing the
 * mention scrolls the control into view and gives it the keyboard. It does nothing else: going to
 * Reset store does not reset anything.
 */
export const AGENT_LEVEL_ID = "agent-level";
export const RESET_STORE_ID = "reset-store";

function goToControl(id: string): void {
  const el = document.getElementById(id);
  if (!el) return;
  el.scrollIntoView?.({ block: "center" });
  el.focus({ preventScroll: true });
}

export const goToAgentLevel = () => goToControl(AGENT_LEVEL_ID);

export function AgentLevelLink() {
  return (
    <button type="button" className="link-btn" onClick={goToAgentLevel}>
      Agent level<span className="sr-only"> (go to the setting)</span>
    </button>
  );
}

export const RESET_STORE_NAME = "Reset store";

export function ResetStoreLink() {
  return (
    <button type="button" className="link-btn" onClick={() => goToControl(RESET_STORE_ID)}>
      {RESET_STORE_NAME}
      <span className="sr-only"> (go to the button)</span>
    </button>
  );
}

/** Text that names Reset store, with each mention made the link to it. */
export function WithResetLink({ text }: { text: string }) {
  const parts = text.split(RESET_STORE_NAME);
  return (
    <>
      {parts.map((part, i) => (
        // The parts of one fixed sentence: their order is their identity.
        <span key={i}>
          {i > 0 ? <ResetStoreLink /> : null}
          {part}
        </span>
      ))}
    </>
  );
}
