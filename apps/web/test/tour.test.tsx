/**
 * The demo's "Try it" checklist: which step is done, what each button does (in order, out of
 * order, after a reset, and when the thing a step needs is gone), and how it is shown.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { isSameOriginPath, safeLink, TOUR_VIDEO_LABEL, TOUR_VIDEO_URL } from "../src/lib/config";
import type { Session, TourState } from "../src/lib/types";
import { Landing } from "../src/pages/Landing";
import { RunDetailPage } from "../src/pages/RunDetail";
import { Shell } from "../src/pages/Shell";
import { updateTourLocal } from "../src/tour/progress";
import { replyCaret } from "../src/tour/replyCaret";
import { doneCount, nextStep, tourSteps } from "../src/tour/steps";

const fresh: TourState = {
  done: { drafted: false, sent: false, refused: false, approved: false },
  draftMessage: { id: "m-felix", subject: "Charged twice?", customerName: "Felix Brandt" },
  pendingReplyMessageId: null,
  pendingActionWaiting: false,
  refuseOrder: 1042,
  approveOrder: 1214,
  latestRunId: null,
};
const byId = (t: TourState, level: "draft_only" | "actions_with_approval" = "draft_only", trace = false) =>
  Object.fromEntries(tourSteps(t, level, trace).map((s) => [s.id, s]));

const readTraceOpened = (storeId: string) =>
  (JSON.parse(localStorage.getItem(`deskhand.tour.${storeId}`) ?? "{}") as { traceOpened?: boolean }).traceOpened ===
  true;

afterEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("checklist steps", () => {
  it("a fresh store: five steps in order, none done, each with something to do", () => {
    const steps = tourSteps(fresh, "draft_only", false);
    expect(steps.map((s) => s.title)).toEqual([
      "Draft a reply to a customer",
      "Edit it and send it",
      "Ask for a refund and see it refused",
      "Raise the agent level and approve a refund",
      "See everything the agent did",
    ]);
    expect(doneCount(steps)).toBe(0);
    expect(nextStep(steps)?.id).toBe("draft");
    for (const s of steps) {
      expect(s.why.length, s.id).toBeGreaterThan(20);
      expect(s.action.go ?? s.action.ask, s.id).toBeTruthy();
    }
    const s = byId(fresh);
    // D6: the request carries the message id only; the name and subject are for the chat bubble.
    expect(s.draft!.action).toEqual({
      go: "/support/m-felix",
      ask: {
        text: "Draft a reply to support message m-felix.",
        display: "Draft a reply to Felix Brandt: “Charged twice?”",
      },
    });
    expect(s.refuse!.action).toEqual({ ask: { text: "Refund order 1042" } });
    expect(s.approve!.action).toEqual({ setLevel: "actions_with_approval", ask: { text: "Refund order 1214" } });
    expect(s.approve!.label).toContain("Set Actions with approval");
    expect(s.trace!.action).toEqual({ go: "/runs" });
  });

  it("ticks follow the store, in any order", () => {
    const outOfOrder = byId({ ...fresh, done: { ...fresh.done, approved: true }, latestRunId: "r-1" });
    expect(outOfOrder.approve!.done).toBe(true);
    expect(outOfOrder.draft!.done).toBe(false);
    expect(outOfOrder.send!.done).toBe(false);
    expect(outOfOrder.refuse!.done).toBe(false);
    const steps = tourSteps({ ...fresh, done: { ...fresh.done, approved: true } }, "actions_with_approval", true);
    expect(doneCount(steps)).toBe(2);
    expect(nextStep(steps)?.id).toBe("draft");
    const all = tourSteps(
      { ...fresh, done: { drafted: true, sent: true, refused: true, approved: true } },
      "draft_only",
      true,
    );
    expect(doneCount(all)).toBe(5);
    expect(nextStep(all)).toBeNull();
    // Done steps can still be done again.
    expect(all.every((s) => s.action.go ?? s.action.ask)).toBe(true);
  });

  it("a waiting draft: both reply steps open it instead of asking for another", () => {
    const s = byId({ ...fresh, done: { ...fresh.done, drafted: true }, pendingReplyMessageId: "m-felix" });
    expect(s.draft!.action).toEqual({ go: "/support/m-felix", focusReply: true });
    expect(s.send!.action).toEqual({ go: "/support/m-felix", focusReply: true });
    expect(s.send!.label).toBe("Go to the draft");
  });

  it("send before draft: the step asks for a draft first and says so", () => {
    const s = byId(fresh);
    expect(s.send!.action.ask?.text).toBe("Draft a reply to support message m-felix.");
    expect(s.send!.hint).toMatch(/asks for one first/);
  });

  it("the refund steps put the level where they need it, whichever was done first", () => {
    // Step 3 after step 4: the level is still up, so the step lowers it and says so.
    const after = byId({ ...fresh, done: { ...fresh.done, approved: true } }, "actions_with_approval");
    expect(after.refuse!.action).toEqual({ setLevel: "draft_only", ask: { text: "Refund order 1042" } });
    expect(after.refuse!.label).toContain("Set Draft only");
    expect(after.approve!.action).toEqual({ ask: { text: "Refund order 1214" } });
    // A refund already waiting: approve that one instead of proposing another.
    const waiting = byId({ ...fresh, pendingActionWaiting: true }, "actions_with_approval");
    expect(waiting.approve!.action).toEqual({ go: "/approvals" });
  });

  it("nothing dead-ends when what a step needs is gone", () => {
    const s = byId({ ...fresh, draftMessage: null, refuseOrder: null, approveOrder: null });
    expect(s.draft!.action).toEqual({ go: "/support?status=all" });
    expect(s.send!.action).toEqual({ go: "/support?status=all" });
    expect(s.draft!.hint).toMatch(/Reset store/);
    expect(s.refuse!.action).toEqual({ go: "/orders" });
    expect(s.approve!.action).toEqual({ go: "/orders" });
    expect(s.refuse!.hint).toMatch(/Reset store/);
    // Other orders stand in for the seeded ones.
    const other = byId({ ...fresh, refuseOrder: 1219, approveOrder: 1220 });
    expect(other.refuse!.action.ask?.text).toBe("Refund order 1219");
    expect(other.approve!.action.ask?.text).toBe("Refund order 1220");
  });

  it("the trace step opens the latest run once there is one", () => {
    expect(byId({ ...fresh, latestRunId: "r-9" }).trace!.action).toEqual({ go: "/runs/r-9" });
    expect(byId(fresh).trace!.hint).toMatch(/Nothing has run yet/);
  });
});

describe("where the cursor goes in a draft", () => {
  const draft =
    "Hi Felix,\n\nThanks for writing.\n\nWe found order 1214.\nNothing has been changed yet.\n\nFieldmark Type";
  it("at the end of the body, before the signature, so a new sentence does not join the signature line", () => {
    const at = replyCaret(draft);
    expect(draft.slice(0, at)).toMatch(/Nothing has been changed yet\.$/);
    expect(draft.slice(at)).toBe("\n\nFieldmark Type");
    const typed = draft.slice(0, at) + " Sorry for the trouble." + draft.slice(at);
    expect(typed).toContain("Nothing has been changed yet. Sorry for the trouble.\n\nFieldmark Type");
    // A trailing newline after the signature changes nothing.
    expect(replyCaret(draft + "\n")).toBe(at);
  });
  it("at the end when there is no signature line to step over", () => {
    expect(replyCaret("One paragraph only.")).toBe(19);
    const sentenceLast = "Hi,\n\nWe will write again soon.";
    expect(replyCaret(sentenceLast)).toBe(sentenceLast.length);
    const edited = draft + "\n\nP.S. An edit a person added.";
    expect(replyCaret(edited)).toBe(edited.length);
    expect(replyCaret("")).toBe(0);
  });
});

describe("the tour link slot", () => {
  it("accepts an https address or a path on this origin", () => {
    expect(safeLink(" https://example.com/tour ")).toBe("https://example.com/tour");
    expect(safeLink("/tour.webm")).toBe("/tour.webm");
    expect(safeLink("  /media/tour.webm?v=2#t=10 ")).toBe("/media/tour.webm?v=2#t=10");
    expect(safeLink("/")).toBe("/");
    expect(isSameOriginPath("/tour.webm")).toBe(true);
    expect(isSameOriginPath("https://example.com/tour")).toBe(false);
  });

  it("rejects everything else: other schemes, other sites written as paths, and anything with spaces", () => {
    for (const bad of [
      "",
      "  ",
      "javascript:alert(1)",
      "http://example.com/v",
      "//evil.example/tour.webm", // protocol-relative: another site
      "/\\evil.example/tour.webm", // browsers read "/\\" as "//"
      "/tour\\x.webm",
      "\\tour.webm",
      "tour.webm", // relative: depends on the page it is on
      "./tour.webm",
      "../tour.webm",
      "/tour video.webm",
      "/tour\n.webm",
      "/tour\t.webm",
      "/tour\u0000.webm",
      "data:video/webm;base64,AAAA",
      "blob:https://example.com/1",
      "ftp://example.com/tour.webm",
      "https:/example.com/tour",
      "https://",
      "HTTPS://example.com/tour",
    ])
      expect(safeLink(bad), JSON.stringify(bad)).toBe("");
  });

  it("the build's default is the video shipped with the app, labelled with its length and that it is silent", () => {
    expect(TOUR_VIDEO_URL).toBe("/tour.webm");
    expect(TOUR_VIDEO_LABEL).toBe("Watch the tour (1:45, no sound)");
  });
});

const session: Session = {
  storeId: "s-1",
  name: "Fieldmark Type",
  expiresAt: "2026-12-08T00:00:00.000Z",
  today: "2026-12-06",
  provider: { name: "fake", model: "fake-1" },
  limits: { runsPerHour: 20, dailySpendCapMicros: 1_000_000 },
  isDemo: true,
};
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });

function Where() {
  const l = useLocation();
  return <p data-testid="where">{l.pathname + l.search}</p>;
}

function mount(s: Session, tour: TourState, start = "/support", opts: { holdLevel?: Promise<void> } = {}) {
  const calls: { key: string; body: unknown }[] = [];
  let level = "draft_only";
  vi.stubGlobal(
    "EventSource",
    class {
      addEventListener() {}
      close() {}
    },
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      calls.push({ key, body });
      if (key === "GET /api/tour") return json(tour);
      if (key === "GET /api/settings") return json({ agentLevel: level, agentLevels: [] });
      if (key === "POST /api/session/reset") return json({ storeId: "s-new", name: s.name, expiresAt: s.expiresAt });
      if (key === "GET /api/session") return json({ ...s, storeId: "s-new" });
      if (key === "POST /api/settings/agent-level") {
        await opts.holdLevel;
        level = (body as { agentLevel: string }).agentLevel;
        return json({ agentLevel: level });
      }
      if (key === "GET /api/actions") return json({ items: [] });
      if (key === "GET /api/support-messages")
        return json({ items: [], counts: { open: 0, answered: 0, closed: 0 }, truncated: false });
      if (key === "POST /api/runs") return json({ runId: "r-1", conversationId: "c-1" }, 202);
      return json({ error: { code: "not_found", message: key } }, 404);
    }),
  );
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[start]}>
        <Routes>
          <Route element={<Shell session={s} />}>
            <Route path="*" element={<Where />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { calls, view };
}

describe("the checklist in the app frame", () => {
  it("shows progress and the steps for a demo store, with the reason under each", async () => {
    updateTourLocal("s-1", { traceOpened: true });
    updateTourLocal("s-1", { open: true });
    mount(session, { ...fresh, done: { ...fresh.done, drafted: true }, latestRunId: "r-7" });
    const panel = await screen.findByRole("region", { name: "Try it" });
    expect(within(panel).getByRole("status")).toHaveTextContent("2 of 5 done");
    expect(within(panel).getByRole("progressbar", { name: "Steps done" })).toHaveValue(2);
    const items = within(panel).getAllByRole("listitem");
    expect(items).toHaveLength(5);
    expect(items[0]).toHaveTextContent("Draft a reply to a customer (done)");
    expect(items[1]).toHaveTextContent("Edit it and send it (not done yet)");
    expect(items[1]).toHaveTextContent("Nothing reaches a customer without a person.");
    expect(items[4]).toHaveTextContent("(done)");
    // Every step has a button, and its hint is tied to it for a screen reader.
    for (const item of items) expect(within(item).getByRole("button")).toBeEnabled();
    expect(within(items[1]!).getByRole("button")).toHaveAccessibleDescription(/asks for one first/);
  });

  it("is not shown, and not asked for, when the store is not a demo", async () => {
    const { calls } = mount({ ...session, isDemo: false }, fresh);
    await screen.findByRole("combobox", { name: "Agent level" });
    await waitFor(() => expect(calls.some((c) => c.key === "GET /api/settings")).toBe(true));
    expect(screen.queryByRole("region", { name: "Try it" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Try it/ })).not.toBeInTheDocument();
    expect(calls.some((c) => c.key === "GET /api/tour")).toBe(false);
  });

  it("Hide puts it behind a sidebar button that brings it back, with focus following, and the choice survives a reload", async () => {
    const first = mount(session, fresh);
    const panel = await screen.findByRole("region", { name: "Try it" });
    await userEvent.click(within(panel).getByRole("button", { name: "Hide" }));
    expect(screen.queryByRole("region", { name: "Try it" })).not.toBeInTheDocument();
    const show = screen.getByRole("button", { name: /Try it: 0 of 5 done/ });
    expect(show).toHaveFocus();
    first.view.unmount();

    mount(session, fresh);
    const again = await screen.findByRole("button", { name: /Try it: 0 of 5 done/ });
    expect(screen.queryByRole("region", { name: "Try it" })).not.toBeInTheDocument();
    await userEvent.click(again);
    const back = await screen.findByRole("region", { name: "Try it" });
    expect(within(back).getByRole("heading", { name: "Try it" })).toHaveFocus();
  });

  it("a step's button goes to the message and asks for the draft by id", async () => {
    const { calls } = mount(session, fresh, "/orders");
    const panel = await screen.findByRole("region", { name: "Try it" });
    await userEvent.click(within(panel).getByRole("button", { name: "Draft one now" }));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent("/support/m-felix"));
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/runs")).toBeTruthy());
    expect(calls.find((c) => c.key === "POST /api/runs")!.body).toMatchObject({
      message: "Draft a reply to support message m-felix.",
    });
    // The chat shows the readable label, not the id.
    expect(await screen.findByText("Draft a reply to Felix Brandt: “Charged twice?”")).toBeInTheDocument();
  });

  it("lists all five for a new visitor, folds to the next step once one is started, and unfolds on request", async () => {
    mount(session, fresh);
    const panel = await screen.findByRole("region", { name: "Try it" });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(5);
    const fold = within(panel).getByRole("button", { name: "Next step only" });
    expect(fold).toHaveAttribute("aria-expanded", "true");

    await userEvent.click(within(panel).getByRole("button", { name: "Ask to refund order 1042" }));
    await waitFor(() => expect(within(panel).getAllByRole("listitem")).toHaveLength(1));
    // Folded, it shows the first step not done, with its reason and its button.
    const only = within(panel).getByRole("listitem");
    expect(only).toHaveTextContent("Draft a reply to a customer");
    expect(only).toHaveTextContent("so the draft states facts from your own records");
    expect(within(only).getByRole("button", { name: "Draft one now" })).toBeEnabled();
    expect(within(panel).getByRole("status")).toHaveTextContent("0 of 5 done");

    const unfold = within(panel).getByRole("button", { name: "All steps" });
    expect(unfold).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(unfold);
    expect(within(panel).getAllByRole("listitem")).toHaveLength(5);
  });

  it("a returning visitor (something has run) gets it folded", async () => {
    mount(session, { ...fresh, done: { ...fresh.done, refused: true }, latestRunId: "r-3" });
    const panel = await screen.findByRole("region", { name: "Try it" });
    expect(within(panel).getAllByRole("listitem")).toHaveLength(1);
    expect(within(panel).getByRole("status")).toHaveTextContent("1 of 5 done");
  });

  it("the approve step raises the agent level before it asks", async () => {
    const { calls } = mount(session, fresh);
    const panel = await screen.findByRole("region", { name: "Try it" });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Agent level" })).toHaveValue("draft_only"));
    await userEvent.click(
      within(panel).getByRole("button", { name: /Set Actions with approval and ask to refund order 1214/ }),
    );
    await waitFor(() => expect(calls.find((c) => c.key === "POST /api/runs")).toBeTruthy());
    const keys = calls.map((c) => c.key);
    expect(keys.indexOf("POST /api/settings/agent-level")).toBeGreaterThan(-1);
    expect(keys.indexOf("POST /api/settings/agent-level")).toBeLessThan(keys.indexOf("POST /api/runs"));
    expect(calls.find((c) => c.key === "POST /api/settings/agent-level")!.body).toEqual({
      agentLevel: "actions_with_approval",
    });
    expect(calls.find((c) => c.key === "POST /api/runs")!.body).toMatchObject({ message: "Refund order 1214" });
    expect(screen.getByRole("combobox", { name: "Agent level" })).toHaveValue("actions_with_approval");
  });

  const resetStore = async () => {
    await userEvent.click(screen.getByRole("button", { name: "Reset store" }));
    await userEvent.click(screen.getByRole("button", { name: "Reset" }));
  };

  it("Reset store leaves a page that belonged to the old store and goes to Support", async () => {
    const { calls } = mount(session, fresh, "/runs/r-old");
    await screen.findByRole("region", { name: "Try it" });
    expect(screen.getByTestId("where")).toHaveTextContent("/runs/r-old");
    await resetStore();
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/session/reset")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("where")).toHaveTextContent(/^\/support$/));
  });

  it("a step still waiting on the level change when the store is reset is dropped, not asked of the new store", async () => {
    let release: () => void = () => {};
    const holdLevel = new Promise<void>((r) => (release = r));
    const { calls } = mount(session, fresh, "/support", { holdLevel });
    const panel = await screen.findByRole("region", { name: "Try it" });
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Agent level" })).toHaveValue("draft_only"));
    await userEvent.click(
      within(panel).getByRole("button", { name: /Set Actions with approval and ask to refund order 1214/ }),
    );
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/settings/agent-level")).toBe(true));
    await resetStore();
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/session/reset")).toBe(true));
    release();
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Agent level" })).toBeEnabled());
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((c) => c.key === "POST /api/runs")).toBe(false);
  });

  it("another store (after Reset store) starts with nothing remembered in the browser", async () => {
    updateTourLocal("s-1", { traceOpened: true, hidden: true });
    mount({ ...session, storeId: "s-2" }, fresh);
    const panel = await screen.findByRole("region", { name: "Try it" });
    expect(within(panel).getByRole("status")).toHaveTextContent("0 of 5 done");
  });
});

describe("where the checklist's last step and first page come from", () => {
  const serve = (routes: Record<string, unknown>) =>
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) => {
        const body = routes[url.split("?")[0]!];
        return body === undefined ? json({ error: { code: "not_found", message: url } }, 404) : json(body);
      }),
    );
  const run = {
    id: "r-1",
    conversationId: "c-1",
    status: "finished",
    provider: "fake",
    model: "fake-1",
    turns: 1,
    usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 },
    costMicros: 1,
    startedAt: "2026-12-06T10:00:00.000Z",
    finishedAt: "2026-12-06T10:00:01.000Z",
    error: null,
    request: "Order 1042",
    requestLabel: null,
    approvalWaitMs: 0,
  };
  const at = (path: string, ui: React.ReactNode) => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
      </QueryClientProvider>,
    );
  };

  it("opening a run trace ticks the trace step for that store; a trace that is not found does not", async () => {
    serve({ "/api/session": session, "/api/runs/r-1": { run, events: [] } });
    const routes = (
      <Routes>
        <Route path="runs/:runId" element={<RunDetailPage />} />
      </Routes>
    );
    const missing = at("/runs/r-none", routes);
    await screen.findByRole("heading", { name: "Run" });
    expect(tourSteps(fresh, "draft_only", readTraceOpened("s-1")).at(-1)!.done).toBe(false);
    missing.unmount();

    at("/runs/r-1", routes);
    await screen.findByRole("heading", { name: "Run trace" });
    await waitFor(() => expect(readTraceOpened("s-1")).toBe(true));
    expect(readTraceOpened("s-2")).toBe(false);
  });

  it("the landing page shows no tour while none is set", () => {
    serve({});
    at("/", <Landing tourUrl="" />);
    expect(screen.getByRole("button", { name: "Start a demo store" })).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: /The tour/ })).not.toBeInTheDocument();
    expect(document.querySelector("video")).toBeNull();
    expect(screen.queryByRole("link", { name: /Watch the tour/ })).not.toBeInTheDocument();
  });

  it("the landing page always shows the tour under Start: no button opens or closes it, and it does not take the keyboard", async () => {
    serve({});
    const { container } = at("/", <Landing />);
    const start = screen.getByRole("button", { name: "Start a demo store" });
    // There from the start, captioned, below the main button.
    const tour = screen.getByRole("region", { name: "The tour (1:45, no sound)" });
    expect(within(tour).getByRole("heading", { level: 2, name: "The tour (1:45, no sound)" })).toBeInTheDocument();
    expect(start.compareDocumentPosition(tour) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const player = within(tour).getByRole("region", { name: "Tour video" });
    const video = container.querySelector("video")!;
    expect(video).toHaveAttribute("src", "/tour.webm");
    expect(video).toHaveAttribute("controls");
    // The video itself is fetched only on play; the still shows what it is before that.
    expect(video).toHaveAttribute("preload", "none");
    expect(video).not.toHaveAttribute("autoplay");
    expect(video).toHaveAttribute("poster", "/tour-poster.webp");
    expect(video).toHaveAttribute("playsinline");
    expect(video).toHaveAccessibleName(/1 minute 45 seconds, no sound, with captions/);
    // Nothing toggles it: no Watch button, no Close button, and Escape leaves it alone.
    expect(screen.queryByRole("button", { name: /Watch the tour/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Close the tour/ })).not.toBeInTheDocument();
    expect(container.querySelector("[aria-expanded]")).toBeNull();
    video.focus();
    await userEvent.keyboard("{Escape}");
    expect(container.querySelector("video")).toBe(video);
    // Nothing under the video: no note and no link.
    expect(player.children).toHaveLength(1);
    expect(tour.querySelector("a")).toBeNull();
    expect(tour).not.toHaveTextContent(/Download|Not playing|Recorded in rehearsal mode/);
    expect(video).toHaveTextContent("Your browser cannot play this video.");
    expect(start).toBeEnabled();
  });

  it("the page's heading has the keyboard on arrival, not the player", () => {
    serve({});
    at("/", <Landing />);
    expect(screen.getByRole("heading", { level: 1, name: "Deskhand" })).toHaveFocus();
  });

  it("the still is fetched only when the player comes near the screen (on a phone it starts below the fold)", () => {
    serve({});
    let seen: ((entries: { isIntersecting: boolean }[]) => void) | null = null;
    const observed: Element[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(cb: (entries: { isIntersecting: boolean }[]) => void) {
          seen = cb;
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect() {}
      },
    );
    const { container } = at("/", <Landing />);
    const video = container.querySelector("video")!;
    expect(video).not.toHaveAttribute("poster");
    expect(observed).toEqual([video]);
    act(() => seen!([{ isIntersecting: false }]));
    expect(video).not.toHaveAttribute("poster");
    act(() => seen!([{ isIntersecting: true }]));
    expect(video).toHaveAttribute("poster", "/tour-poster.webp");
    expect(video).toHaveAttribute("preload", "none");
    vi.unstubAllGlobals();
  });

  it("an https tour address elsewhere is a link in a new tab, not a player (the page's policy allows media from this origin only)", () => {
    serve({});
    const { container } = at("/", <Landing tourUrl="https://example.com/tour" />);
    const link = screen.getByRole("link", { name: /Watch the tour/ });
    expect(link).toHaveAttribute("href", "https://example.com/tour");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noreferrer noopener");
    expect(container.querySelector("video")).toBeNull();
  });

  it("a visitor with a store lands on Support", async () => {
    serve({
      "/api/session": session,
      "/api/tour": fresh,
      "/api/settings": { agentLevel: "draft_only", agentLevels: [] },
      "/api/actions": { items: [] },
      "/api/support-messages": { items: [], counts: { open: 0, answered: 0, closed: 0 }, truncated: false },
    });
    vi.stubGlobal("EventSource", class {});
    at("/", <App />);
    expect(await screen.findByRole("heading", { name: "Support", level: 1 })).toBeInTheDocument();
    expect(await screen.findByRole("region", { name: "Try it" })).toBeInTheDocument();
  });
});
