/**
 * The way back to the landing page for a visitor who already has a store (/about), the links to
 * it from inside the app, and the tour video in a dialog over the app: it opens and closes, focus
 * returns, nothing is requested before it is opened, and a run waiting on an approval underneath
 * is exactly as it was afterwards.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { App } from "../src/App";
import { tourPoster } from "../src/lib/config";
import type { Session, TourState } from "../src/lib/types";

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  readyState = 1;
  onerror: (() => void) | null = null;
  listeners = new Map<string, ((e: MessageEvent<string>) => void)[]>();
  constructor(readonly url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: (e: MessageEvent<string>) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {
    this.readyState = 2;
  }
  emit(data: { type: string; [k: string]: unknown }, id: number) {
    const msg = new MessageEvent<string>(data.type, { data: JSON.stringify(data), lastEventId: String(id) });
    act(() => {
      for (const fn of this.listeners.get(data.type) ?? []) fn(msg);
    });
  }
}

const session: Session = {
  storeId: "s-1",
  name: "Fieldmark Type",
  expiresAt: "2026-12-08T00:00:00.000Z",
  today: "2026-12-06",
  provider: { name: "fake", model: "fake-1" },
  limits: { runsPerHour: 20, dailySpendCapMicros: 1_000_000 },
  isDemo: true,
};
const tour: TourState = {
  done: { drafted: false, sent: false, refused: false, approved: false },
  draftMessage: { id: "m-felix", subject: "Charged twice?", customerName: "Felix Brandt" },
  pendingReplyMessageId: null,
  pendingActionWaiting: false,
  refuseOrder: 1042,
  approveOrder: 1214,
  latestRunId: null,
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname}</p>;
}

/** The whole app against a fake API. `hasSession` can change: POST /api/demo turns it on. */
function mount(path: string, hasSession: boolean) {
  const calls: string[] = [];
  const state = { session: hasSession };
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
      calls.push(key);
      if (key === "GET /api/session")
        return state.session ? json(session) : json({ error: { code: "unauthenticated", message: "no" } }, 401);
      if (key === "POST /api/demo") {
        state.session = true;
        return json({ storeId: "s-1" });
      }
      if (key === "GET /api/tour") return json(tour);
      if (key === "GET /api/settings") return json({ agentLevel: "draft_only", agentLevels: [] });
      if (key === "GET /api/actions") return json({ items: [] });
      if (key === "GET /api/support-messages")
        return json({ items: [], counts: { open: 0, answered: 0, closed: 0 }, truncated: false });
      if (key === "GET /api/orders") return json({ items: [], nextCursor: null });
      if (key === "POST /api/runs") return json({ runId: "r1", conversationId: "c1" });
      return json({ error: { code: "not_found", message: key } }, 404);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <App />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  const writes = () => calls.filter((c) => !c.startsWith("GET "));
  return { ...view, calls, writes };
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  sessionStorage.clear();
  localStorage.clear();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("/about: the landing page for a visitor who already has a store", () => {
  it("with a store, the main button goes back to it: no second store, nothing reset, the tour still there", async () => {
    const app = mount("/about", true);
    const back = await screen.findByRole("link", { name: "Back to your demo store" });
    expect(back).toHaveAttribute("href", "/support");
    expect(screen.getByRole("heading", { level: 1, name: "Deskhand" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Start a demo store/ })).not.toBeInTheDocument();
    expect(document.title).toBe("About this demo · Deskhand");
    // It is the primary button in looks (classes; the layout is in styles.css under a.btn).
    expect(back).toHaveClass("btn", "btn-primary", "btn-large");
    // The same tour as on the first visit, always shown under the button: nothing to open or close.
    const tour = screen.getByRole("region", { name: "The tour (1:45, no sound)" });
    expect(back.compareDocumentPosition(tour) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Watch the tour|Close the tour/ })).not.toBeInTheDocument();
    expect(app.container.querySelector("video")).toHaveAttribute("src", "/tour.webm");
    expect(app.container.querySelector("video")).toHaveAttribute("preload", "none");
    expect(app.container.querySelector("video")).toHaveAttribute("poster", "/tour-poster.webp");

    await userEvent.click(back);
    expect(await screen.findByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/support");
    // Reading the page and going back wrote nothing: no store was created and none was reset.
    expect(app.writes()).toEqual([]);
  });

  it("without a store it is the landing page as at /: Start creates one store and goes to it", async () => {
    const app = mount("/about", false);
    const start = await screen.findByRole("button", { name: "Start a demo store" });
    expect(screen.queryByRole("link", { name: "Back to your demo store" })).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "The tour (1:45, no sound)" })).toBeInTheDocument();
    expect(document.title).toBe("Deskhand · Fieldmark Type");

    await userEvent.click(start);
    // Not left on /about looking at "Back to your demo store": taken to the store.
    expect(await screen.findByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/support");
    expect(app.writes()).toEqual(["POST /api/demo"]);
  });

  it("/ is unchanged: the landing page without a store, Support with one", async () => {
    const none = mount("/", false);
    expect(await screen.findByRole("button", { name: "Start a demo store" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/");
    none.unmount();
    mount("/", true);
    expect(await screen.findByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/support");
  });
});

describe("the still shown before play", () => {
  it("ships with the app, small, and only for the shipped video", () => {
    const file = join(__dirname, "..", "public", "tour-poster.webp");
    const bytes = readFileSync(file);
    expect(bytes.subarray(0, 4).toString("latin1")).toBe("RIFF");
    expect(bytes.subarray(8, 12).toString("latin1")).toBe("WEBP");
    expect(statSync(file).size).toBeLessThan(60_000);
    expect(tourPoster("/tour.webm")).toBe("/tour-poster.webp");
    // Another video has no still here: no poster rather than the wrong picture.
    expect(tourPoster("https://example.com/other.webm")).toBeUndefined();
    expect(tourPoster("/other.webm")).toBeUndefined();
  });
});

describe("a visitor whose store is gone", () => {
  it("is told why on the landing page, only if this browser had a store; a first-time visitor sees no such note", async () => {
    const first = mount("/", false);
    await screen.findByRole("button", { name: "Start a demo store" });
    expect(screen.queryByText(/earlier demo store is no longer here/)).not.toBeInTheDocument();
    first.unmount();

    // Having a store leaves a flag (and nothing else) in this browser.
    const withStore = mount("/support", true);
    await screen.findByRole("heading", { level: 1, name: "Support" });
    expect(localStorage.getItem("deskhand.hadStore")).toBe("1");
    withStore.unmount();

    mount("/", false);
    const note = await screen.findByText(
      "Your earlier demo store is no longer here: stores are removed after 24 hours. Starting again gives you a fresh one.",
    );
    expect(note).toHaveAttribute("role", "status");
    // Under the button (the button stays first on a short phone), above the tour, and read with the button.
    const startAgain = screen.getByRole("button", { name: "Start a demo store" });
    const tourBelow = screen.getByRole("region", { name: "The tour (1:45, no sound)" });
    expect(startAgain.compareDocumentPosition(note) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(note.compareDocumentPosition(tourBelow) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(startAgain).toHaveAccessibleDescription(note.textContent!);
    // With a store, /about never says it.
    expect(screen.getByRole("button", { name: "Start a demo store" })).toBeInTheDocument();
  });

  it("starting again from an old link goes to Support in the new store, not to a page that is not in it", async () => {
    localStorage.setItem("deskhand.hadStore", "1");
    const app = mount("/support/11111111-2222-4333-8444-555555555555", false);
    await userEvent.click(await screen.findByRole("button", { name: "Start a demo store" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Support" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent(/^\/support$/);
    expect(app.writes()).toEqual(["POST /api/demo"]);
  });
});

describe("getting there from inside the app", () => {
  it("the brand mark in the rail and 'About this demo' in the store strip and the checklist all go to /about", async () => {
    mount("/orders", true);
    const rail = await screen.findByRole("navigation", { name: "Main" });
    const brand = within(rail).getByRole("link", { name: "Deskhand: about this demo (the start page)" });
    expect(brand).toHaveAttribute("href", "/about");
    const strip = screen.getByRole("contentinfo", { name: "Store" });
    expect(within(strip).getByRole("link", { name: "About this demo" })).toHaveAttribute("href", "/about");
    const checklist = await screen.findByRole("region", { name: "Try it" });
    expect(within(checklist).getByRole("link", { name: "About this demo" })).toHaveAttribute("href", "/about");

    await userEvent.click(brand);
    expect(await screen.findByRole("link", { name: "Back to your demo store" })).toBeInTheDocument();
    expect(screen.getByTestId("where")).toHaveTextContent("/about");
  });
});

describe("the tour in a dialog over the app", () => {
  it("opens from the store strip and from the checklist; nothing is requested before; Close and Escape return focus", async () => {
    const app = mount("/orders", true);
    const strip = await screen.findByRole("contentinfo", { name: "Store" });
    const fromStrip = within(strip).getByRole("button", { name: "Watch the tour (1:45, no sound)" });
    expect(fromStrip).toHaveAttribute("aria-haspopup", "dialog");
    // Not on the page, so not fetched, until asked for.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(app.container.querySelector("video, [src='/tour.webm'], [href='/tour.webm']")).toBeNull();
    expect(document.documentElement.innerHTML).not.toContain("tour-poster");

    await userEvent.click(fromStrip);
    const dialog = screen.getByRole("dialog", { name: "The tour" });
    const video = dialog.querySelector("video")!;
    expect(video).toHaveAttribute("src", "/tour.webm");
    expect(video).toHaveAttribute("preload", "none");
    // A still from the video instead of a dark box; like the video, on the page only once opened.
    expect(video).toHaveAttribute("poster", "/tour-poster.webp");
    expect(video).toHaveAttribute("controls");
    expect(video).not.toHaveAttribute("autoplay");
    expect(video).toHaveFocus();
    // Nothing under the video: no note, no link. Close is beside the title.
    expect(dialog.querySelector("a")).toBeNull();
    expect(dialog).not.toHaveTextContent(/Download|Not playing|Recorded in rehearsal mode/);
    expect(dialog.querySelector(".tour-player")!.children).toHaveLength(1);
    // The app is still mounted underneath.
    expect(screen.getByRole("navigation", { name: "Main" })).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole("button", { name: "Close the tour" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fromStrip).toHaveFocus();

    // From the checklist, closed with Escape (the browser's "cancel" on a modal dialog).
    const checklist = await screen.findByRole("region", { name: "Try it" });
    const fromChecklist = within(checklist).getByRole("button", { name: "Watch the tour (1:45, no sound)" });
    await userEvent.click(fromChecklist);
    fireEvent(screen.getByRole("dialog", { name: "The tour" }), new Event("cancel", { cancelable: true }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fromChecklist).toHaveFocus();
    // Escape while the keyboard is in the player closes it too.
    await userEvent.click(fromChecklist);
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(fromChecklist).toHaveFocus();
    // Watching wrote nothing.
    expect(app.writes()).toEqual([]);
  });

  it("uses the browser's modal dialog where there is one (focus kept inside, the page behind inert)", async () => {
    // Like a browser: opening a modal dialog moves focus to its first control (Close).
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute("open", "");
      this.querySelector("button")?.focus();
    });
    const close = vi.fn(function (this: HTMLDialogElement) {
      this.removeAttribute("open");
    });
    Object.assign(HTMLDialogElement.prototype, { showModal, close });
    mount("/orders", true);
    const strip = await screen.findByRole("contentinfo", { name: "Store" });
    await userEvent.click(within(strip).getByRole("button", { name: /Watch the tour/ }));
    expect(showModal).toHaveBeenCalledTimes(1);
    // The keyboard is on the player all the same (Space plays), not on Close.
    expect(screen.getByRole("dialog").querySelector("video")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "Close the tour" }));
    expect(close).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("a run waiting on an approval is untouched by opening and closing it: the card, its edited text and the open stream", async () => {
    const app = mount("/orders", true);
    await userEvent.click(await screen.findByRole("button", { name: /Felix Brandt, who says he was charged twice/ }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    const reply = { summary: "Send a reply to Felix Brandt", details: { replyBody: "Hi Felix,\n\nOn it." } };
    es.emit(
      {
        type: "run_started",
        runId: "r1",
        provider: "fake",
        model: "fake-1",
        request: "x",
        at: "2026-12-06T10:00:00.000Z",
      },
      1,
    );
    es.emit({ type: "tool_started", callId: "c1", name: "reply_to_customer", kind: "guarded", input: {} }, 2);
    es.emit(
      {
        type: "approval_requested",
        actionId: "a1",
        callId: "c1",
        tool: "reply_to_customer",
        input: {},
        preview: reply,
      },
      3,
    );
    const panel = screen.getByRole("complementary", { name: "Support agent" });
    const box = within(panel).getByRole<HTMLTextAreaElement>("textbox", { name: /Reply text/ });
    await userEvent.type(box, " Sorry!");
    const edited = box.value;
    expect(edited).toContain("Sorry!");

    const strip = screen.getByRole("contentinfo", { name: "Store" });
    await userEvent.click(within(strip).getByRole("button", { name: /Watch the tour/ }));
    expect(screen.getByRole("dialog", { name: "The tour" })).toBeInTheDocument();
    // Underneath, while it is open: the same card, still waiting, the run still attached.
    expect(within(panel).getByTestId("approval-state")).toHaveTextContent("Needs your approval");
    expect(es.readyState).toBe(FakeEventSource.OPEN);
    await userEvent.click(screen.getByRole("button", { name: "Close the tour" }));

    expect(FakeEventSource.instances).toHaveLength(1);
    expect(es.readyState).toBe(FakeEventSource.OPEN);
    expect(within(panel).getByTestId("approval-state")).toHaveTextContent("Needs your approval");
    expect(within(panel).getByRole("textbox", { name: /Reply text/ })).toBe(box);
    expect(box).toHaveValue(edited);
    expect(within(panel).getByRole("button", { name: "Send edited reply" })).toBeEnabled();
    expect(within(panel).getByRole("button", { name: "Stop" })).toBeInTheDocument();
    // Nothing was decided, stopped or started by watching: the only write is the run itself.
    expect(app.writes()).toEqual(["POST /api/runs"]);
  });
});
