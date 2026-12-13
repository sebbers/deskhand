/**
 * The app frame's agent level select (D18): after a change it shows the new level and stays there
 * while the settings query is refetched, with no flash of the old value.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import { Shell } from "../src/pages/Shell";
import type { Session } from "../src/lib/types";

const session: Session = {
  storeId: "s-1",
  name: "Fieldmark Type",
  expiresAt: "2026-12-08T00:00:00.000Z",
  today: "2026-12-06",
  provider: { name: "fake", model: "fake-1" },
  limits: { runsPerHour: 20, dailySpendCapMicros: 1_000_000 },
};

const json = (value: unknown) => new Response(JSON.stringify(value), { status: 200 });

describe("Shell agent level", () => {
  it("shows the new level as soon as the change is saved and never snaps back to the old one", async () => {
    let settingsReads = 0;
    let releaseRefetch: (r: Response) => void = () => {};
    const seen: string[] = [];
    vi.stubGlobal("EventSource", class {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
        if (key === "GET /api/settings") {
          settingsReads++;
          if (settingsReads === 1) return json({ agentLevel: "draft_only", agentLevels: [] });
          // The refetch after the change is slow: the select must not fall back to the cached level.
          return new Promise<Response>((resolve) => (releaseRefetch = resolve));
        }
        if (key === "POST /api/settings/agent-level") return json({ agentLevel: "actions_with_approval" });
        if (key === "GET /api/actions") return json({ items: [] });
        if (key === "GET /api/support-messages")
          return json({ items: [], counts: { open: 0, answered: 0, closed: 0 }, truncated: false });
        return new Response(JSON.stringify({ error: { code: "not_found", message: key } }), { status: 404 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={["/orders"]}>
          <Routes>
            <Route element={<Shell session={session} />}>
              <Route path="orders" element={<p>Orders page</p>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const select = await screen.findByRole<HTMLSelectElement>("combobox", { name: "Agent level" });
    await waitFor(() => expect(select).toHaveValue("draft_only"));
    const observer = new MutationObserver(() => seen.push(select.value));
    observer.observe(select, { attributes: true, childList: true, subtree: true });

    await userEvent.selectOptions(select, "actions_with_approval");
    await waitFor(() => expect(settingsReads).toBe(2));
    // Saved, refetch still in flight: enabled again and on the new level.
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue("actions_with_approval");
    expect(qc.getQueryData<{ agentLevel: string }>(["settings"])?.agentLevel).toBe("actions_with_approval");

    releaseRefetch(json({ agentLevel: "actions_with_approval", agentLevels: [] }));
    await waitFor(() => expect(qc.isFetching({ queryKey: ["settings"] })).toBe(0));
    expect(select).toHaveValue("actions_with_approval");
    observer.disconnect();
    expect(seen).not.toContain("draft_only");
  });
});

describe("Shell layout", () => {
  const item = {
    id: "m-1",
    customer: { id: "c-1", name: "Felix Brandt", email: "felix.brandt@example.com" },
    subject: "Charged twice?",
    body: "",
    receivedAt: "2026-12-05T08:15:00.000Z",
    status: "open",
    answeredBy: null,
    answeredAt: null,
    closedBy: null,
    closedAt: null,
    draftWaiting: true,
  };
  function renderShell(path: string) {
    vi.stubGlobal("EventSource", class {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init?: RequestInit) => {
        const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
        if (key === "GET /api/settings") return json({ agentLevel: "draft_only", agentLevels: [] });
        if (key === "GET /api/actions") return json({ items: [{ id: "a1" }] });
        if (key === "GET /api/support-messages")
          return json({ items: [item], counts: { open: 1, answered: 0, closed: 0 }, truncated: false });
        return new Response(JSON.stringify({ error: { code: "not_found", message: key } }), { status: 404 });
      }),
    );
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route element={<Shell session={session} />}>
              <Route path="orders" element={<h1>Orders page</h1>} />
              <Route path="support" element={<h1>Support page</h1>} />
              <Route path="support/:id" element={<h1>One message</h1>} />
            </Route>
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    );
  }

  it("the rail links every section by name, with the open and pending counts", async () => {
    renderShell("/orders");
    const rail = screen.getByRole("navigation", { name: "Main" });
    expect(
      within(rail)
        .getAllByRole("link")
        .map((a) => a.getAttribute("href")),
      // The brand mark first (back to the first screen), then the eight sections.
    ).toEqual([
      "/about",
      "/support",
      "/orders",
      "/customers",
      "/subscriptions",
      "/approvals",
      "/runs",
      "/storefront",
      "/experiments",
    ]);
    // Icons are decoration: each link is named by its label.
    expect(within(rail).getByRole("link", { name: /^Orders/ })).toHaveAttribute("aria-current", "page");
    expect(rail.querySelectorAll("svg[aria-hidden='true']")).toHaveLength(8);
    expect(await within(rail).findByLabelText("1 open")).toBeInTheDocument();
    expect(await within(rail).findByLabelText("1 pending")).toBeInTheDocument();
  });

  it("the inbox column shows on Support, beside an open message too, and not on other pages", async () => {
    const orders = renderShell("/orders");
    expect(screen.queryByRole("region", { name: "Inbox" })).not.toBeInTheDocument();
    orders.unmount();

    renderShell("/support/m-1");
    const inbox = await screen.findByRole("region", { name: "Inbox" });
    const link = await within(inbox).findByRole("link", { name: /Charged twice\?/ });
    expect(link).toHaveAttribute("aria-current", "page");
    expect(link).toHaveTextContent("Draft waiting for you");
    // The message is still open beside it.
    expect(screen.getByRole("heading", { name: "One message" })).toBeInTheDocument();
  });

  it("keyboard order is the rail, the inbox, the page, the store strip, then the assistant", async () => {
    renderShell("/support");
    await screen.findByRole("region", { name: "Inbox" });
    const order = [
      screen.getByRole("navigation", { name: "Main" }),
      screen.getByRole("region", { name: "Inbox" }),
      screen.getByRole("main"),
      screen.getByRole("contentinfo", { name: "Store" }),
      screen.getByRole("complementary", { name: "Support agent" }),
    ];
    for (let i = 1; i < order.length; i++)
      expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The store strip holds the level, which store this is, and Reset, away from the page's buttons.
    const foot = screen.getByRole("contentinfo", { name: "Store" });
    expect(within(foot).getByRole("combobox", { name: "Agent level" })).toBeInTheDocument();
    expect(foot).toHaveTextContent("Fieldmark Type");
    expect(within(foot).getByRole("button", { name: "Reset store" })).toBeInTheDocument();
  });
});
