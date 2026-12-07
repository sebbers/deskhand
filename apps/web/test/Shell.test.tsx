/**
 * The app frame's agent level select (D18): after a change it shows the new level and stays there
 * while the settings query is refetched, with no flash of the old value.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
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
