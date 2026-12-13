/**
 * Response shapes from docs/API.md. Run events come from @deskhand/agent as type-only imports so
 * no server code reaches the browser bundle. Money is integer cents (D1); costs are micro-dollars.
 */
import type { ActionPreview, ApprovalClosedReason, RunEvent, StoredRunEvent, ToolKind, Usage } from "@deskhand/agent";

export type { ActionPreview, ApprovalClosedReason, RunEvent, StoredRunEvent, ToolKind, Usage };

export type RunStatus = "running" | "awaiting_approval" | "finished" | "failed" | "stopped";
export type ActionStatus = "pending" | "approved" | "declined" | "executed" | "failed" | "expired";

export interface Session {
  storeId: string;
  name: string;
  expiresAt: string;
  today: string;
  provider: { name: string; model: string };
  limits: { runsPerHour: number; dailySpendCapMicros: number };
  /** Demo stores get the "Try it" checklist. */
  isDemo?: boolean;
}

/** GET /api/tour: what this visitor has done, and what each checklist step should open next. */
export interface TourState {
  done: { drafted: boolean; sent: boolean; refused: boolean; approved: boolean };
  /** An open message to draft a reply to, or null when none is open. */
  draftMessage: { id: string; subject: string; customerName: string } | null;
  /** The message whose reply draft is waiting for approval, if one is. */
  pendingReplyMessageId: string | null;
  /** A refund, cancellation or other change is waiting for approval. */
  pendingActionWaiting: boolean;
  /** Orders that still have money to refund, for the two refund steps; null when none is left. */
  refuseOrder: number | null;
  approveOrder: number | null;
  latestRunId: string | null;
}

