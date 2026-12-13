/** Kysely table types for migrations/0001_init.sql. bigint columns arrive as numbers (database.ts). */
import type { ColumnType, Generated } from "kysely";

/** A timestamptz with a database default: optional on insert. */
type DefaultNow = ColumnType<Date, Date | undefined, Date>;
/** A calendar date, kept as an ISO string ("2026-11-17"). */
type DateStr = ColumnType<string, string, string>;
type Json = ColumnType<unknown, string, string>;

/** D18: what the agent may do in a store. */
export type AgentLevel = "draft_only" | "actions_with_approval";

/** D16 */
export type SupportMessageStatus = "open" | "answered" | "closed";

export interface StoresTable {
  id: Generated<string>;
  name: string;
  is_demo: Generated<boolean>;
  expires_at: Date | null;
  created_at: DefaultNow;
  /** 0003_support_desk.sql (D18). The column default is draft_only. */
  agent_level: Generated<AgentLevel>;
}

export interface CustomersTable {
  id: Generated<string>;
  store_id: string;
  email: string;
  name: string;
  created_at: DefaultNow;
}

export interface ProductsTable {
  id: Generated<string>;
  store_id: string;
  sku: string;
  name: string;
  kind: "desktop_license" | "webfont_subscription";
  price_cents: number;
  default_seats: Generated<number>;
}

export interface OrdersTable {
  id: Generated<string>;
  store_id: string;
  number: number;
  customer_id: string;
  total_cents: number;
  currency: Generated<string>;
  note: string | null;
  created_at: Date;
}

export interface OrderItemsTable {
  id: Generated<string>;
  store_id: string;
  order_id: string;
  product_id: string;
  quantity: number;
  unit_price_cents: number;
  seats: number;
}

export interface PaymentsTable {
  id: Generated<string>;
  store_id: string;
  order_id: string;
  amount_cents: number;
  method: string;
  processor_ref: string;
  captured_at: Date;
}

export interface RefundsTable {
  id: Generated<string>;
  store_id: string;
  payment_id: string;
  amount_cents: number;
  reason: string;
  pending_action_id: string | null;
  created_at: DefaultNow;
}

export interface SubscriptionsTable {
  id: Generated<string>;
  store_id: string;
  customer_id: string;
  product_id: string;
  order_id: string | null;
  price_cents: number;
  status: "active" | "canceled";
  cancel_at_period_end: Generated<boolean>;
  current_period_start: DateStr;
  current_period_end: DateStr;
  canceled_at: Date | null;
}

export interface LicensesTable {
  id: Generated<string>;
  store_id: string;
  order_item_id: string;
  customer_id: string;
  key: string;
  seats: number;
  status: "active" | "revoked";
  revoked_at: Date | null;
}

export interface ActivationsTable {
  id: Generated<string>;
  store_id: string;
  license_id: string;
  machine: string;
  activated_at: Date;
  deactivated_at: Date | null;
}

export interface CreditsTable {
  id: Generated<string>;
  store_id: string;
  customer_id: string;
  amount_cents: number;
  reason: string;
  pending_action_id: string | null;
  created_at: DefaultNow;
}

export interface NotesTable {
  id: Generated<string>;
  store_id: string;
  customer_id: string | null;
  order_id: string | null;
  author: "staff" | "agent";
  body: string;
  created_at: DefaultNow;
}

export interface SupportMessagesTable {
  id: Generated<string>;
  store_id: string;
  customer_id: string;
  subject: string;
  body: string;
  received_at: Date;
  /** 0003_support_desk.sql (D16) */
  status: Generated<SupportMessageStatus>;
  answered_by: ColumnType<string | null, string | null | undefined, string | null>;
  answered_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
  closed_by: ColumnType<string | null, string | null | undefined, string | null>;
  closed_at: ColumnType<Date | null, Date | null | undefined, Date | null>;
}

/** 0003_support_desk.sql (D14, D15) */
export interface SupportRepliesTable {
  id: Generated<string>;
  store_id: string;
  message_id: string;
  pending_action_id: string | null;
  outbox_email_id: string | null;
  to_email: string;
  subject: string;
  drafted_body: string;
  sent_body: string;
  /** Generated: drafted_body <> sent_body. */
  edited: ColumnType<boolean, never, never>;
  sent_by: string;
  created_at: DefaultNow;
}

