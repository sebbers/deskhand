/** Thin fetch wrapper for docs/API.md. Errors become ApiError with a readable message. */
import type {
  Conversation,
  ConversationSummary,
  CustomerDetail,
  CustomerListItem,
  DecideResponse,
  DemoCreated,
  LicenseDetail,
  OrderDetail,
  OrderListItem,
  Page,
  PendingAction,
  RunSummary,
  RunTrace,
  Session,
  Settings,
  SubscriptionListItem,
  SupportInbox,
  SupportMessageDetail,
  SupportStatus,
  AgentLevel,
  TourState,
  CheckoutResult,
  ExperimentReadout,
  StorefrontVisit,
} from "./types";

export type ErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "limit"
  | "unauthenticated"
  | "rate_limited"
  | "spend_cap"
  | "network"
  | "server";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode | string,
    message: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const FALLBACK: Record<string, string> = {
  not_found: "That wasn't found in this store.",
  invalid: "The request wasn't valid.",
  conflict: "That has already changed. Refresh and try again.",
  limit: "That's over a limit for this store.",
  unauthenticated: "Your demo session has ended. Start a new demo store to continue.",
  rate_limited: "You've reached the hourly limit for agent runs on this demo. Try again a little later.",
  spend_cap: "The agent is paused: today's spending limit for model calls has been reached.",
  network: "Couldn't reach the Deskhand server. Check your connection and try again.",
  server: "The server ran into a problem. Try again.",
};

/** A sentence a staff member can act on, for any thrown value. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message || FALLBACK[err.code] || FALLBACK.server!;
  if (err instanceof Error && err.message) return err.message;
  return FALLBACK.server!;
}

export const isUnauthenticated = (err: unknown) => err instanceof ApiError && err.status === 401;

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: body === undefined ? { accept: "application/json" } : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, "network", FALLBACK.network!);
  }
  const text = await res.text();
  let data: unknown = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const e = (data as { error?: { code?: string; message?: string } } | null)?.error;
    const code = e?.code ?? (res.status === 401 ? "unauthenticated" : res.status === 404 ? "not_found" : "server");
    const message = e?.message || FALLBACK[code] || `Request failed (${res.status}).`;
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}

const qs = (params: Record<string, string | number | null | undefined>) => {
  const s = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") s.set(k, String(v));
  const out = s.toString();
  return out ? `?${out}` : "";
};

const enc = encodeURIComponent;

export const api = {
  createDemo: () => request<DemoCreated>("POST", "/api/demo", {}),
  session: () => request<Session>("GET", "/api/session"),
  resetStore: () => request<DemoCreated>("POST", "/api/session/reset", {}),

  customers: (q: string, cursor: string | null, limit = 50) =>
    request<Page<CustomerListItem>>("GET", `/api/customers${qs({ q, cursor, limit })}`),
  customer: (id: string) => request<CustomerDetail>("GET", `/api/customers/${enc(id)}`),
  orders: (p: { q?: string; customerId?: string | null; cursor: string | null; limit?: number }) =>
    request<Page<OrderListItem>>(
      "GET",
      `/api/orders${qs({ q: p.q, customerId: p.customerId, cursor: p.cursor, limit: p.limit ?? 50 })}`,
    ),
  order: (number: string | number) => request<OrderDetail>("GET", `/api/orders/${enc(String(number))}`),
  subscriptions: (status: string | null) =>
    request<{ items: SubscriptionListItem[] }>("GET", `/api/subscriptions${qs({ status })}`),
  license: (idOrKey: string) => request<LicenseDetail>("GET", `/api/licenses/${enc(idOrKey)}`),

  startRun: (message: string, conversationId: string | null) =>
    request<{ runId: string; conversationId: string }>("POST", "/api/runs", { message, conversationId }),
  stopRun: (runId: string) => request<unknown>("POST", `/api/runs/${enc(runId)}/stop`, {}),
  run: (runId: string) => request<RunTrace>("GET", `/api/runs/${enc(runId)}`),
  runs: (p: { conversationId?: string | null; limit?: number } = {}) =>
    request<{ items: RunSummary[] }>("GET", `/api/runs${qs({ conversationId: p.conversationId, limit: p.limit })}`),
  conversation: (id: string) => request<Conversation>("GET", `/api/conversations/${enc(id)}`),
  conversations: () => request<{ items: ConversationSummary[] }>("GET", "/api/conversations"),

  actions: (status?: "pending") => request<{ items: PendingAction[] }>("GET", `/api/actions${qs({ status })}`),
  /** D15: `editedText` replaces the drafted text of a reply; omitted, the stored input is executed as is. */
  approve: (id: string, editedText?: string) =>
    request<DecideResponse>("POST", `/api/actions/${enc(id)}/approve`, editedText === undefined ? {} : { editedText }),
  decline: (id: string) => request<DecideResponse>("POST", `/api/actions/${enc(id)}/decline`, {}),

  supportMessages: (status: SupportStatus | null, limit = 100) =>
    request<SupportInbox>("GET", `/api/support-messages${qs({ status, limit })}`),
  supportMessage: (id: string) => request<SupportMessageDetail>("GET", `/api/support-messages/${enc(id)}`),
  closeSupportMessage: (id: string) =>
    request<{ messageId: string; status: "closed" }>("POST", `/api/support-messages/${enc(id)}/close`, {}),

  settings: () => request<Settings>("GET", "/api/settings"),
  tour: () => request<TourState>("GET", "/api/tour"),
  setAgentLevel: (agentLevel: AgentLevel) =>
    request<{ agentLevel: AgentLevel }>("POST", "/api/settings/agent-level", { agentLevel }),

  // D19 experiments and the storefront preview they run on.
  experiments: () => request<{ items: ExperimentReadout[] }>("GET", "/api/experiments"),
  setExperiment: (key: string, settings: { status?: "running" | "stopped"; trafficPercent?: number }) =>
    request<ExperimentReadout>("POST", `/api/experiments/${enc(key)}/settings`, settings),
  storefrontVisit: (unitId: string) =>
    request<StorefrontVisit>("POST", "/api/storefront/visit", { unitId, surface: "pricing_page" }),
  checkout: (p: { unitId: string; sku: string; customerName: string; customerEmail: string; idempotencyKey: string }) =>
    request<CheckoutResult>("POST", "/api/storefront/checkout", p),
};

export type Api = typeof api;

/** URL for a run's SSE stream; `after` resumes after a seq (API.md: Last-Event-ID or ?after=). */
export const runEventsUrl = (runId: string, after: number | null) =>
  `/api/runs/${enc(runId)}/events${after !== null && after > 0 ? `?after=${after}` : ""}`;
