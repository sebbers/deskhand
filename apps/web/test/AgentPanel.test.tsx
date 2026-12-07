import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPanel, SUGGESTED_PROMPTS, type AgentRequest } from "../src/agent/AgentPanel";
import { ApprovalCard } from "../src/agent/ApprovalCard";
import type { AgentLevel } from "../src/lib/types";
import { CONVERSATION_KEY } from "../src/agent/useConversation";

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
  emit(data: { type: string; [k: string]: unknown }, id?: number) {
    const msg = new MessageEvent<string>(data.type, {
      data: JSON.stringify(data),
      lastEventId: id === undefined ? "" : String(id),
    });
    act(() => {
      for (const fn of this.listeners.get(data.type) ?? []) fn(msg);
    });
  }
}

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const preview = { summary: "Refund $48.00 to Felix Brandt on order 1214 (visa)", details: { amountCents: 4800 } };

type Route = (url: string, init?: RequestInit) => unknown;
function mockApi(routes: Record<string, Route>) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    const handler = routes[key];
    if (!handler) return new Response(JSON.stringify({ error: { code: "not_found", message: key } }), { status: 404 });
    return new Response(JSON.stringify(handler(url, init)), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function renderPanel(request?: AgentRequest, agentLevel: AgentLevel = "actions_with_approval") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const ui = (r?: AgentRequest) => (
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AgentPanel model="fake-1" request={r} agentLevel={agentLevel} />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const view = render(ui(request));
  return { ...view, ask: (r: AgentRequest) => view.rerender(ui(r)) };
}

beforeEach(() => {
  FakeEventSource.instances = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  sessionStorage.clear();
});
afterEach(() => sessionStorage.clear());

describe("AgentPanel", () => {
  it("streams a run: deltas, a focused approval card, announcement on turn end, footer", async () => {
    const fetchMock = mockApi({
      "POST /api/runs": () => ({ runId: "r1", conversationId: "c1" }),
      "POST /api/actions/a1/approve": () => ({ actionId: "a1", status: "executed" }),
    });
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /Felix Brandt says he was charged twice/ }));

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    expect(es.url).toBe("/api/runs/r1/events");
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]!.body))).toEqual({
      message: "Felix Brandt says he was charged twice — sort it out",
      conversationId: null,
    });
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBe("c1");

    const at = "2026-12-01T10:00:00.000Z";
    es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "x", at }, 1);
    es.emit({ type: "text_delta", text: "Looking at " });
    es.emit({ type: "text_delta", text: "order 1214" });
    expect(screen.getByText("Looking at order 1214")).toBeInTheDocument();
    // One user bubble (the optimistic one), not a second from run_started.
    expect(screen.getAllByText(/charged twice/)).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();

    es.emit({ type: "assistant_text", turn: 1, text: "Looking at order 1214 now." }, 2);
    const live = document.querySelector('[aria-live="polite"][aria-atomic="true"]')!;
    expect(live).toHaveTextContent("Looking at order 1214 now.");

    es.emit({ type: "tool_started", callId: "c1", name: "refund_payment", kind: "guarded", input: {} }, 3);
    es.emit(
      { type: "approval_requested", actionId: "a1", callId: "c1", tool: "refund_payment", input: {}, preview },
      4,
    );
    const heading = screen.getByRole("heading", { name: preview.summary });
    expect(heading).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(fetchMock.mock.calls.some(([u]) => u === "/api/actions/a1/approve")).toBe(true);
    expect(screen.queryByRole("button", { name: "Approve" })).toBeNull();

    es.emit({ type: "approval_resolved", actionId: "a1", decision: "approved", ok: true }, 5);
    es.emit(
      { type: "tool_finished", callId: "c1", name: "refund_payment", ok: true, durationMs: 120, waitMs: 48_300 },
      6,
    );
    es.emit(
      {
        type: "run_finished",
        status: "finished",
        turns: 2,
        usage,
        costMicros: 2500,
        approvalWaitMs: 48_300,
        at: "2026-12-01T10:00:49.500Z",
      },
      7,
    );
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
    // The approver's time is shown apart from the tool's and from the agent's.
    const toolRow = screen.getByText("refund_payment").closest("summary")!;
    expect(toolRow).toHaveTextContent("120 ms + 48.3 s waiting for approval");
    const footer = document.querySelector(".run-meta")!;
    expect(footer).toHaveTextContent("1.2 s working");
    expect(footer).toHaveTextContent("48.3 s waiting for you");
    expect(footer).not.toHaveTextContent(/4[89](\.\d)? s working/);
    expect(screen.getByText("15 tokens")).toBeInTheDocument();
    expect(screen.getByText("$0.0025")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeInTheDocument();
  });

  it("restores the conversation after a reload and resumes the active run after its last seq", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "c1");
    const run = { id: "r1", status: "awaiting_approval", startedAt: "2026-12-01T10:00:00Z" };
    mockApi({
      "GET /api/conversations/c1": () => ({ id: "c1", runs: [run], messages: [] }),
      "GET /api/runs/r1": () => ({
        run,
        events: [
          {
            seq: 1,
            at: run.startedAt,
            type: "run_started",
            runId: "r1",
            provider: "fake",
            model: "fake-1",
            request: "Refund 1214",
          },
          { seq: 2, at: run.startedAt, type: "assistant_text", turn: 1, text: "Refunding the duplicate." },
          {
            seq: 3,
            at: run.startedAt,
            type: "approval_requested",
            actionId: "a1",
            callId: "c1",
            tool: "refund_payment",
            input: {},
            preview,
          },
        ],
      }),
    });
    renderPanel();

    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    expect(FakeEventSource.instances[0]!.url).toBe("/api/runs/r1/events?after=3");
    expect(screen.getByText("Refund 1214")).toBeInTheDocument();
    expect(screen.getByText("Refunding the duplicate.")).toBeInTheDocument();
    const heading = screen.getByRole("heading", { name: preview.summary });
    expect(heading).not.toHaveFocus(); // restored cards don't steal focus on load
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();

    // A replayed event (seq 3) is ignored; the next one applies.
    const es = FakeEventSource.instances[0]!;
    es.emit(
      { type: "approval_requested", actionId: "a1", callId: "c1", tool: "refund_payment", input: {}, preview },
      3,
    );
    expect(screen.getAllByRole("heading", { name: preview.summary })).toHaveLength(1);
    es.emit({ type: "approval_resolved", actionId: "a1", decision: "declined", ok: true }, 4);
    expect(screen.getByText("Declined. Nothing was done.")).toBeInTheDocument();
  });

  it("does not move the transcript while an approval card is waiting, and follows again once it is decided", async () => {
    // jsdom has no layout: give the scroller a height so "pinned to the bottom" is observable.
    const height = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(5000);
    try {
      mockApi({ "POST /api/runs": () => ({ runId: "r1", conversationId: "c1" }) });
      renderPanel();
      await userEvent.type(screen.getByRole("textbox", { name: "Message" }), "Refund 1214{Enter}");
      await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
      const es = FakeEventSource.instances[0]!;
      const scroller = document.querySelector<HTMLElement>(".agent-scroll")!;

      es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "Refund 1214" }, 1);
      scroller.scrollTop = 0;
      es.emit({ type: "assistant_text", turn: 1, text: "Looking." }, 2);
      expect(scroller.scrollTop).toBe(5000); // following the run

      es.emit({ type: "tool_started", callId: "c1", name: "refund_payment", kind: "guarded", input: {} }, 3);
      es.emit(
        { type: "approval_requested", actionId: "a1", callId: "c1", tool: "refund_payment", input: {}, preview },
        4,
      );
      // The reader places the card where they want it...
      scroller.scrollTop = 1234;
      // ...and nothing that arrives while it waits moves it.
      es.emit({ type: "assistant_text", turn: 1, text: "Still here." }, 5);
      es.emit({ type: "tool_started", callId: "c2", name: "get_order", kind: "read", input: {} }, 6);
      expect(scroller.scrollTop).toBe(1234);

      es.emit({ type: "approval_resolved", actionId: "a1", decision: "approved", ok: true }, 7);
      es.emit({ type: "assistant_text", turn: 2, text: "Done." }, 8);
      expect(scroller.scrollTop).toBe(5000); // decided: following again
    } finally {
      height.mockRestore();
    }
  });

  it("explains a 429 spend cap in the panel", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({ error: { code: "spend_cap", message: "Today's model budget for the demo is used up." } }),
            { status: 429 },
          ),
      ),
    );
    renderPanel();
    await userEvent.type(screen.getByRole("textbox", { name: "Message" }), "hello{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Spending limit reached: Today's model budget for the demo is used up.",
    );
    expect(FakeEventSource.instances).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "Message" })).toHaveValue("hello");
  });

  it("drops a stored conversation that no longer exists", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "gone");
    mockApi({});
    renderPanel();
    await screen.findByText("Try one of these");
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBeNull();
  });
  it("a page request (Draft a reply) starts a run in a new conversation; a second one waits while it runs", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "old");
    const fetchMock = mockApi({
      "GET /api/conversations/old": () => ({ id: "old", runs: [], messages: [] }),
      "POST /api/runs": () => ({ runId: "r9", conversationId: "c9" }),
    });
    const { ask } = renderPanel();
    await waitFor(() => expect(screen.queryByText(/Restoring/)).toBeNull());
    ask({
      id: 1,
      text: "Draft a reply to support message m-1.",
      display: "Draft a reply to Ada Park: \u201cRefund\u201d",
    });
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const start = fetchMock.mock.calls.find(([u, init]) => u === "/api/runs" && init?.method === "POST")!;
    // Not the restored conversation: each draft starts its own.
    expect(JSON.parse(String(start[1]!.body))).toEqual({
      message: "Draft a reply to support message m-1.",
      conversationId: null,
    });
    // The bubble shows the readable title; the id-only request is what was sent (above).
    expect(screen.getByText("Draft a reply to Ada Park: \u201cRefund\u201d")).toBeInTheDocument();
    expect(screen.queryByText("Draft a reply to support message m-1.")).toBeNull();
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBe("c9");

    // A reply draft arrives as an approval card with the editable text.
    const es = FakeEventSource.instances[0]!;
    es.emit({ type: "run_started", runId: "r9", provider: "fake", model: "fake-1", request: "x" }, 1);
    es.emit(
      {
        type: "approval_requested",
        actionId: "a9",
        callId: "c1",
        tool: "reply_to_customer",
        input: {},
        preview: { summary: "Send a reply to Ada Park", details: { messageId: "m-1", replyBody: "Hi Ada" } },
      },
      2,
    );
    expect(screen.getByRole("textbox", { name: /Reply text/ })).toHaveValue("Hi Ada");

    // The same request id again does nothing; a new one while the run is active is refused, visibly.
    ask({ id: 1, text: "Draft a reply to support message m-1." });
    ask({ id: 2, text: "Draft a reply to support message m-2." });
    expect(await screen.findByRole("alert")).toHaveTextContent("busy with another request");
    expect(fetchMock.mock.calls.filter(([u, init]) => u === "/api/runs" && init?.method === "POST")).toHaveLength(1);
  });
  const finishedRun = { id: "r1", status: "finished", startedAt: "2026-12-01T10:00:00Z" };
  const restoredEvents = (extra: Record<string, unknown>[] = []) => [
    {
      seq: 1,
      at: finishedRun.startedAt,
      type: "run_started",
      runId: "r1",
      provider: "fake",
      model: "fake-1",
      request: "Earlier question",
    },
    ...extra.map((e, i) => ({ seq: i + 2, at: finishedRun.startedAt, ...e })),
    {
      seq: extra.length + 2,
      at: finishedRun.startedAt,
      type: "run_finished",
      status: "finished",
      turns: 1,
      usage,
      costMicros: 100,
    },
  ];

  it("a Draft a reply that fails to start says why and keeps the current conversation", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "c1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
        if (key === "GET /api/conversations/c1")
          return new Response(JSON.stringify({ id: "c1", runs: [finishedRun], messages: [] }));
        if (key === "GET /api/runs/r1")
          return new Response(JSON.stringify({ run: finishedRun, events: restoredEvents() }));
        if (key === "POST /api/runs")
          return new Response(
            JSON.stringify({ error: { code: "spend_cap", message: "Today's model budget for the demo is used up." } }),
            { status: 429 },
          );
        return new Response(JSON.stringify({ error: { code: "not_found", message: key } }), { status: 404 });
      }),
    );
    const { ask } = renderPanel();
    expect(await screen.findByText("Earlier question")).toBeInTheDocument();
    ask({ id: 1, text: "Draft a reply to support message m-1." });
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Spending limit reached: Today's model budget for the demo is used up.");
    expect(alert).not.toHaveTextContent("busy");
    // The conversation that was open is still there, and still the stored one.
    expect(screen.getByText("Earlier question")).toBeInTheDocument();
    expect(sessionStorage.getItem(CONVERSATION_KEY)).toBe("c1");
    expect(screen.queryByText("Draft a reply to support message m-1.")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message" })).toBeEnabled();
  });

  it("after a reload, a reply sent with edits shows the sent text, not the draft", async () => {
    sessionStorage.setItem(CONVERSATION_KEY, "c1");
    mockApi({
      "GET /api/conversations/c1": () => ({ id: "c1", runs: [finishedRun], messages: [] }),
      "GET /api/runs/r1": () => ({
        run: finishedRun,
        events: restoredEvents([
          {
            type: "approval_requested",
            actionId: "a1",
            callId: "c1",
            tool: "reply_to_customer",
            input: {},
            preview: {
              summary: "Send a reply to Ada Park",
              details: { messageId: "m-1", replyBody: "Hi Ada, the draft." },
            },
          },
          {
            type: "approval_resolved",
            actionId: "a1",
            decision: "approved",
            ok: true,
            result: { sentBody: "Hi Ada, what staff sent.", edited: true },
          },
        ]),
      }),
    });
    renderPanel();
    const box = await screen.findByRole("textbox", { name: "Reply text" });
    expect(box).toHaveValue("Hi Ada, what staff sent.");
    expect(screen.getByText("Edited")).toBeInTheDocument();
    expect(screen.queryByText("As drafted by the assistant.")).toBeNull();
    expect(screen.getByText("Sent with your edits.")).toBeInTheDocument();
  });

  it("D18: suggestions fit the agent level, and a refused call tells staff how to raise it", async () => {
    mockApi({ "POST /api/runs": () => ({ runId: "r1", conversationId: "c1" }) });
    renderPanel(undefined, "draft_only");
    // At draft_only: reply drafts and lookups only, and the lead says where the level is changed.
    for (const p of SUGGESTED_PROMPTS.draft_only) expect(screen.getByRole("button", { name: p })).toBeInTheDocument();
    expect(SUGGESTED_PROMPTS.draft_only.join(" ")).not.toMatch(/\b(refund|cancel|give him)\b/i);
    expect(screen.queryByRole("button", { name: /Refund order 1042/ })).toBeNull();
    // The setting is named and linked, never placed on the screen (it is elsewhere on a phone).
    const lead = screen.getByText(/To let it propose refunds and other changes/);
    expect(lead).toHaveTextContent("set Agent level (go to the setting) to Actions with approval.");
    expect(lead).not.toHaveTextContent(/bottom|left|right/i);

    await userEvent.click(screen.getByRole("button", { name: /Order 1208/ }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "x" }, 1);
    es.emit({ type: "tool_started", callId: "c1", name: "refund_payment", kind: "guarded", input: {} }, 2);
    es.emit(
      {
        type: "tool_finished",
        callId: "c1",
        name: "refund_payment",
        ok: false,
        durationMs: 2,
        error: { code: "agent_level", message: "Not allowed at this store's agent level (draft_only)" },
      },
      3,
    );
    // Visible without opening the step: what didn't happen and which control allows it.
    const hint = screen.getByText(/refund payment is off at this store's agent level/);
    expect(hint.closest("details")).toBeNull();
    expect(hint.closest("p")).toHaveTextContent("Nothing was changed.");
    expect(hint.closest("p")).toHaveTextContent("set Agent level (go to the setting) to Actions with approval");
    expect(hint.closest("p")).not.toHaveTextContent(/bottom|left|right/i);
    // Pressing the mention takes the keyboard to the control, wherever it is at this width.
    const control = document.createElement("select");
    control.id = "agent-level";
    document.body.append(control);
    await userEvent.click(within(hint.closest("p")!).getByRole("button", { name: /Agent level/ }));
    expect(control).toHaveFocus();
    control.remove();
  });

  it("is titled in plain words, and a step is a plain line with the tool's name and timing under it", async () => {
    mockApi({ "POST /api/runs": () => ({ runId: "r1", conversationId: "c1" }) });
    renderPanel();
    // Nothing asked yet: the column invites a question.
    expect(screen.getByRole("heading", { level: 2, name: "Ask the assistant" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Felix Brandt says he was charged twice/ }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    const at = "2026-12-01T10:00:00.000Z";
    es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "x", at }, 1);
    expect(screen.getByRole("heading", { level: 2, name: "How it got here" })).toBeInTheDocument();

    es.emit({ type: "tool_started", callId: "t1", name: "get_order", kind: "read", input: { orderNumber: 1214 } }, 2);
    expect(screen.getByText("Looking up order 1214…")).toBeInTheDocument();
    es.emit(
      {
        type: "tool_finished",
        callId: "t1",
        name: "get_order",
        ok: true,
        durationMs: 12,
        result: { number: 1214, totalCents: 4800, paidTotalCents: 9600, duplicateCharge: true, payments: [{}, {}] },
      },
      3,
    );
    const line = screen.getByText("Looked up order 1214");
    const step = line.closest("details")!;
    expect(line).toHaveClass("tool-name");
    // Secondary, and still there: what it found, the tool's own name, its kind and its time.
    const sub = step.querySelector(".tool-sub")!;
    expect(sub).toHaveTextContent("2 payments, $96.00 paid for a $48.00 order");
    expect(within(step).getByText("get_order").tagName).toBe("CODE");
    expect(sub).toHaveTextContent("read");
    expect(sub).toHaveTextContent("12 ms");
    // Input and result are still one click away.
    expect(step).not.toHaveAttribute("open");
    await userEvent.click(line);
    expect(step).toHaveAttribute("open");
    expect(within(step).getByText("Input")).toBeInTheDocument();
    expect(within(step).getByText("Result")).toBeInTheDocument();
  });

  it("does not draw a second card beside one the page already shows: it points at it, and draws it once the page lets go", async () => {
    mockApi({ "POST /api/runs": () => ({ runId: "r1", conversationId: "c1" }) });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const reply = { summary: "Send a reply to Felix Brandt", details: { replyBody: "Hi Felix,\n\nOn it." } };
    const ui = (pageShowsCard: boolean) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <main>
            {pageShowsCard ? (
              <ApprovalCard actionId="a1" tool="reply_to_customer" {...reply} decision="pending" onPage />
            ) : null}
          </main>
          <AgentPanel model="fake-1" agentLevel="draft_only" />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(ui(false));
    await userEvent.click(screen.getByRole("button", { name: /Felix Brandt, who says he was charged twice/ }));
    await waitFor(() => expect(FakeEventSource.instances).toHaveLength(1));
    const es = FakeEventSource.instances[0]!;
    const at = "2026-12-01T10:00:00.000Z";
    es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "x", at }, 1);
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
    // Only the panel knows about it so far: the card is there, with the keyboard.
    expect(within(panel).getByRole("button", { name: "Send reply" })).toBeInTheDocument();
    expect(within(panel).getByRole("heading", { name: reply.summary })).toHaveFocus();

    // The page now shows the same draft on its message.
    view.rerender(ui(true));
    const page = screen.getByRole("main");
    await waitFor(() => expect(within(panel).queryByRole("button", { name: "Send reply" })).toBeNull());
    expect(screen.getAllByTestId("approval-card")).toHaveLength(1);
    const pointer = within(panel).getByRole("group", { name: "Waiting for your approval" });
    expect(pointer).toHaveTextContent("The draft is on the page, waiting for you.");
    expect(pointer).toHaveTextContent(reply.summary);
    // The keyboard followed the card to the page, and the pointer's button brings it back there.
    const pageHeading = within(page).getByRole("heading", { name: reply.summary });
    expect(pageHeading).toHaveFocus();
    await userEvent.click(within(panel).getByRole("textbox", { name: "Message" }));
    await userEvent.click(within(pointer).getByRole("button", { name: "Go to the draft" }));
    expect(pageHeading).toHaveFocus();

    // Leaving the message: the card is in the panel again, still pending.
    view.rerender(ui(false));
    expect(await within(panel).findByRole("button", { name: "Send reply" })).toBeEnabled();
    expect(within(panel).queryByRole("group", { name: "Waiting for your approval" })).toBeNull();
  });

  it("says Rehearsal mode at the top of the column when the scripted provider answers, and not otherwise", () => {
    mockApi({});
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const panel = (rehearsal: boolean) => (
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <AgentPanel model="fake-1" rehearsal={rehearsal} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(panel(true));
    const head = screen.getByRole("heading", { level: 2, name: "Ask the assistant" }).parentElement!;
    expect(within(head).getByText("Rehearsal mode")).toHaveClass("badge");
    expect(head).toHaveTextContent("scripted replies, no model");
    expect(head).toHaveTextContent("fake-1");
    view.rerender(panel(false));
    expect(screen.queryByText("Rehearsal mode")).not.toBeInTheDocument();
  });

  it("D18: at actions_with_approval the action suggestions are offered", () => {
    mockApi({});
    renderPanel(undefined, "actions_with_approval");
    for (const p of SUGGESTED_PROMPTS.actions_with_approval)
      expect(screen.getByRole("button", { name: p })).toBeInTheDocument();
    expect(screen.queryByText(/Draft only/)).toBeNull();
  });
});