export interface DemoCreated {
  storeId: string;
  name: string;
  expiresAt: string;
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

export interface CustomerListItem {
  id: string;
  name: string;
  email: string;
  orderCount: number;
  totalSpentCents: number;
  createdAt: string;
}

export interface OrderListItem {
  id: string;
  number: number;
  customer: { id: string; name: string };
  totalCents: number;
  refundedCents: number;
  createdAt: string;
  flags: { duplicateCharge: boolean; duplicateChargeRefunded?: boolean; withinRefundWindow: boolean };
}

export interface LicenseSummary {
  id: string;
  key: string;
  product: string;
  status: string;
  seats: number;
  seatsUsed: number;
  orderNumber?: number;
}

export interface SubscriptionSummary {
  id: string;
  product: string;
  status: string;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string;
  priceCents?: number;
}

export interface OrderDetail {
  id: string;
  number: number;
  createdAt: string;
  daysSinceOrder?: number;
  withinRefundWindow?: boolean;
  currency: string;
  totalCents: number;
  /** Written by the customer at checkout (D6). Rendered as text only. */
  customerNote: string | null;
  customer: { id: string; name: string; email: string };
  items: {
    product: string;
    sku: string;
    kind: string;
    quantity: number;
    seats: number | null;
    unitPriceCents: number;
    lineTotalCents: number;
  }[];
  payments: {
    id: string;
    amountCents: number;
    method: string;
    capturedAt: string;
    refundedCents: number;
    refundableCents: number;
    duplicateOfEarlierPayment: boolean;
  }[];
  paidTotalCents: number;
  refundedTotalCents: number;
  refundableTotalCents: number;
  duplicateCharge: boolean;
  duplicateChargeRefunded?: boolean;
  refunds: { id: string; paymentId: string; amountCents: number; reason: string | null; createdAt: string }[];
  licenses: LicenseSummary[];
  subscriptions: SubscriptionSummary[];
  staffNotes: { author: string; body: string; createdAt: string }[];
}

export interface CustomerDetail {
  id: string;
  name: string;
  email: string;
  customerSince: string;
  orders: {
    count: number;
    totalSpentCents: number;
    recent: { number: number; createdAt: string; products: string; totalCents: number; refundedCents: number }[];
    truncated: boolean;
  };
  subscriptions: SubscriptionSummary[];
  licenses: LicenseSummary[];
  creditBalanceCents: number;
  credits: { amountCents: number; reason: string; createdAt: string }[];
  notes: { author: string; body: string; orderNumber: number | null; createdAt: string }[];
  supportMessages: { id: string; subject: string; body: string; receivedAt: string; status?: SupportStatus }[];
}

/** API.md leaves the list item shape open; this follows getSubscription. Fields may be absent. */
export interface SubscriptionListItem {
  id: string;
  product: string;
  customer?: { id: string; name: string; email?: string };
  orderNumber?: number | null;
  status: string;
  cancelAtPeriodEnd: boolean;
  priceCents?: number;
  currentPeriodStart?: string;
  currentPeriodEnd: string;
  canceledAt?: string | null;
}

export interface LicenseDetail {
  id: string;
  key: string;
  product: string;
  orderNumber: number;
  customer: { id: string; name: string; email: string };
  status: string;
  revokedAt: string | null;
  seats: number;
  seatsUsed: number;
  seatsFree: number;
  activeActivations: { id: string; machine: string; activatedAt: string }[];
  activeActivationsTruncated: boolean;
  deactivatedCount: number;
}

export interface RunSummary {
  id: string;
  conversationId: string;
  status: RunStatus;
  provider: string;
  model: string;
  turns: number;
  usage: Usage;
  costMicros: number;
  startedAt: string;
  finishedAt: string | null;
  error: string | null;
  /** Time the run waited for a person's approval; elapsed time minus this is the agent's own. */
  approvalWaitMs?: number;
  /** A readable title when the request is only an id ("Draft a reply to Ada Park: “…”"). Staff pages only. */
  requestLabel?: string | null;
  /** "run summary + first user message": the field name isn't fixed in API.md; see firstMessageOf(). */
  firstMessage?: string;
  message?: string;
  request?: string;
}

export const firstMessageOf = (r: RunSummary): string => r.firstMessage ?? r.message ?? r.request ?? "";

export interface RunTrace {
  run: RunSummary;
  events: StoredRunEvent[];
}

export interface Conversation {
  id: string;
  runs: RunSummary[];
  messages: { role: "user" | "assistant"; text: string; runId: string }[];
}

export interface PendingAction {
  id: string;
  runId: string | null;
  source: "chat" | "eval" | "mcp";
  tool: string;
  input: unknown;
  summary: string;
  details: Record<string, unknown>;
  status: ActionStatus;
  expiresAt: string;
  createdAt: string;
  decidedAt: string | null;
  decidedBy: string | null;
  result: unknown;
}

export interface DecideResponse {
  actionId: string;
  status: "executed" | "failed" | "declined";
  result?: unknown;
  error?: { code: string; message: string } | string;
}

/** D16 */
export type SupportStatus = "open" | "answered" | "closed";

export interface SupportMessageItem {
  id: string;
  customer: { id: string; name: string; email: string };
  /** Written by the customer (D6). Rendered as text only. */
  subject: string;
  body: string;
  receivedAt: string;
  status: SupportStatus;
  answeredBy: string | null;
  answeredAt: string | null;
  closedBy: string | null;
  closedAt: string | null;
  /** A reply the assistant drafted is waiting for approval (list only). */
  draftWaiting?: boolean;
}

export interface SupportInbox {
  items: SupportMessageItem[];
  counts: Record<SupportStatus, number>;
  truncated: boolean;
}

/** D15: what the agent drafted and what was sent. */
export interface SupportReply {
  id: string;
  to: string;
  subject: string;
  draftedBody: string;
  sentBody: string;
  edited: boolean;
  sentBy: string;
  sentAt: string;
  pendingActionId: string | null;
}

export interface SupportMessageDetail extends SupportMessageItem {
  replies: SupportReply[];
  /** Replies drafted and waiting for approval (D14). */
  pendingReplies: PendingAction[];
  /** Drafts that were never sent, newest first: declined, closed by a stopped run, or expired. */
  unsentDrafts?: UnsentDraft[];
}

export interface UnsentDraft {
  id: string;
  runId: string | null;
  /** "stopped": the run ended (stopped or failed) before anyone decided. */
  outcome: "declined" | "stopped" | "expired";
  at: string;
  draftedBody: string | null;
}

/** One line of the assistant column's "Earlier conversations". */
export interface ConversationSummary {
  id: string;
  /** Its first request, as staff read it (a draft request names the customer and subject). */
  title: string;
  startedAt: string;
  lastActivityAt: string;
  runs: number;
  active: boolean;
}

/** D18 */
export type AgentLevel = "draft_only" | "actions_with_approval";

export interface Settings {
  agentLevel: AgentLevel;
  agentLevels: AgentLevel[];
}

// ------------------------------------------------------------------ experiments (D19)

export interface ExperimentVariant {
  key: string;
  name: string;
  weight: number;
}

export interface ExperimentVariantStats extends ExperimentVariant {
  exposures: number;
  conversions: number;
  conversionRate: number | null;
  revenueCents: number;
  simulatedExposures: number;
}

export interface ProportionComparison {
  controlRate: number;
  treatmentRate: number;
  absoluteLift: number;
  absoluteCi: [number, number];
  relativeLift: number | null;
  relativeCi: [number, number] | null;
  z: number | null;
  pValue: number | null;
  significant: boolean;
}

export type ExperimentVerdict = "not_enough_data" | "not_significant" | "better" | "worse";

export interface ExperimentReadout {
  experiment: {
    id: string;
    key: string;
    name: string;
    description: string;
    surface: string;
    status: "running" | "stopped";
    trafficPercent: number;
    variants: ExperimentVariant[];
    startedAt: string;
    stoppedAt: string | null;
  };
  variants: ExperimentVariantStats[];
  comparisons: { variant: string; verdict: ExperimentVerdict; stats: ProportionComparison | null; summary: string }[];
  srm: { chiSquare: number; df: number; pValue: number; mismatch: boolean; expected: number[] } | null;
  totals: { exposures: number; conversions: number; simulatedExposures: number };
  headline: string;
}

export interface StorefrontProduct {
  sku: string;
  name: string;
  kind: "desktop_license" | "webfont_subscription";
  priceCents: number;
  seats: number;
}

export interface StorefrontVisit {
  products: StorefrontProduct[];
  assignments: Record<
    string,
    { experiment: string; variant: string; inExperiment: boolean; reason: string; firstExposure: boolean }
  >;
}

export interface CheckoutResult {
  orderId: string;
  orderNumber: number;
  totalCents: number;
  licenseKey: string | null;
  subscriptionId: string | null;
  countedIn: string[];
}
