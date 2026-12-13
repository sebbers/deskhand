/**
 * D19 in the admin: the readout shows per-variant numbers, lift with its 95% interval, says "Not
 * significant yet" when it is, flags a sample ratio mismatch, and the kill switch posts to the
 * settings route. The storefront renders the variant the server assigned and places an order.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { describe, expect, it, vi } from "vitest";
import type { ExperimentReadout } from "../src/lib/types";
import { ExperimentsPage, points, rate, relative } from "../src/pages/Experiments";
import { StorefrontPage } from "../src/pages/Storefront";

const base: ExperimentReadout = {
  experiment: {
    id: "e1",
    key: "pricing-page-layout",
    name: "Pricing page: font cards or comparison table",
    description: "Does a comparison table sell more?",
    surface: "pricing_page",
    status: "running",
    trafficPercent: 100,
    variants: [
      { key: "cards", name: "Font cards", weight: 50 },
      { key: "comparison", name: "Comparison table", weight: 50 },
    ],
    startedAt: "2026-11-17T00:00:00.000Z",
    stoppedAt: null,
  },
  variants: [
    {
      key: "cards",
      name: "Font cards",
      weight: 50,
      exposures: 2000,
      conversions: 60,
      conversionRate: 0.03,
      revenueCents: 600000,
      simulatedExposures: 2000,
    },
    {
      key: "comparison",
      name: "Comparison table",
      weight: 50,
      exposures: 2000,
      conversions: 70,
      conversionRate: 0.035,
      revenueCents: 700000,
      simulatedExposures: 2000,
    },
  ],
  comparisons: [
    {
      variant: "comparison",
      verdict: "not_significant",
      stats: {
        controlRate: 0.03,
        treatmentRate: 0.035,
        absoluteLift: 0.005,
        absoluteCi: [-0.0061, 0.0161],
        relativeLift: 0.1667,
        relativeCi: [-0.17, 0.64],
        z: 0.89,
        pValue: 0.3735,
        significant: false,
      },
      summary:
        "Comparison table: +0.50 pts (+16.7%) against Font cards. Not significant yet: the interval includes no difference.",
    },
  ],
  srm: { chiSquare: 0, df: 1, pValue: 1, mismatch: false, expected: [2000, 2000] },
  totals: { exposures: 4000, conversions: 130, simulatedExposures: 4000 },
  headline: "Not significant yet: no variant differs from the control at 95% confidence.",
};

type Handler = (body: unknown) => unknown;
function serve(routes: Record<string, unknown | Handler>) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method ?? "GET", body });
      const r = routes[`${init?.method ?? "GET"} ${url}`];
      const out = typeof r === "function" ? (r as Handler)(body) : r;
      return new Response(JSON.stringify(out ?? { error: { code: "not_found", message: url } }), {
        status: out ? 200 : 404,
      });
    }),
  );
  return calls;
}

function renderAt(path: string) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="experiments" element={<ExperimentsPage />} />
          <Route path="storefront" element={<StorefrontPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("formatting", () => {
  it("formats rates, points and relative change with a sign", () => {
    expect(rate(0.0312)).toBe("3.12%");
    expect(rate(null)).toBe("—");
    expect(points(0.0105)).toBe("+1.05 pts");
    expect(points(-0.002)).toBe("−0.20 pts");
    expect(relative(0.34)).toBe("+34.0%");
  });
});

describe("Experiments page", () => {
  it("shows the readout and says plainly that it isn't significant yet", async () => {
    serve({ "GET /api/experiments": { items: [base] } });
    renderAt("/experiments");
    expect(await screen.findByRole("heading", { name: base.experiment.name })).toBeInTheDocument();
    expect(screen.getAllByText(/Not significant yet/).length).toBeGreaterThan(0);
    const row = within(screen.getByRole("rowheader", { name: /Comparison table/ }).closest("tr")!);
    expect(row.getByText("2,000")).toBeInTheDocument();
    expect(row.getByText("3.50%")).toBeInTheDocument();
    expect(row.getByText("$7,000.00")).toBeInTheDocument();
    expect(screen.getByText("+0.50 pts")).toBeInTheDocument();
    expect(screen.getByText("+16.7%")).toBeInTheDocument();
    expect(screen.getByText("−0.61 pts to +1.61 pts")).toBeInTheDocument();
    expect(screen.getByText("0.3735")).toBeInTheDocument();
    expect(screen.getByText("Split as configured")).toBeInTheDocument();
    expect(screen.getByText(/Includes 4,000 simulated visitors/)).toBeInTheDocument();
  });

  it("flags a sample ratio mismatch", async () => {
    serve({
      "GET /api/experiments": {
        items: [
          {
            ...base,
            srm: { chiSquare: 36, df: 1, pValue: 2e-9, mismatch: true, expected: [2000, 2000] },
            headline:
              "Sample ratio mismatch: the split of visitors doesn't match the configured weights, so these results can't be trusted until the cause is found.",
          },
        ],
      },
    });
    renderAt("/experiments");
    expect(await screen.findByText("Sample ratio mismatch")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent(/^Sample ratio mismatch/);
  });

  it("the kill switch posts to the settings route", async () => {
    const calls = serve({
      "GET /api/experiments": { items: [base] },
      "POST /api/experiments/pricing-page-layout/settings": (b: unknown) => ({
        ...base,
        experiment: { ...base.experiment, ...(b as object) },
      }),
    });
    renderAt("/experiments");
    fireEvent.click(await screen.findByRole("button", { name: "Stop experiment" }));
    await waitFor(() => expect(calls.some((c) => c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.method === "POST")!.body).toEqual({ status: "stopped" });
    fireEvent.change(screen.getByRole("combobox", { name: /Traffic/ }), { target: { value: "25" } });
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(2));
    expect(calls.filter((c) => c.method === "POST")[1]!.body).toEqual({ trafficPercent: 25 });
  });
});

const products = [
  {
    sku: "SG-DSK",
    name: "Saltgrass Grotesk Desktop Family (3 seats)",
    kind: "desktop_license",
    priceCents: 24000,
    seats: 3,
  },
  { sku: "QM-DSK", name: "Quillon Mono Desktop", kind: "desktop_license", priceCents: 4800, seats: 1 },
  { sku: "FS-WEB", name: "Ferrow Sans Web (yearly)", kind: "webfont_subscription", priceCents: 18000, seats: 1 },
];
const visit = (variant: string) => ({
  products,
  assignments: {
    "pricing-page-layout": {
      experiment: "pricing-page-layout",
      variant,
      inExperiment: true,
      reason: "assigned",
      firstExposure: true,
    },
  },
});

describe("Storefront page", () => {
  it("renders the comparison table for a visitor assigned to it, and checks out", async () => {
    const calls = serve({
      "POST /api/storefront/visit": visit("comparison"),
      "POST /api/storefront/checkout": {
        orderId: "o1",
        orderNumber: 1221,
        totalCents: 24000,
        licenseKey: "FMT-ABCD-EFGH-JKLM",
        subscriptionId: null,
        countedIn: ["pricing-page-layout"],
      },
    });
    renderAt("/storefront");
    expect(await screen.findByRole("table", { name: /Compare fonts/ })).toBeInTheDocument();
    expect(screen.getByText("Pick for teams")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Comparison table");
    const unitId = (calls[0]!.body as { unitId: string }).unitId;
    expect(unitId).toMatch(/^v-[0-9a-z]{1,16}$/);

    fireEvent.click(screen.getByRole("button", { name: /Buy Saltgrass/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Place order" }));
    expect(await screen.findByRole("heading", { name: "Order #1221 placed" })).toBeInTheDocument();
    expect(screen.getByText("FMT-ABCD-EFGH-JKLM")).toBeInTheDocument();
    expect(screen.getByText(/Counted as a conversion in pricing-page-layout/)).toBeInTheDocument();
    const checkout = calls.find((c) => c.url === "/api/storefront/checkout")!.body as Record<string, string>;
    expect(checkout).toMatchObject({ unitId, sku: "SG-DSK", customerName: "Sample Buyer" });
    expect(checkout.idempotencyKey).toBeTruthy();
  });

  it("renders font cards for the control, and a new visitor gets a new id", async () => {
    const calls = serve({ "POST /api/storefront/visit": visit("cards") });
    renderAt("/storefront");
    expect(await screen.findByRole("list", { name: "Fonts" })).toBeInTheDocument();
    expect(screen.queryByText("Pick for teams")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New visitor" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect((calls[1]!.body as { unitId: string }).unitId).not.toBe((calls[0]!.body as { unitId: string }).unitId);
  });
});
