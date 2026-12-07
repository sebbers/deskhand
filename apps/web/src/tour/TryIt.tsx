/**
 * The "Try it" checklist for demo visitors (see steps.ts for what a step is and when it is done).
 *
 * It sits in the page column, above the page: part of the layout, not a layer over it, so it can
 * never cover an approval card, the Send button or the chat box at any width. A new visitor sees
 * all five steps; starting one folds it to the next step only, so the page it opened is in view
 * ("All steps" unfolds it). It scrolls with the page and is never pinned over it. Hide puts it away behind a "Try it" button in the store strip
 * (TryItButton), which brings it back.
 */
import { useEffect, useRef } from "react";
import { doneCount, nextStep, type TourStep } from "./steps";

export function TryIt({
  steps,
  open,
  busy,
  focusOnMount,
  onAct,
  onToggle,
  onHide,
}: {
  steps: TourStep[];
  /** All steps listed, or only the next one. */
  open: boolean;
  /** A step's action is being carried out (the level is being changed). */
  busy: boolean;
  /** True when the visitor just asked for the checklist back: focus goes to its heading. */
  focusOnMount: boolean;
  onAct: (step: TourStep) => void;
  onToggle: (open: boolean) => void;
  onHide: () => void;
}) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (focusOnMount) headingRef.current?.focus();
  }, [focusOnMount]);

  const done = doneCount(steps);
  const next = nextStep(steps);
  return (
    <section className={`tryit${open ? "" : " is-folded"}`} aria-labelledby="tryit-title">
      <header className="tryit-head">
        <h2 id="tryit-title" ref={headingRef} tabIndex={-1}>
          Try it
        </h2>
        <p className="tryit-progress" role="status">
          {done} of {steps.length} done
        </p>
        <progress className="tryit-bar" max={steps.length} value={done} aria-label="Steps done" />
        <span className="tryit-controls">
          <button
            type="button"
            className="btn btn-ghost btn-small"
            aria-expanded={open}
            aria-controls="tryit-steps"
            onClick={() => onToggle(!open)}
          >
            {open ? "Next step only" : "All steps"}
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={onHide}>
            Hide
          </button>
        </span>
      </header>
      {open || !next ? (
        <p className="tryit-lead">
          {next
            ? "Five things to try, about a minute in all. Any order works."
            : "That is the whole loop: the assistant drafts and proposes, a person decides, and everything is on record."}
        </p>
      ) : null}
      <ol className="tryit-steps" id="tryit-steps">
        {steps.map((step, i) => {
          // Folded: only the next step is listed (its number keeps its place in the five).
          if (!open && step !== next) return null;
          const hintId = `tryit-hint-${step.id}`;
          return (
            <li key={step.id} className={`tryit-step${step.done ? " is-done" : ""}${step === next ? " is-next" : ""}`}>
              <span className="tryit-mark" aria-hidden="true">
                {step.done ? "✓" : i + 1}
              </span>
              <div className="tryit-body">
                <p className="tryit-title">
                  {step.title}
                  <span className="sr-only">{step.done ? " (done)" : " (not done yet)"}</span>
                </p>
                <p className="tryit-why">{step.why}</p>
                {/* The hint is always there for a screen reader; sighted visitors see the next step's. */}
                {step.hint ? (
                  <p id={hintId} className={step === next ? "tryit-hint" : "sr-only"}>
                    {step.hint}
                  </p>
                ) : null}
              </div>
              <button
                type="button"
                className={`btn btn-small ${step === next ? "btn-primary" : "btn-secondary"} tryit-go`}
                disabled={busy}
                aria-describedby={step.hint ? hintId : undefined}
                onClick={() => onAct(step)}
              >
                {step.label}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** In the store strip while the checklist is hidden: says how far the visitor got and brings it back. */
export function TryItButton({
  steps,
  focusOnMount,
  onShow,
}: {
  steps: TourStep[];
  focusOnMount: boolean;
  onShow: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusOnMount) ref.current?.focus();
  }, [focusOnMount]);
  return (
    <button ref={ref} type="button" className="btn btn-secondary btn-small tryit-show" onClick={onShow}>
      Try it: {doneCount(steps)} of {steps.length} done
      <span className="sr-only"> (show the checklist)</span>
    </button>
  );
}
