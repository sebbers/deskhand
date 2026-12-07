import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "../lib/api";
import { isSameOriginPath, TOUR_VIDEO_LABEL, TOUR_VIDEO_URL } from "../lib/config";
import { SESSION_KEY } from "../lib/session";

/** `tourUrl` is the build's setting (lib/config.ts); tests pass their own. */
export function Landing({ tourUrl = TOUR_VIDEO_URL }: { tourUrl?: string }) {
  const qc = useQueryClient();
  const [tourOpen, setTourOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement>(null);
  const tourButtonRef = useRef<HTMLButtonElement>(null);
  const closedTour = useRef(false);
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

  // Opening moves the keyboard to the player; closing gives it back to the button that opened it.
  useEffect(() => {
    if (tourOpen) videoRef.current?.focus();
    else if (closedTour.current) tourButtonRef.current?.focus();
  }, [tourOpen]);
  const closeTour = () => {
    videoRef.current?.pause?.();
    closedTour.current = true;
    setTourOpen(false);
  };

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
        {/* The tour (lib/config.ts). The shipped video plays here, in the card: nothing is fetched
            until the visitor opens it and presses play. An https address elsewhere is only a link. */}
        {tourUrl && isSameOriginPath(tourUrl) ? (
          <>
            <p className="landing-tour">
              <button
                ref={tourButtonRef}
                type="button"
                className="btn btn-secondary"
                aria-expanded={tourOpen}
                aria-controls="landing-tour-player"
                onClick={() => (tourOpen ? closeTour() : setTourOpen(true))}
              >
                {TOUR_VIDEO_LABEL}
              </button>
            </p>
            {tourOpen ? (
              <section
                id="landing-tour-player"
                className="landing-player"
                aria-label="Tour video"
                // Capture: the player's own controls would otherwise keep the key to themselves.
                onKeyDownCapture={(e) => {
                  if (e.key === "Escape") closeTour();
                }}
              >
                <video
                  ref={videoRef}
                  className="landing-video"
                  controls
                  preload="none"
                  playsInline
                  tabIndex={0}
                  aria-label="Tour of Deskhand, 1 minute 45 seconds, no sound, with captions on screen"
                  src={tourUrl}
                >
                  <a href={tourUrl}>Open the video file</a>
                </video>
                <p className="landing-player-foot">
                  <span>
                    Recorded in rehearsal mode: scripted replies, no model. Not playing?{" "}
                    <a href={tourUrl} target="_blank" rel="noreferrer noopener">
                      Open the video file
                      <span className="sr-only"> (WebM, opens in a new tab)</span>
                    </a>
                  </span>
                  <button type="button" className="btn btn-ghost btn-small" onClick={closeTour}>
                    Close the tour
                  </button>
                </p>
              </section>
            ) : null}
          </>
        ) : tourUrl ? (
          <p className="landing-tour">
            <a href={tourUrl} target="_blank" rel="noreferrer noopener">
              {TOUR_VIDEO_LABEL}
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
