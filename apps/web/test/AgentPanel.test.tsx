import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPanel } from "../src/agent/AgentPanel";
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

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <AgentPanel model="fake-1" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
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

    es.emit({ type: "run_started", runId: "r1", provider: "fake", model: "fake-1", request: "x" }, 1);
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
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();

    es.emit({ type: "approval_resolved", actionId: "a1", decision: "approved", ok: true }, 5);
    es.emit({ type: "tool_finished", callId: "c1", name: "refund_payment", ok: true, durationMs: 1200 }, 6);
    es.emit({ type: "run_finished", status: "finished", turns: 2, usage, costMicros: 2500 }, 7);
    expect(es.readyState).toBe(FakeEventSource.CLOSED);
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
});
