import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { api, errorMessage } from "../lib/api";
import { isSameOriginPath, TOUR_TITLE, TOUR_VIDEO_LABEL, TOUR_VIDEO_URL } from "../lib/config";
import { hadStore, SESSION_KEY } from "../lib/session";
import { TourPlayer } from "../components/TourPlayer";

/**
 * The landing page. Without a store it is where a visitor starts one. With one (`hasStore`, at
 * /about) it is the same page to read again and the tour to watch again, and its main button goes
 * back to the store that already exists: it never creates a second one and resets nothing.
 * `tourUrl` is the build's setting (lib/config.ts); tests pass their own.
 */
export function Landing({ tourUrl = TOUR_VIDEO_URL, hasStore = false }: { tourUrl?: string; hasStore?: boolean }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  // A visitor who had a store in this browser and has none now: say why, so the start page is
  // not a puzzle. Read once; starting a store sets it again (App).
  const [returning] = useState(() => !hasStore && hadStore());
  const headingRef = useRef<HTMLHeadingElement>(null);
  const start = useMutation({
    mutationFn: api.createDemo,
    onSuccess: async () => {
      try {
        sessionStorage.removeItem("deskhand.conversationId");
      } catch {
        // ignore
      }
      // Always into the store at Support. Started from /about, the visitor would otherwise stay on
      // this page; started from an old link (a message of a store that has expired), they would
      // land on "not found" in the new one.
      void navigate("/support", { replace: true });
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
    },
  });

  useEffect(() => {
    document.title = hasStore ? "About this demo · Deskhand" : "Deskhand · Fieldmark Type";
    headingRef.current?.focus();
  }, [hasStore]);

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
        {hasStore ? (
          <Link className="btn btn-primary btn-large" to="/support">
            Back to your demo store
          </Link>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-large"
            onClick={() => start.mutate()}
            disabled={start.isPending}
            aria-describedby={returning ? "landing-returning" : undefined}
          >
            {start.isPending ? "Setting up your store…" : "Start a demo store"}
          </button>
        )}
        {/* Under the button, so the button stays first on a short screen; tied to it for a screen
            reader (aria-describedby) and announced on arrival (status). */}
        {returning ? (
          <p className="notice notice-info landing-returning" id="landing-returning" role="status">
            Your earlier demo store is no longer here: stores are removed after 24 hours. Starting again gives you a
            fresh one.
          </p>
        ) : null}
        {start.isError ? (
          <p className="landing-error" role="alert">
            {errorMessage(start.error)}
          </p>
        ) : null}
        {/* The tour (lib/config.ts), always shown under the main button: no button to open or close
            it. The shipped video plays here; only its still is fetched until the visitor presses
            play. An https address elsewhere is only a link (the page's policy allows media from
            this origin only). */}
        {tourUrl && isSameOriginPath(tourUrl) ? (
          <section className="landing-tour" aria-labelledby="landing-tour-title">
            <h2 id="landing-tour-title">{TOUR_TITLE}</h2>
            <TourPlayer url={tourUrl} lazyPoster />
          </section>
        ) : tourUrl ? (
          <p className="landing-tour-link">
            <a href={tourUrl} target="_blank" rel="noreferrer noopener">
              {TOUR_VIDEO_LABEL}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </p>
        ) : null}
        <p className="landing-note">
          Each visitor gets their own copy of <em>Fieldmark Type</em>, a fictional type foundry. It expires after 24
          hours. Every customer, order and name in it is invented.
          {hasStore ? " Yours is still there, as you left it." : ""}
        </p>
      </div>
    </main>
  );
}
