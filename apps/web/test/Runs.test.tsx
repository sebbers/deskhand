/**
 * The Runs list and the trace page: a run is named so a person can read it (customer and subject
 * for a Draft-a-reply run, not a message id), and the agent's working time is shown apart from
 * the time a person spent deciding.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DuplicateChargeBadge } from "../src/components/Badge";
import { ApprovalsPage } from "../src/pages/Approvals";
import { NotFound } from "../src/pages/NotFound";
import { RunDetailPage } from "../src/pages/RunDetail";
import { RunsPage } from "../src/pages/Runs";

const usage = { inputTokens: 400, outputTokens: 80, cacheReadTokens: 0, cacheWriteTokens: 0 };
const MESSAGE = "8f5d2c0e-1b7a-4c3e-9f10-2a6b7c8d9e0f";
const request = `Draft a reply to support message ${MESSAGE}.`;
const label = "Draft a reply to Felix Brandt: \u201cCharged twice?\u201d";

const draft = {
  id: "r-draft",
  conversationId: "c1",
  status: "finished",
  provider: "fake",
  model: "fake-1",
  turns: 5,
  usage,
  costMicros: 0,
  startedAt: "2026-12-06T10:00:00.000Z",
  finishedAt: "2026-12-06T10:00:49.500Z",
  error: null,
  request,
  requestLabel: label,
  approvalWaitMs: 48_300,
};
const lookup = {
  ...draft,
  id: "r-lookup",
  startedAt: "2026-12-06T09:00:00.000Z",
  finishedAt: "2026-12-06T09:00:00.900Z",
  request: "Order 1208 — what does the customer want?",
  requestLabel: null,
  approvalWaitMs: 0,
};

function serve(routes: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string) => {
      const body = routes[url.split("?")[0]!];
      return new Response(JSON.stringify(body ?? { error: { code: "not_found", message: url } }), {
        status: body ? 200 : 404,
      });
    }),
  );
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="runs" element={<RunsPage />} />
          <Route path="runs/:runId" element={<RunDetailPage />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("Runs page", () => {
  it("names a draft run by customer and subject, and shows working time apart from the approval wait", async () => {
    serve({ "/api/runs": { items: [draft, lookup] } });
    renderAt("/runs");
    const link = await screen.findByRole("link", { name: label });
    expect(link).toHaveAttribute("href", "/runs/r-draft");
    expect(screen.queryByText(new RegExp(MESSAGE))).toBeNull();
    const row = within(link.closest("tr")!);
    // 49.5 s start to finish, 48.3 s of it a person deciding.
    expect(row.getByText("1.2 s")).toBeInTheDocument();
    expect(row.getByText("+ 48.3 s approval")).toBeInTheDocument();
    expect(row.queryByText("49.5 s")).toBeNull();

    const plain = within(screen.getByRole("link", { name: lookup.request }).closest("tr")!);
    expect(plain.getByText("900 ms")).toBeInTheDocument();
    expect(plain.queryByText(/approval/)).toBeNull();
    expect(screen.getByRole("columnheader", { name: "Agent time" })).toBeInTheDocument();
  });
});

describe("Run trace page", () => {
  it("shows the readable title with the id-only request under it, and the wait apart from the work", async () => {
    const at = draft.startedAt;
    serve({
      "/api/runs/r-draft": {
        run: draft,
        events: [
          { seq: 1, at, type: "run_started", runId: "r-draft", provider: "fake", model: "fake-1", request },
          {
            seq: 2,
            at,
            type: "tool_started",
            callId: "t1",
            name: "reply_to_customer",
            kind: "guarded",
            input: { messageId: MESSAGE, body: "Hi Felix" },
          },
          {
            seq: 3,
            at: draft.finishedAt,
            type: "tool_finished",
            callId: "t1",
            name: "reply_to_customer",
            ok: true,
            durationMs: 40,
            waitMs: 48_300,
          },
          {
            seq: 4,
            at: draft.finishedAt,
            type: "run_finished",
            status: "finished",
            turns: 5,
            usage,
            costMicros: 0,
            approvalWaitMs: 48_300,
          },
        ],
      },
    });
    renderAt("/runs/r-draft");
    const quote = (await screen.findByText(label)).closest("blockquote")!;
    // What the assistant was actually given stays visible, and is still only the id.
    expect(quote).toHaveTextContent(`Sent to the assistant as: ${request}`);

    const time = screen.getByText("Agent time").parentElement!;
    expect(time).toHaveTextContent("1.2 s");
    expect(time).toHaveTextContent("+ 48.3 s waiting for approval");
    expect(time).not.toHaveTextContent("49.5 s");

    const tool = screen.getByText("reply_to_customer").closest("summary")!;
    expect(tool).toHaveTextContent("40 ms + 48.3 s waiting for approval");
  });
});

describe("Not found page", () => {
  it("sets its own tab title instead of keeping the previous page's", () => {
    document.title = "License FMT-FBRA-1214-QM4N · Deskhand";
    renderAt("/nope");
    expect(screen.getByRole("heading", { name: "Not found" })).toBeInTheDocument();
    expect(document.title).toBe("Not found · Deskhand");
  });
});

describe("what a closed approval and a refunded duplicate are called", () => {
  it("the duplicate-charge badge is red while the extra is held and calm once it is refunded", () => {
    const { rerender, container } = render(<DuplicateChargeBadge charged refunded={false} />);
    expect(screen.getByText("Duplicate charge")).toHaveClass("badge-danger");
    rerender(<DuplicateChargeBadge charged refunded />);
    expect(screen.getByText("Duplicate charge refunded")).toHaveClass("badge-neutral");
    expect(screen.queryByText("Duplicate charge")).not.toBeInTheDocument();
    rerender(<DuplicateChargeBadge charged={false} refunded />);
    expect(container).toBeEmptyDOMElement();
  });

  it("the approvals list says 'Run stopped' or 'Run interrupted' for an action nobody decided", async () => {
    const action = (id: string, decidedBy: string) => ({
      id,
      runId: "r-1",
      tool: "refund_payment",
      source: "chat",
      summary: `Refund ${id}`,
      details: {},
      input: {},
      result: null,
      status: "declined",
      createdAt: draft.startedAt,
      expiresAt: draft.finishedAt,
      decidedAt: draft.finishedAt,
      decidedBy,
    });
    serve({
      "/api/actions": {
        items: [action("a", "system: run stopped"), action("b", "system: interrupted"), action("c", "staff")],
      },
    });
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter>
          <ApprovalsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const row = async (name: string) =>
      (await screen.findByRole("rowheader", { name: new RegExp(name) })).closest("tr")!;
    expect(within(await row("Refund a")).getByText("Run stopped")).toBeInTheDocument();
    expect(within(await row("Refund a")).queryByText(/declined/i)).not.toBeInTheDocument();
    expect(within(await row("Refund b")).getByText("Run interrupted")).toBeInTheDocument();
    expect(within(await row("Refund c")).getByText(/declined/i)).toBeInTheDocument();
    expect(within(await row("Refund c")).getByText("by staff")).toBeInTheDocument();
  });
});
