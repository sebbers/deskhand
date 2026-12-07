/**
 * Build-time settings for the web app.
 *
 * The "Watch the two-minute tour" link on the landing page. It is empty, and while it is empty
 * no link is shown. To fill it in, put the video's https address between the quotes below (the
 * deployed image is built from this file), or set VITE_TOUR_VIDEO_URL when building the web app.
 */
const TOUR_VIDEO_ADDRESS = "";

const fromEnv: unknown = import.meta.env?.VITE_TOUR_VIDEO_URL;

/** Only an https address is used; anything else counts as empty. */
export function safeLink(url: string): string {
  const trimmed = url.trim();
  return /^https:\/\/[^\s]+$/.test(trimmed) ? trimmed : "";
}

export const TOUR_VIDEO_URL: string = safeLink(typeof fromEnv === "string" && fromEnv ? fromEnv : TOUR_VIDEO_ADDRESS);
