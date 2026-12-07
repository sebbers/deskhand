/**
 * Build-time settings for the web app.
 *
 * The tour on the landing page. The default is the video shipped with the app
 * (apps/web/public/tour.webm, served from the app's own origin), which the page plays in place.
 * To point somewhere else, change the address below (the deployed image is built from this file)
 * or set VITE_TOUR_VIDEO_URL when building the web app: a path on this origin is played in place,
 * an https address is shown as a link that opens in a new tab. Empty shows nothing.
 */
const TOUR_VIDEO_ADDRESS = "/tour.webm";

/**
 * A still from the shipped video (apps/web/public/tour-poster.webp), shown in the player before
 * play so it is not a dark box. Only for the shipped video: another address has no still here.
 */
export const tourPoster = (url: string): string | undefined =>
  url === TOUR_VIDEO_ADDRESS ? "/tour-poster.webp" : undefined;

/** What the shipped video is, said on its button: 1 min 45 s, silent, captioned. */
export const TOUR_VIDEO_LABEL = "Watch the tour (1:45, no sound)";
/** The caption over the player where it is always shown (the landing page). */
export const TOUR_TITLE = "The tour (1:45, no sound)";

const fromEnv: unknown = import.meta.env?.VITE_TOUR_VIDEO_URL;

/**
 * Only an https address or a path on this origin is used; anything else counts as empty. A path
 * starts with one "/" and has no second slash after it ("//host" is another site), no backslash
 * (browsers read "/\\host" the same way) and no whitespace or control characters.
 */
export function safeLink(url: string): string {
  const trimmed = url.trim();
  if (/^https:\/\/[^\s]+$/.test(trimmed)) return trimmed;
  // eslint-disable-next-line no-control-regex
  return /^\/(?!\/)[^\s\\\u0000-\u001f\u007f]*$/.test(trimmed) ? trimmed : "";
}

/** A path on this origin (played in place) rather than an https address (opened as a link). */
export const isSameOriginPath = (url: string) => url.startsWith("/");

export const TOUR_VIDEO_URL: string = safeLink(typeof fromEnv === "string" && fromEnv ? fromEnv : TOUR_VIDEO_ADDRESS);
