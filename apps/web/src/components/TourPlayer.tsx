/**
 * The tour video player: one component for the landing page (always shown in its card) and for
 * the dialog a visitor with a store opens from inside the app (TourDialog). No autoplay and
 * preload="none": the video itself is not fetched until the visitor presses play. It says what the video
 * is in its label (silent, captioned); there is nothing under it. Tests: test/tour.test.tsx, test/about.test.tsx.
 */
import { useEffect, useRef, useState } from "react";
import { tourPoster } from "../lib/config";

/** Where "About this demo" lives: the landing page, for a visitor who already has a store. */
export const ABOUT_PATH = "/about";

/**
 * With `onClose` the player was opened by the visitor (the dialog): it takes the keyboard and
 * Escape closes it (the dialog has the Close button). Without it the player is simply part of the page (the landing
 * page): no Close button, no Escape, and it does not take the keyboard. There its still is not
 * fetched until the player is near the screen (`lazyPoster`): on a phone it is below the fold.
 */
export function TourPlayer({
  url,
  id,
  onClose,
  lazyPoster = false,
}: {
  url: string;
  id?: string;
  onClose?: () => void;
  lazyPoster?: boolean;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  // Opening moves the keyboard to the player.
  useEffect(() => {
    if (onClose) videoRef.current?.focus();
    // Mount only.
  }, []);
  const close = () => {
    videoRef.current?.pause?.();
    onClose?.();
  };
  // Nothing is shown under the video: no note and no link. A browser that cannot play it shows
  // the one line of text inside the element.
  // A video has no loading="lazy" for its poster: set it once the player comes near the viewport.
  const canObserve = typeof IntersectionObserver === "function";
  const [posterOn, setPosterOn] = useState(!lazyPoster || !canObserve);
  useEffect(() => {
    const video = videoRef.current;
    if (posterOn || !video) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) setPosterOn(true);
      },
      { rootMargin: "200px" },
    );
    io.observe(video);
    return () => io.disconnect();
  }, [posterOn]);
  return (
    <section
      id={id}
      className="tour-player"
      aria-label="Tour video"
      // Capture: the player's own controls would otherwise keep the key to themselves.
      onKeyDownCapture={(e) => {
        if (e.key !== "Escape" || !onClose) return;
        e.preventDefault();
        close();
      }}
    >
      <video
        ref={videoRef}
        className="tour-video"
        controls
        preload="none"
        playsInline
        // The still is fetched only once the player is on the page (and, when lazy, near the screen).
        poster={posterOn ? tourPoster(url) : undefined}
        tabIndex={0}
        aria-label="Tour of Deskhand, 1 minute 45 seconds, no sound, with captions on screen"
        src={url}
      >
        Your browser cannot play this video.
      </video>
    </section>
  );
}

/**
 * The same player over the app, for a visitor who is already in a store. A native modal dialog:
 * the browser keeps the keyboard inside it, makes the page behind it inert and closes it on
 * Escape. The app underneath is not unmounted or changed, so a run in progress and a card waiting
 * for approval are exactly as they were when it closes. Focus goes back to whatever opened it.
 */
export function TourDialog({ url, onClose }: { url: string; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  // Read while rendering, before the player inside takes the keyboard: what had focus is what
  // opened this, and it gets focus back.
  const [opener] = useState<Element | null>(() => document.activeElement);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // jsdom (tests) has no showModal; the attribute shows it there.
    if (typeof dialog.showModal === "function") dialog.showModal();
    else dialog.setAttribute("open", "");
    // showModal gives the keyboard to the first control in the dialog, which is Close. The
    // player is what was asked for: Space plays it, and Close is one Shift+Tab away.
    dialog.querySelector("video")?.focus();
    return () => {
      if (dialog.open && typeof dialog.close === "function") dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, [opener]);
  return (
    <dialog
      ref={ref}
      className="tour-dialog"
      aria-labelledby="tour-dialog-title"
      // Escape on a modal dialog fires "cancel": close through our own state, so focus returns.
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      // A click on the dimmed backdrop lands on the dialog element itself.
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="tour-dialog-body">
        <header className="tour-dialog-head">
          <h2 id="tour-dialog-title">The tour</h2>
          <button type="button" className="btn btn-ghost btn-small" onClick={onClose}>
            Close the tour
          </button>
        </header>
        <TourPlayer url={url} onClose={onClose} />
      </div>
    </dialog>
  );
}
