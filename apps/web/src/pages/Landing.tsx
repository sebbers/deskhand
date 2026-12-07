import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import { api, errorMessage } from "../lib/api";
import { TOUR_VIDEO_URL } from "../lib/config";
import { SESSION_KEY } from "../lib/session";

export function Landing() {
  const qc = useQueryClient();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const start = useMutation({
    mutationFn: api.createDemo,
    onSuccess: async () => {
      try {
        sessionStorage.removeItem("deskhand.conversationId");
      } catch {
        // ignore
      }
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
    },
  });

  useEffect(() => {
    document.title = "Deskhand · Fieldmark Type";
    headingRef.current?.focus();
  }, []);

  return (
    <main className="landing">
      <div className="landing-inner">
        <p className="brand-mark landing-brand">
          <span className="brand-glyph" aria-hidden="true">
            D
          </span>
          Fieldmark Type
        </p>
        <h1 ref={headingRef} tabIndex={-1}>
          Deskhand
        </h1>
        <p className="landing-lead">
          Deskhand is the admin for a small online store, with a support agent built in. Ask it in plain English to look
          up orders, sort out refunds or fix a license, and it asks you before anything moves money or takes something
          away.
        </p>
        <ul className="landing-points" aria-label="What you will see">
          <li className="pill">Drafts replies from your own records</li>
          <li className="pill">Nothing is sent until you approve</li>
          <li className="pill">Every step is on record</li>
        </ul>
        <button
          type="button"
          className="btn btn-primary btn-large"
          onClick={() => start.mutate()}
          disabled={start.isPending}
        >
          {start.isPending ? "Setting up your store…" : "Start a demo store"}
        </button>
        {/* The owner's "two-minute tour" link. Hidden until TOUR_VIDEO_URL is set (lib/config.ts). */}
        {TOUR_VIDEO_URL ? (
          <p className="landing-tour">
            <a href={TOUR_VIDEO_URL} target="_blank" rel="noreferrer noopener">
              Watch the two-minute tour
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        ) : null}
        {start.isError ? (
          <p className="landing-error" role="alert">
            {errorMessage(start.error)}
          </p>
        ) : null}
        <p className="landing-note">
          Each visitor gets their own copy of <em>Fieldmark Type</em>, a fictional type foundry. It expires after 24
          hours. Every customer, order and name in it is invented.
        </p>
      </div>
    </main>
  );
}