export interface OutboxEmailsTable {
  id: Generated<string>;
  store_id: string;
  to_email: string;
  subject: string;
  body: string;
  created_at: DefaultNow;
}

export interface IdempotencyKeysTable {
  store_id: string;
  key: string;
  tool: string;
  input_hash: string;
  result: Json;
  created_at: DefaultNow;
}

export type RunStatus = "running" | "awaiting_approval" | "finished" | "failed" | "stopped";

export interface RunsTable {
  id: Generated<string>;
  store_id: string;
  source: "chat" | "eval";
  provider: string;
  model: string;
  status: RunStatus;
  input_tokens: Generated<number>;
  output_tokens: Generated<number>;
  cache_read_tokens: Generated<number>;
  cache_write_tokens: Generated<number>;
  cost_micros: Generated<number>;
  turns: Generated<number>;
  error: string | null;
  started_at: DefaultNow;
  finished_at: Date | null;
  /** 0002_api.sql */
  conversation_id: ColumnType<string | null, string | null | undefined, string | null>;
  session_id: ColumnType<string | null, string | null | undefined, string | null>;
  request: ColumnType<string | null, string | null | undefined, string | null>;
  messages: ColumnType<unknown, string | null | undefined, string | null>;
}

export interface RunEventsTable {
  run_id: string;
  seq: number;
  type: string;
  payload: Json;
  at: DefaultNow;
}

export type PendingActionStatus = "pending" | "approved" | "declined" | "executed" | "failed" | "expired";

export interface PendingActionsTable {
  id: Generated<string>;
  store_id: string;
  run_id: string | null;
  source: "chat" | "eval" | "mcp";
  tool: string;
  input: Json;
  summary: string;
  status: PendingActionStatus;
  confirmation_token_hash: Buffer | null;
  expires_at: Date;
  decided_at: Date | null;
  decided_by: string | null;
  result: Json | null;
  created_at: DefaultNow;
  /** 0002_api.sql: ActionPreview.details */
  details: ColumnType<unknown, string | null | undefined, string | null>;
}

// 0002_api.sql

export interface SessionsTable {
  id: Generated<string>;
  token_hash: Buffer;
  store_id: string;
  created_at: DefaultNow;
  expires_at: Date;
}

export interface McpTokensTable {
  id: Generated<string>;
  token_hash: Buffer;
  store_id: string;
  created_at: DefaultNow;
  expires_at: Date;
}

export interface ConversationsTable {
  id: Generated<string>;
  store_id: string;
  created_at: DefaultNow;
}

/** D19 (migrations/0004_experiments.sql). */
export type ExperimentStatus = "running" | "stopped";

export interface ExperimentsTable {
  id: Generated<string>;
  store_id: string;
  key: string;
  name: string;
  description: Generated<string>;
  surface: string;
  status: ExperimentStatus;
  traffic_percent: number;
  variants: Json;
  started_at: Date;
  stopped_at: Date | null;
}

export interface ExperimentExposuresTable {
  store_id: string;
  experiment_id: string;
  unit_id: string;
  variant: string;
  exposed_at: Date;
  simulated: Generated<boolean>;
}

export interface ExperimentConversionsTable {
  store_id: string;
  experiment_id: string;
  unit_id: string;
  variant: string;
  order_id: string | null;
  value_cents: number;
  converted_at: Date;
  simulated: Generated<boolean>;
}

export interface DB {
  stores: StoresTable;
  customers: CustomersTable;
  products: ProductsTable;
  orders: OrdersTable;
  order_items: OrderItemsTable;
  payments: PaymentsTable;
  refunds: RefundsTable;
  subscriptions: SubscriptionsTable;
  licenses: LicensesTable;
  activations: ActivationsTable;
  credits: CreditsTable;
  notes: NotesTable;
  support_messages: SupportMessagesTable;
  support_replies: SupportRepliesTable;
  outbox_emails: OutboxEmailsTable;
  idempotency_keys: IdempotencyKeysTable;
  runs: RunsTable;
  run_events: RunEventsTable;
  pending_actions: PendingActionsTable;
  sessions: SessionsTable;
  mcp_tokens: McpTokensTable;
  conversations: ConversationsTable;
  experiments: ExperimentsTable;
  experiment_exposures: ExperimentExposuresTable;
  experiment_conversions: ExperimentConversionsTable;
}
