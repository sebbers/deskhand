/**
 * Places a visitor used to get stuck, each with its way out:
 * 1. "New conversation" hid the open one for good: Earlier conversations brings any of them back.
 * 2. A declined or stopped draft vanished from its message: the page says what became of it.
 * 3. On a phone "Draft a reply" worked far below the page: the page itself says what is happening.
 * 4. On a phone a hidden checklist came back only from under the page: there is a button on top.
 * 5. The video's fallback opened a bare file in a new tab: there is no link under the video now.
 * 6. "Agent level, at the bottom left" was wrong on a phone: the setting is named and linked.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryRouter, Outlet, Route, Routes } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearAgentActivity, setAgentActivity, useAgentActivity } from "../src/agent/activity";
import { AgentPanel } from "../src/agent/AgentPanel";
import { CONVERSATION_KEY } from "../src/agent/useConversation";
import { App } from "../src/App";
import { TourPlayer } from "../src/components/TourPlayer";
import type { Session, TourState } from "../src/lib/types";
import { STACKED_QUERY } from "../src/lib/useStacked";
import type { ShellContext } from "../src/pages/Shell";
import { draftRequest, SupportMessagePage } from "../src/pages/Support";
import { tourSteps } from "../src/tour/steps";
import { TryIt } from "../src/tour/TryIt";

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

type Handler = (url: string, init?: RequestInit) => unknown;
function mockApi(routes: Record<string, Handler>) {
  const calls: { key: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
      calls.push({ key, body: init?.body ? JSON.parse(String(init.body)) : null });
      const handler = routes[key];
      if (!handler)
        return new Response(JSON.stringify({ error: { code: "not_found", message: key } }), { status: 404 });
      return new Response(JSON.stringify(handler(url, init)), { status: 200 });
    }),
  );
  return calls;
}
const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  sessionStorage.clear();
  localStorage.clear();
  clearAgentActivity();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("1. earlier conversations in the assistant column", () => {
  const at = "2026-12-06T10:00:00.000Z";
  const run = (id: string, request: string) => ({
    run: { id, status: "finished", startedAt: at, request, requestLabel: null },
    events: [
      { seq: 1, at, type: "run_started", runId: id, provider: "fake", model: "fake-1", request },
      { seq: 2, at, type: "assistant_text", turn: 1, text: `Answer about: ${request}` },
      { seq: 3, at, type: "run_finished", status: "finished", reason: null, turns: 1, usage: {}, costMicros: 0 },
    ],
  });
  const summaries = [
    { id: "c2", title: "Draft a reply to Felix Brandt: “Charged twice?”", startedAt: at, lastActivityAt: at, runs: 1 },
    { id: "c1", title: "Order 1208, what does the customer want?", startedAt: at, lastActivityAt: at, runs: 2 },
  ].map((c) => ({ ...c, active: false }));
  const routes = {
    "GET /api/conversations": () => ({ items: summaries }),
    "GET /api/conversations/c1": () => ({
      id: "c1",
      runs: [{ id: "r1", status: "finished", startedAt: at }],
      messages: [],
    }),
    "GET /api/conversations/c2": () => ({
      id: "c2",
      runs: [{ id: "r2", status: "finished", startedAt: at }],
      messages: [],
    }),
    "GET /api/runs/r1": () => run("r1", "Order 1208, what does the customer want?"),
    "GET /api/runs/r2": () => run("r2", "Draft a reply to support message x."),
    "POST /api/runs": () => ({ runId: "r9", conversationId: "c1" }),
  };
  const panel = () =>
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter>
          <AgentPanel model="fake-1" />
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it("a conversation left with New conversation is listed, opens again, and the next message carries it on", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "c2");
    const calls = mockApi(routes);
    panel();
    expect(await screen.findByText("Answer about: Draft a reply to support message x.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "New conversation" }));
    expect(screen.queryByText(/Answer about/)).not.toBeInTheDocument();
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBeNull();
    // The list is asked for only when it is opened.
    expect(calls.filter((c) => c.key === "GET /api/conversations")).toHaveLength(0);

    const toggle = screen.getByRole("button", { name: "Earlier conversations" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = await screen.findByRole("region", { name: "Earlier conversations" });
    const items = await within(list).findAllByRole("button");
    // Named by the first request as staff read it, with when and how many requests.
    expect(items.map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Draft a reply to Felix Brandt: “Charged twice\?”.*· 1 request$/),
      expect.stringMatching(/^Order 1208, what does the customer want\?.*· 2 requests$/),
    ]);

    await userEvent.click(items[1]!);
    expect(await screen.findByText("Answer about: Order 1208, what does the customer want?")).toBeInTheDocument();
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBe("c1");
    // The list folds away and the keyboard is not dropped.
    expect(screen.queryByRole("region", { name: "Earlier conversations" })).not.toBeInTheDocument();
    expect(toggle).toHaveFocus();

    // Resumable: the next message goes into that conversation, not a new one.
    await userEvent.type(screen.getByRole("textbox"), "And when was it placed?{Enter}");
    await waitFor(() => expect(calls.some((c) => c.key === "POST /api/runs")).toBe(true));
    expect(calls.find((c) => c.key === "POST /api/runs")!.body).toEqual({
      message: "And when was it placed?",
      conversationId: "c1",
    });

    // The open one is marked in the list and is not a button to press again.
    await userEvent.click(toggle);
    const again = await within(await screen.findByRole("region", { name: "Earlier conversations" })).findAllByRole(
      "button",
    );
    expect(again[1]).toHaveAttribute("aria-current", "true");
    expect(again[1]).toHaveTextContent("open now");
  });

  it("while a run is in progress nothing can be opened or started, and the run is left alone", async () => {
    const calls = mockApi(routes);
    panel();
    await userEvent.type(screen.getByRole("textbox"), "Order 1208?{Enter}");
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    es.emit({ type: "run_started", runId: "r9", provider: "fake", model: "fake-1", request: "Order 1208?", at }, 1);

    expect(screen.getByRole("button", { name: "New conversation" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Earlier conversations" }));
    const list = await screen.findByRole("region", { name: "Earlier conversations" });
    expect(await within(list).findByRole("note")).toHaveTextContent(
      "A run is in progress. Wait for it or stop it to open another conversation.",
    );
    for (const b of within(list).getAllByRole("button")) expect(b).toBeDisabled();
    await userEvent.click(within(list).getAllByRole("button")[0]!);
    expect(calls.some((c) => c.key === "GET /api/conversations/c2")).toBe(false);
    expect(es.readyState).toBe(FakeEventSource.OPEN);
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
  });
});

describe("1. the list is a popover that gets out of the way", () => {
  const at = "2026-12-06T10:00:00.000Z";
  const items = [{ id: "c1", title: "Order 1208?", startedAt: at, lastActivityAt: at, runs: 1, active: false }];
  function open(request?: { id: number; text: string }) {
    const calls = mockApi({
      "GET /api/conversations": () => ({ items }),
      "POST /api/runs": () => ({ runId: "r9", conversationId: "c9" }),
    });
    const qc = client();
    const ui = (r?: { id: number; text: string }) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <button type="button">Somewhere else</button>
          <AgentPanel model="fake-1" request={r} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(ui(request));
    return { calls, ask: (r: { id: number; text: string }) => view.rerender(ui(r)) };
  }
  const toggle = () => screen.getByRole("button", { name: "Earlier conversations" });
  const list = () => screen.queryByRole("region", { name: "Earlier conversations" });
  const show = async () => {
    await userEvent.click(toggle());
    await within(screen.getByRole("region", { name: "Earlier conversations" })).findByRole("button");
  };

  it("closes on Escape with focus back on its button, and on pressing the button again", async () => {
    open();
    await show();
    await userEvent.click(within(list()!).getByRole("button", { name: /Order 1208/ }).parentElement!);
    await userEvent.keyboard("{Escape}");
    expect(list()).not.toBeInTheDocument();
    expect(toggle()).toHaveFocus();
    expect(toggle()).toHaveAttribute("aria-expanded", "false");

    await show();
    await userEvent.click(toggle());
    expect(list()).not.toBeInTheDocument();
    expect(toggle()).toHaveFocus();
    // Escape with the list closed is nobody's business here.
    await userEvent.keyboard("{Escape}");
    expect(list()).not.toBeInTheDocument();
  });

  it("closes on a press anywhere outside it, and the keyboard goes where the press went", async () => {
    open();
    await show();
    // A press inside the list (not on an item) leaves it open.
    await userEvent.click(list()!);
    expect(list()).toBeInTheDocument();
    const elsewhere = screen.getByRole("button", { name: "Somewhere else" });
    await userEvent.click(elsewhere);
    expect(list()).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
    // The composer is outside it too.
    await show();
    await userEvent.click(screen.getByRole("textbox"));
    expect(list()).not.toBeInTheDocument();
    expect(screen.getByRole("textbox")).toHaveFocus();
  });

  it("closes when a run starts, from the composer's keyboard or from a page, and stays closed through the run", async () => {
    const page = open();
    await show();
    // A request from a page (Draft a reply): no press in the column at all.
    page.ask({ id: 1, text: "Draft a reply to support message x." });
    await waitFor(() => expect(list()).not.toBeInTheDocument());
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    es.emit({ type: "run_started", runId: "r9", provider: "fake", model: "f", request: "x", at }, 1);
    es.emit({ type: "tool_started", callId: "t", name: "get_order", kind: "read", input: {} }, 2);
    expect(list()).not.toBeInTheDocument();
    // It can still be looked at during a run, on request; the run ending does not reopen or close it.
    await show();
    es.emit({ type: "run_finished", status: "finished", turns: 1, usage: {}, costMicros: 0 }, 3);
    expect(list()).toBeInTheDocument();
  });
});

describe("no text says where Reset store is; the mention goes to the button and resets nothing", () => {
  const base: TourState = {
    done: { drafted: true, sent: true, refused: true, approved: true },
    draftMessage: null,
    pendingReplyMessageId: null,
    pendingActionWaiting: false,
    refuseOrder: null,
    approveOrder: null,
    latestRunId: "r1",
  };
  function checklist(state: TourState, traceOpened: boolean) {
    const reset = vi.fn();
    const calls = mockApi({});
    render(
      <MemoryRouter>
        <TryIt
          steps={tourSteps(state, "draft_only", traceOpened)}
          open
          busy={false}
          focusOnMount={false}
          onAct={() => {}}
          onToggle={() => {}}
          onHide={() => {}}
        />
        <button type="button" id="reset-store" onClick={reset}>
          Reset store
        </button>
      </MemoryRouter>,
    );
    return { reset, calls };
  }

  it("the finished checklist names the button and links to it", async () => {
    const { reset, calls } = checklist(base, true);
    const lead = screen.getByText(/That is the whole loop/).closest("p")!;
    expect(lead).toHaveTextContent("To go through it again from the start, use Reset store (go to the button).");
    expect(lead).not.toHaveTextContent(/bottom|below|above|left|right/i);
    await userEvent.click(within(lead).getByRole("button", { name: /Reset store/ }));
    expect(document.getElementById("reset-store")).toHaveFocus();
    // Going there is not pressing it.
    expect(reset).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("a step with nothing left to act on says so the same way", async () => {
    const { reset } = checklist(
      { ...base, done: { drafted: false, sent: false, refused: false, approved: false } },
      false,
    );
    // The next step's hint is the one on screen (the others are for a screen reader only).
    const hint = document.querySelector<HTMLElement>(".tryit-hint")!;
    expect(hint).toHaveTextContent("Every message has been answered or closed.");
    expect(hint).toHaveTextContent("Reset store (go to the button) gives you a fresh inbox.");
    await userEvent.click(within(hint).getByRole("button", { name: /Reset store/ }));
    expect(document.getElementById("reset-store")).toHaveFocus();
    expect(reset).not.toHaveBeenCalled();
    // Every state's wording, for a reader and for a screen reader: named, never placed.
    for (const state of [base, { ...base, done: { drafted: false, sent: false, refused: false, approved: false } }]) {
      for (const opened of [true, false]) {
        const words = JSON.stringify(tourSteps(state, "actions_with_approval", opened));
        expect(words).not.toMatch(/bottom|at the top|above|below|on the left|on the right/i);
      }
    }
  });
});

const ID = "11111111-2222-4333-8444-555555555555";
const message = {
  id: ID,
  customer: { id: "c-felix", name: "Felix Brandt", email: "felix.brandt@example.com" },
  subject: "Charged twice?",
  body: "My card shows two charges.",
  receivedAt: "2026-12-05T08:15:00.000Z",
  status: "open",
  answeredBy: null,
  answeredAt: null,
  closedBy: null,
  closedAt: null,
  replies: [],
  pendingReplies: [] as unknown[],
};
const pendingDraft = {
  id: "act-1",
  runId: "r1",
  source: "chat",
  tool: "reply_to_customer",
  input: { messageId: ID, body: "Hi Felix," },
  summary: "Send a reply to Felix Brandt",
  details: { messageId: ID, replyBody: "Hi Felix," },
  status: "pending",
  expiresAt: "2026-12-07T00:00:00.000Z",
  createdAt: "2026-12-06T10:00:00.000Z",
  decidedAt: null,
  decidedBy: null,
  result: null,
};

function messagePage(askAgent: ShellContext["askAgent"] = vi.fn()) {
  const qc = client();
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`/support/${ID}`]}>
        <Routes>
          <Route element={<Outlet context={{ askAgent } satisfies ShellContext} />}>
            <Route path="support/:id" element={<SupportMessagePage />} />
            <Route path="runs/:id" element={<p>run trace</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { qc, askAgent };
}

describe("2. a draft that was declined or stopped stays on its message", () => {
  it("says what became of each, keeps the text to read, never calls it sent, and Draft a reply works again", async () => {
    mockApi({
      [`GET /api/support-messages/${ID}`]: () => ({
        ...message,
        unsentDrafts: [
          { id: "a2", runId: "r2", outcome: "stopped", at: "2026-12-06T11:00:00.000Z", draftedBody: "Second text." },
          { id: "a1", runId: "r1", outcome: "declined", at: "2026-12-06T10:00:00.000Z", draftedBody: "First text." },
          { id: "a0", runId: null, outcome: "expired", at: "2026-12-06T09:00:00.000Z", draftedBody: null },
        ],
      }),
    });
    const { askAgent } = messagePage();
    const section = await screen.findByRole("region", { name: "Drafts that were not sent" });
    const lines = within(section).getAllByRole("listitem");
    expect(lines[0]).toHaveTextContent(
      /^The run was stopped before anyone decided on its draft, Dec 6, 2026.*Nothing was sent\./,
    );
    expect(lines[1]).toHaveTextContent(/^A draft was declined, Dec 6, 2026.*Nothing was sent\./);
    expect(lines[2]).toHaveTextContent(/^A draft expired with no decision, Dec 6, 2026.*Nothing was sent\./);
    // Collapsed: the text is there to read on request.
    const first = lines[1]!.querySelector("details")!;
    expect(first.open).toBe(false);
    await userEvent.click(within(lines[1]!).getByText(/A draft was declined/));
    expect(first.open).toBe(true);
    expect(within(lines[1]!).getByText("First text.")).toBeInTheDocument();
    expect(lines[1]).toHaveTextContent("This text was never sent to Felix.");
    expect(within(lines[1]!).getByRole("link", { name: "How the assistant wrote it" })).toHaveAttribute(
      "href",
      "/runs/r1",
    );
    expect(lines[2]).toHaveTextContent("The drafted text was not kept.");
    // Not presented as sent, and no card asking for a decision.
    expect(screen.queryByRole("heading", { name: /Reply sent|Replies sent/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/Needs your approval|Draft waiting/)).not.toBeInTheDocument();

    const draft = screen.getByRole("button", { name: "Draft a reply" });
    expect(draft).toBeEnabled();
    await userEvent.click(draft);
    expect(askAgent).toHaveBeenCalledTimes(1);
  });

  it("a message with no unsent drafts has no such section", async () => {
    mockApi({ [`GET /api/support-messages/${ID}`]: () => message });
    messagePage();
    await screen.findByRole("heading", { name: "Charged twice?" });
    expect(screen.queryByRole("region", { name: "Drafts that were not sent" })).not.toBeInTheDocument();
  });
});

describe("3. Draft a reply says on the page what the assistant is doing", () => {
  const busy = (step: string | null) =>
    act(() => setAgentActivity({ request: draftRequest(ID), running: true, step, ended: null, refused: null }));

  it("shows the current step where the draft will appear, then the draft; the view moves only as far as needed, once", async () => {
    const scrolls: unknown[] = [];
    Element.prototype.scrollIntoView = function (arg?: unknown) {
      scrolls.push(arg);
    };
    let detail: unknown = message;
    mockApi({
      [`GET /api/support-messages/${ID}`]: () => detail,
      "GET /api/runs/r1": () => ({ run: { id: "r1" }, events: [] }),
    });
    const { qc } = messagePage();
    await screen.findByRole("heading", { name: "Charged twice?" });
    // Just reading: nothing is said and nothing scrolls.
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Draft a reply" }));
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("The assistant is reading the message and looking things up…");
    expect(status.closest(".convo")).not.toBeNull(); // in the conversation, where the draft goes
    expect(scrolls).toEqual([{ block: "nearest" }]);

    busy("Reading the message…");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Latest step: Reading the message… The draft will appear here",
    );
    busy("Looked up order 1214");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Latest step: Looked up order 1214. The draft will appear here",
    );
    expect(screen.getByRole("button", { name: "Draft a reply" })).toBeDisabled();
    // Steps arriving do not move the page again.
    expect(scrolls).toHaveLength(1);

    // The draft arrives in the same place.
    detail = { ...message, pendingReplies: [pendingDraft] };
    await act(() => qc.invalidateQueries({ queryKey: ["support"] }));
    expect(await screen.findByRole("heading", { name: /Draft waiting for your approval/ })).toBeInTheDocument();
    expect(screen.queryByText(/looking things up/)).not.toBeInTheDocument();
    expect(scrolls).toHaveLength(1);
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("a visitor who did not ask sees the work too, but the page does not scroll for them", async () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    mockApi({ [`GET /api/support-messages/${ID}`]: () => message });
    messagePage();
    await screen.findByRole("heading", { name: "Charged twice?" });
    busy("Looking up Felix Brandt…");
    expect(screen.getByRole("status")).toHaveTextContent("Looking up Felix Brandt…");
    expect(scroll).not.toHaveBeenCalled();
    // Work for another message is not shown on this one.
    act(() =>
      setAgentActivity({ request: draftRequest("other"), running: true, step: "x", ended: null, refused: null }),
    );
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
  });

  it("says so when the run ends with no draft, or never started, and the button works again", async () => {
    mockApi({ [`GET /api/support-messages/${ID}`]: () => message });
    messagePage();
    await screen.findByRole("heading", { name: "Charged twice?" });
    await userEvent.click(screen.getByRole("button", { name: "Draft a reply" }));
    busy("Reading the message…");
    act(() =>
      setAgentActivity({ request: draftRequest(ID), running: false, step: null, ended: "stopped", refused: null }),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "The assistant stopped before it wrote a draft. Nothing was sent. You can ask again with Draft a reply.",
    );
    expect(screen.getByRole("button", { name: "Draft a reply" })).toBeEnabled();

    // Asked while the assistant was busy with something else: said here, not only far below.
    await userEvent.click(screen.getByRole("button", { name: "Draft a reply" }));
    act(() =>
      setAgentActivity({
        request: "Order 1208?",
        running: true,
        step: null,
        ended: null,
        refused: "The assistant is busy with another request. Wait for it to finish or stop it, then try again.",
      }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent("No draft was started. The assistant is busy with another");
    expect(screen.getByRole("button", { name: "Draft a reply" })).toBeEnabled();
  });
});

describe("4. a hidden checklist on a stacked (phone) layout", () => {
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
  function app(stacked: boolean) {
    if (stacked)
      vi.stubGlobal("matchMedia", (q: string) => ({
        matches: q === STACKED_QUERY,
        media: q,
        addEventListener: () => {},
        removeEventListener: () => {},
      }));
    mockApi({
      "GET /api/session": () => session,
      "GET /api/tour": () => tour,
      "GET /api/settings": () => ({ agentLevel: "draft_only", agentLevels: [] }),
      "GET /api/actions": () => ({ items: [] }),
      "GET /api/support-messages": () => ({ items: [], counts: { open: 0, answered: 0, closed: 0 }, truncated: false }),
      "GET /api/orders": () => ({ items: [], nextCursor: null }),
    });
    render(
      <QueryClientProvider client={client()}>
        <MemoryRouter initialEntries={["/orders"]}>
          <App />
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("comes back from a button at the top of the page as well as from the strip under it", async () => {
    app(true);
    const checklist = await screen.findByRole("region", { name: "Try it" });
    await userEvent.click(within(checklist).getByRole("button", { name: "Hide" }));
    const main = screen.getByRole("main");
    const strip = screen.getByRole("contentinfo", { name: "Store" });
    const top = within(main).getByRole("button", { name: /Try it: 0 of 5 done/ });
    expect(within(strip).getByRole("button", { name: /Try it: 0 of 5 done/ })).toBeInTheDocument();
    // First thing in the page column, before the page's own heading, and it has the keyboard.
    expect(main.firstElementChild).toContainElement(top);
    expect(top).toHaveFocus();
    await userEvent.click(top);
    expect(await screen.findByRole("region", { name: "Try it" })).toBeInTheDocument();
    expect(within(screen.getByRole("main")).queryByRole("button", { name: /Try it: / })).not.toBeInTheDocument();
  });

  it("on a wide layout the strip is beside the page, so there is one button, in the strip", async () => {
    app(false);
    const checklist = await screen.findByRole("region", { name: "Try it" });
    await userEvent.click(within(checklist).getByRole("button", { name: "Hide" }));
    expect(screen.getAllByRole("button", { name: /Try it: 0 of 5 done/ })).toHaveLength(1);
    expect(within(screen.getByRole("main")).queryByRole("button", { name: /Try it: / })).not.toBeInTheDocument();
  });
});

describe("5. nothing sits under the video: no bare-file link to strand a visitor, no download", () => {
  it("the player is the video alone, with one line of plain text for a browser that cannot play it", () => {
    const { container } = render(<TourPlayer url="/tour.webm" onClose={() => {}} />);
    const player = container.querySelector(".tour-player")!;
    expect(player.children).toHaveLength(1);
    expect(player.firstElementChild!.tagName).toBe("VIDEO");
    expect(container.querySelector("a")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.querySelector("video")).toHaveTextContent(/^Your browser cannot play this video\.$/);
    expect(container).not.toHaveTextContent(/Download|Not playing|Recorded in rehearsal mode/);
  });
});

describe("6. nothing says where on the screen the Agent level setting is", () => {
  it("not the checklist, in any state, and not the app's source", () => {
    const state: TourState = {
      done: { drafted: false, sent: false, refused: false, approved: false },
      draftMessage: { id: "m", subject: "s", customerName: "c" },
      pendingReplyMessageId: null,
      pendingActionWaiting: false,
      refuseOrder: 1042,
      approveOrder: 1214,
      latestRunId: null,
    };
    for (const level of ["draft_only", "actions_with_approval"] as const) {
      const words = JSON.stringify(tourSteps(state, level, false));
      expect(words).not.toMatch(/bottom left|bottom-left|lower left|on the left|on the right/i);
    }
    expect(JSON.stringify(tourSteps(state, "draft_only", false))).toContain("the Agent level setting");
    const files = ["agent/AgentPanel.tsx", "agent/ToolStep.tsx", "agent/EarlierConversations.tsx"];
    for (const file of [...files, "tour/steps.ts", "tour/TryIt.tsx", "pages/Runs.tsx"]) {
      const source = readFileSync(join(__dirname, "..", "src", file), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(source, file).not.toMatch(
        /bottom left|at the bottom|bottom of the page|panel on the right|step above|something below/i,
      );
    }
  });
});

describe("3. what the assistant column tells the page", () => {
  it("a request started from a page never borrows the previous conversation's last step", async () => {
    const at = "2026-12-06T10:00:00.000Z";
    sessionStorage.setItem(CONVERSATION_KEY, "c1");
    let release: (v: Response) => void = () => {};
    const started = new Promise<Response>((r) => (release = r));
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
        if (key === "POST /api/runs") return started;
        const body =
          key === "GET /api/conversations/c1"
            ? { id: "c1", runs: [{ id: "r1", status: "finished", startedAt: at }], messages: [] }
            : key === "GET /api/runs/r1"
              ? {
                  run: { id: "r1", status: "finished", startedAt: at },
                  events: [
                    { seq: 1, at, type: "run_started", runId: "r1", provider: "fake", model: "f", request: "Old one" },
                    { seq: 2, at, type: "tool_started", callId: "t", name: "get_order", kind: "read", input: {} },
                    { seq: 3, at, type: "tool_finished", callId: "t", name: "get_order", ok: true, durationMs: 1 },
                    { seq: 4, at, type: "run_finished", status: "finished", turns: 1, usage: {}, costMicros: 0 },
                  ],
                }
              : null;
        return new Response(JSON.stringify(body ?? { error: { code: "not_found", message: key } }), {
          status: body ? 200 : 404,
        });
      }),
    );
    const seen: (string | null)[] = [];
    function Probe() {
      const a = useAgentActivity();
      seen.push(`${a.request} | running=${a.running} | step=${a.step} | ended=${a.ended}`);
      return null;
    }
    const qc = client();
    const ui = (request?: { id: number; text: string }) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AgentPanel model="fake-1" request={request} />
          <Probe />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(ui());
    await screen.findByText("Old one");
    await waitFor(() =>
      expect(seen.at(-1)).toBe("Old one | running=false | step=Looked up the order | ended=finished"),
    );

    view.rerender(ui({ id: 1, text: draftRequest(ID) }));
    // Being started: the old transcript is still shown, and its step and ending are not this request's.
    await waitFor(() => expect(seen.at(-1)).toBe("Old one | running=true | step=null | ended=null"));
    await act(async () => {
      release(new Response(JSON.stringify({ runId: "r2", conversationId: "c2" }), { status: 200 }));
      await started;
    });
    await waitFor(() => expect(seen.at(-1)).toBe(`${draftRequest(ID)} | running=true | step=null | ended=null`));
    const es = FakeEventSource.instances.at(-1)!;
    es.emit({ type: "run_started", runId: "r2", provider: "fake", model: "f", request: draftRequest(ID), at }, 1);
    es.emit({ type: "tool_started", callId: "m", name: "get_support_message", kind: "read", input: {} }, 2);
    expect(seen.at(-1)).toBe(`${draftRequest(ID)} | running=true | step=Reading the message… | ended=null`);
    es.emit({ type: "run_finished", status: "stopped", reason: "aborted", turns: 1, usage: {}, costMicros: 0 }, 3);
    await waitFor(() => expect(seen.at(-1)).toMatch(/running=false \| step=.* \| ended=stopped$/));
  });
});
