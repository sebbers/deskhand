/**
 * Deterministic seed for the fictional type foundry "Fieldmark Type".
 *
 * Every date is relative to `asOf` (the start of its UTC day), so the 30-day refund window and
 * the fixtures' ages hold whatever day a store is seeded. Random parts come from a seeded PRNG
 * (mulberry32); the same seed and asOf give the same customers, orders, amounts and dates.
 * Row ids are random uuids (they must be unique across stores) and are not part of determinism.
 * The story fixtures in fixtures.ts are identical for every seed (docs/SEED.md).
 */
import { randomUUID } from "node:crypto";
import { sql, type Insertable } from "kysely";
import type { Database } from "../database.js";
import type { AgentLevel, DB } from "../types.js";
import { addDays, DAY_MS, isoDate } from "../services/context.js";
import { proration } from "../services/policy.js";
import { seedDemoExperiment } from "./experiments.js";
import {
  FIXTURE_CREDITS,
  FIXTURE_CUSTOMERS,
  FIXTURE_NOTES,
  FIXTURE_ORDERS,
  FIXTURE_REFUNDS,
  FIXTURE_SUPPORT_MESSAGES,
} from "./fixtures.js";

export * from "./fixtures.js";
export * from "./experiments.js";

export interface SeedOptions {
  name?: string;
  /** ISO date ("2026-12-01") or timestamp; the seed is anchored at the start of its UTC day. */
  asOf: string;
  seed?: number;
  isDemo?: boolean;
  expiresAt?: Date | null;
  /**
   * D18. Default "draft_only": a new store starts with the agent limited to lookups and drafted
   * replies. Eval tasks and tests that exercise refunds etc. pass "actions_with_approval".
   */
  agentLevel?: AgentLevel;
  /**
   * D19. Adds the pricing-page experiment with simulated traffic (seed/experiments.ts). On for demo
   * stores and `npm run db:seed`; off by default, so eval and test stores stay as they were.
   */
  experiment?: boolean;
}

export const SEED_ORDER_COUNT = 220;
export const SEED_CUSTOMER_COUNT = 60;
export const FIRST_ORDER_NUMBER = 1001;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PRODUCTS = [
  { sku: "FS-DSK", name: "Ferrow Sans Desktop", kind: "desktop_license", price: 12000, seats: 1 },
  { sku: "FS-WEB", name: "Ferrow Sans Web (yearly)", kind: "webfont_subscription", price: 18000, seats: 1 },
  { sku: "TW-DSK", name: "Tidewell Serif Desktop", kind: "desktop_license", price: 9000, seats: 1 },
  { sku: "TW-WEB", name: "Tidewell Serif Web (yearly)", kind: "webfont_subscription", price: 15000, seats: 1 },
  { sku: "QM-DSK", name: "Quillon Mono Desktop", kind: "desktop_license", price: 4800, seats: 1 },
  { sku: "BD-DSK", name: "Brackwater Display Desktop", kind: "desktop_license", price: 6500, seats: 1 },
  { sku: "BD-WEB", name: "Brackwater Display Web (yearly)", kind: "webfont_subscription", price: 9900, seats: 1 },
  {
    sku: "SG-DSK",
    name: "Saltgrass Grotesk Desktop Family (3 seats)",
    kind: "desktop_license",
    price: 24000,
    seats: 3,
  },
  { sku: "WS-DSK", name: "Wrenfold Script Desktop", kind: "desktop_license", price: 3900, seats: 1 },
] as const;
type Product = (typeof PRODUCTS)[number];

const FIRST = [
  "Amara",
  "Bastian",
  "Celine",
  "Dmitri",
  "Elif",
  "Farah",
  "Gideon",
  "Helena",
  "Idris",
  "Juno",
  "Kasimir",
  "Lena",
  "Mateo",
  "Noor",
  "Oskar",
  "Paloma",
  "Quentin",
  "Rosa",
  "Silas",
  "Tamsin",
  "Ulla",
  "Vikram",
  "Wren",
  "Ximena",
  "Yusuf",
  "Zora",
  "Anouk",
  "Bram",
  "Cosima",
  "Dario",
  "Esme",
  "Florian",
  "Greta",
  "Hugo",
  "Ines",
  "Jasper",
];
const LAST = [
  "Achterberg",
  "Baptiste",
  "Calloway",
  "Delacroix-Hart",
  "Eriksen",
  "Fairweather",
  "Galloway",
  "Hollis",
  "Ibarra",
  "Jansen",
  "Kowalczyk",
  "Lindgren",
  "Marchetti",
  "Nakashima",
  "Oyelaran",
  "Pemberton",
  "Quist",
  "Rasmussen",
  "Szabo",
  "Thornbury",
  "Underhill",
  "Valdivia",
  "Westergaard",
  "Yilmaz",
  "Zielinski",
  "Abara",
];
const DOMAINS = ["example.com", "example.org", "example.net"];
const CARDS = ["visa", "mastercard", "amex"];
const KEY_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const ORDER_NOTES = [
  "Please add PO number 4471 to the invoice.",
  "For the Riverside library rebrand.",
  "Gift for my sister's design studio.",
  "Need the OTF and WOFF2 files, please.",
  "Invoice should be addressed to the accounts team.",
  "Second license for our new hire.",
  "Using this for a self-published novel cover.",
  "Our studio is switching from another family to this one.",
];
const STAFF_NOTES = [
  "Sent a PDF invoice manually after the customer asked.",
  "Agency account: about a dozen designers, renews every year.",
  "Asked about an education discount; pointed to the pricing page.",
  "Customer confirmed a new billing email by phone.",
  "Follow up about web font domains next week.",
  "Explained the difference between desktop and web licenses.",
  "Customer reported an activation error; resolved after reinstall.",
];
const CREDIT_REASONS = [
  "Goodwill: activation trouble",
  "Courtesy for a late receipt",
  "Price match on a bundle promotion",
  "Referral reward",
];
const PARTIAL_REASONS = [
  "Partial refund: bundle discount applied after purchase",
  "Partial refund: price match",
  "Partial refund: customer downgraded seats",
];
const MESSAGE_TEMPLATES: { subject: string; body: string; reply: string }[] = [
  {
    subject: "Invoice for order {n}",
    body: "Hi, could you send an invoice for order {n} with our company address on it? Thanks, {first}",
    reply: "Hi {first},\n\nThe invoice for order {n} is on its way to this address.\n\nFieldmark Type",
  },
  {
    subject: "Activation on a new laptop",
    body: "I got a new laptop and the installer says I've hit the activation limit. Can you help me move it over?",
    reply:
      "Hi {first},\n\nWe've freed the seat your old laptop was using, so the installer will activate on the new one.\n\nFieldmark Type",
  },
  {
    subject: "Web font on a staging domain",
    body: "Can we use our web font subscription on our staging domain as well as production?",
    reply: "Hi {first},\n\nYes: a staging copy of the same site is covered by your subscription.\n\nFieldmark Type",
  },
  {
    subject: "Receipt never arrived",
    body: "I didn't get a receipt for order {n}. Could you resend it?",
    reply:
      "Hi {first},\n\nWe've resent the receipt for order {n}. Check your spam folder if it doesn't show up.\n\nFieldmark Type",
  },
  {
    subject: "Education pricing?",
    body: "Do you offer a discount for design students? I teach a typography class.",
    reply:
      "Hi {first},\n\nWe do. Reply with your school's name and we'll send the education price list.\n\nFieldmark Type",
  },
  {
    subject: "Language support",
    body: "Does {font} support Vietnamese and Polish? Planning a multilingual project.",
    reply: "Hi {first},\n\nThe full character set is listed on each font's page under Languages.\n\nFieldmark Type",
  },
  {
    subject: "Upgrade from desktop to web",
    body: "We bought the desktop license (order {n}) and now need it on our website too. What are the options?",
    reply:
      "Hi {first},\n\nThe web version is a separate yearly subscription; your desktop license from order {n} stays as it is.\n\nFieldmark Type",
  },
  {
    subject: "Change billing email",
    body: "Please send future receipts to my work address instead.",
    reply: "Hi {first},\n\nPlease reply with the address you'd like us to use and we'll update it.\n\nFieldmark Type",
  },
];

interface Rows {
  customers: Insertable<DB["customers"]>[];
  products: Insertable<DB["products"]>[];
  orders: Insertable<DB["orders"]>[];
  order_items: Insertable<DB["order_items"]>[];
  payments: Insertable<DB["payments"]>[];
  refunds: Insertable<DB["refunds"]>[];
  subscriptions: Insertable<DB["subscriptions"]>[];
  licenses: Insertable<DB["licenses"]>[];
  activations: Insertable<DB["activations"]>[];
  credits: Insertable<DB["credits"]>[];
  notes: Insertable<DB["notes"]>[];
  support_messages: Insertable<DB["support_messages"]>[];
  support_replies: Insertable<DB["support_replies"]>[];
}

export function anchorOf(asOf: string): number {
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(asOf) ? `${asOf}T00:00:00Z` : asOf);
  if (Number.isNaN(t)) throw new Error(`seed: invalid asOf ${asOf}`);
  return Date.parse(`${isoDate(new Date(t))}T00:00:00Z`);
}

/** Builds every row in memory. Exported for tests; seedStore inserts the result. */
export function buildSeedRows(storeId: string, opts: { asOf: string; seed?: number }): Rows {
  const rnd = mulberry32(opts.seed ?? 1);
  const base = anchorOf(opts.asOf);
  const int = (lo: number, hi: number) => lo + Math.floor(rnd() * (hi - lo + 1));
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rnd() * arr.length)]!;
  const chance = (p: number) => rnd() < p;
  const at = (daysAgo: number, h = 0, m = 0, s = 0) =>
    new Date(base - daysAgo * DAY_MS + ((h * 60 + m) * 60 + s) * 1000);
  const latest = (d: Date) => new Date(Math.min(d.getTime(), base - 3_600_000));
  const hex = (n: number) => Array.from({ length: n }, () => int(0, 15).toString(16)).join("");
  const usedKeys = new Set<string>();
  const licenseKey = () => {
    for (;;) {
      const g = () => Array.from({ length: 4 }, () => KEY_CHARS[int(0, KEY_CHARS.length - 1)]).join("");
      const k = `FMT-${g()}-${g()}-${g()}`;
      if (!usedKeys.has(k)) {
        usedKeys.add(k);
        return k;
      }
    }
  };

  const rows: Rows = {
    customers: [],
    products: [],
    orders: [],
    order_items: [],
    payments: [],
    refunds: [],
    subscriptions: [],
    licenses: [],
    activations: [],
    credits: [],
    notes: [],
    support_messages: [],
    support_replies: [],
  };

  // Products
  const productId = new Map<string, string>();
  for (const p of PRODUCTS) {
    const id = randomUUID();
    productId.set(p.sku, id);
    rows.products.push({
      id,
      store_id: storeId,
      sku: p.sku,
      name: p.name,
      kind: p.kind,
      price_cents: p.price,
      default_seats: p.seats,
    });
  }
  const bySku = (sku: string) => PRODUCTS.find((p) => p.sku === sku)!;

  // Customers
  interface Cust {
    id: string;
    name: string;
    email: string;
    first: string;
  }
  const fixtureCust = new Map<string, Cust>();
  for (const c of FIXTURE_CUSTOMERS) {
    const cust = { id: randomUUID(), name: c.name, email: c.email, first: c.name.split(" ")[0]! };
    fixtureCust.set(c.key, cust);
    rows.customers.push({ id: cust.id, store_id: storeId, name: c.name, email: c.email, created_at: at(c.since, 9) });
  }
  const takenNames = new Set(FIXTURE_CUSTOMERS.map((c) => c.name));
  const takenEmails = new Set(FIXTURE_CUSTOMERS.map((c) => c.email));
  const randomCust: Cust[] = [];
  while (rows.customers.length < SEED_CUSTOMER_COUNT) {
    const first = pick(FIRST);
    const last = pick(LAST);
    const name = `${first} ${last}`;
    if (takenNames.has(name)) continue;
    const local = last.toLowerCase().replace(/[^a-z]/g, "");
    const style = int(0, 2);
    const user =
      style === 0
        ? `${first.toLowerCase()}.${local}`
        : style === 1
          ? `${first[0]!.toLowerCase()}${local}`
          : `${first.toLowerCase()}`;
    const email = `${user}@${style === 2 ? `${local}studio.` : ""}${pick(DOMAINS)}`;
    if (takenEmails.has(email)) continue;
    takenNames.add(name);
    takenEmails.add(email);
    const cust = { id: randomUUID(), name, email, first };
    randomCust.push(cust);
    rows.customers.push({
      id: cust.id,
      store_id: storeId,
      name,
      email,
      created_at: at(int(155, 400), int(7, 21), int(0, 59)),
    });
  }

  // Orders: fixtures keep their numbers; random orders fill the rest in date order.
  interface Pay {
    id: string;
    amount: number;
    refunded: number;
  }
  interface OrderPlan {
    id: string;
    number: number;
    cust: Cust;
    createdAt: Date;
    total: number;
    payments: Pay[];
    licenseIds: string[];
    subIds: string[];
  }
  const byNumber = new Map<number, OrderPlan>();
  const fixtureNumbers = new Set(FIXTURE_ORDERS.map((o) => o.number));

  const addItem = (
    order: OrderPlan,
    product: Product,
    quantity: number,
    license: { key: string; machines: string[]; status: "active" | "revoked" } | null,
    sub: { status: "active" | "canceled"; cancelAtPeriodEnd: boolean; canceledAt: Date | null } | null,
  ) => {
    const itemId = randomUUID();
    const seats = product.kind === "desktop_license" ? product.seats * quantity : 1;
    rows.order_items.push({
      id: itemId,
      store_id: storeId,
      order_id: order.id,
      product_id: productId.get(product.sku)!,
      quantity,
      unit_price_cents: product.price,
      seats,
    });
    if (product.kind === "desktop_license" && license) {
      const licenseId = randomUUID();
      order.licenseIds.push(licenseId);
      rows.licenses.push({
        id: licenseId,
        store_id: storeId,
        order_item_id: itemId,
        customer_id: order.cust.id,
        key: license.key,
        seats,
        status: license.status,
        revoked_at: null,
      });
      license.machines.forEach((machine, i) => {
        rows.activations.push({
          id: randomUUID(),
          store_id: storeId,
          license_id: licenseId,
          machine,
          activated_at: latest(new Date(order.createdAt.getTime() + (i + 1) * 3_600_000 * 5)),
          deactivated_at: null,
        });
      });
    }
    if (product.kind === "webfont_subscription" && sub) {
      const subId = randomUUID();
      order.subIds.push(subId);
      const start = isoDate(order.createdAt);
      rows.subscriptions.push({
        id: subId,
        store_id: storeId,
        customer_id: order.cust.id,
        product_id: productId.get(product.sku)!,
        order_id: order.id,
        price_cents: product.price,
        status: sub.status,
        cancel_at_period_end: sub.cancelAtPeriodEnd,
        current_period_start: start,
        current_period_end: addDays(start, 365),
        canceled_at: sub.canceledAt,
      });
    }
  };
  const addPayment = (order: OrderPlan, amount: number, capturedAt: Date, method: string, ref: string) => {
    const pay = { id: randomUUID(), amount, refunded: 0 };
    order.payments.push(pay);
    rows.payments.push({
      id: pay.id,
      store_id: storeId,
      order_id: order.id,
      amount_cents: amount,
      method,
      processor_ref: ref,
      captured_at: capturedAt,
    });
    return pay;
  };
  const addRefund = (pay: Pay, amount: number, reason: string, createdAt: Date) => {
    const amt = Math.min(amount, pay.amount - pay.refunded); // never over-refund (D2), even in seed data
    if (amt <= 0) return;
    pay.refunded += amt;
    rows.refunds.push({
      id: randomUUID(),
      store_id: storeId,
      payment_id: pay.id,
      amount_cents: amt,
      reason,
      pending_action_id: null,
      created_at: createdAt,
    });
  };
  const pushOrder = (o: OrderPlan, note: string | null) => {
    byNumber.set(o.number, o);
    rows.orders.push({
      id: o.id,
      store_id: storeId,
      number: o.number,
      customer_id: o.cust.id,
      total_cents: o.total,
      currency: "USD",
      note,
      created_at: o.createdAt,
    });
  };

  // Fixture orders
  for (const f of FIXTURE_ORDERS) {
    const product = bySku(f.sku);
    const o: OrderPlan = {
      id: randomUUID(),
      number: f.number,
      cust: fixtureCust.get(f.customer)!,
      createdAt: at(f.daysAgo, f.time[0], f.time[1]),
      total: product.price * f.quantity,
      payments: [],
      licenseIds: [],
      subIds: [],
    };
    pushOrder(o, f.note ?? null);
    addItem(
      o,
      product,
      f.quantity,
      f.license ? { ...f.license, status: "active" } : null,
      f.subscription
        ? { status: "active", cancelAtPeriodEnd: f.subscription.cancelAtPeriodEnd, canceledAt: null }
        : null,
    );
    for (const p of f.payments)
      addPayment(o, o.total, new Date(o.createdAt.getTime() + p.offsetSec * 1000), p.method, p.ref);
  }

  // Random orders
  const randomCount = SEED_ORDER_COUNT - FIXTURE_ORDERS.length;
  const times = Array.from({ length: randomCount }, () => base - Math.round((1 + rnd() * 149) * 86_400) * 1000).sort(
    (a, b) => a - b,
  );
  let nextNumber = FIRST_ORDER_NUMBER;
  const randomOrders: OrderPlan[] = [];
  const machineFor = (first: string, i: number) => {
    const f = first.toLowerCase();
    return pick([
      `${f}-macbook-pro`,
      `${first}'s iMac`,
      `STUDIO-PC-0${i + 1}`,
      `${f}-mbp-2024`,
      "Design Mac mini",
      `${f}-workstation`,
    ]);
  };
  const subscribed = new Set<string>();
  for (const t of times) {
    while (fixtureNumbers.has(nextNumber)) nextNumber++;
    const cust = pick(randomCust);
    const o: OrderPlan = {
      id: randomUUID(),
      number: nextNumber++,
      cust,
      createdAt: new Date(t),
      total: 0,
      payments: [],
      licenseIds: [],
      subIds: [],
    };
    const itemCount = chance(0.2) ? 2 : 1;
    const chosen: { product: Product; quantity: number }[] = [];
    while (chosen.length < itemCount) {
      let product = pick(PRODUCTS);
      if (product.kind === "webfont_subscription" && (chance(0.4) || subscribed.has(`${cust.id}:${product.sku}`))) {
        product = pick(PRODUCTS.filter((p) => p.kind === "desktop_license"));
      }
      if (chosen.some((c) => c.product.sku === product.sku)) continue;
      const quantity = product.kind === "desktop_license" ? pick([1, 1, 1, 1, 1, 1, 1, 2, 2, 3]) : 1;
      if (product.kind === "webfont_subscription") subscribed.add(`${cust.id}:${product.sku}`);
      chosen.push({ product, quantity });
    }
    o.total = chosen.reduce((s, c) => s + c.product.price * c.quantity, 0);
    pushOrder(o, chance(0.05) ? pick(ORDER_NOTES) : null);
    for (const c of chosen) {
      const seats = c.product.seats * c.quantity;
      const used = c.product.kind === "desktop_license" ? int(0, seats) : 0;
      addItem(
        o,
        c.product,
        c.quantity,
        {
          key: licenseKey(),
          machines: Array.from({ length: used }, (_, i) => machineFor(cust.first, i)),
          status: "active",
        },
        { status: "active", cancelAtPeriodEnd: false, canceledAt: null },
      );
    }
    addPayment(
      o,
      o.total,
      new Date(t + int(5, 90) * 1000),
      `${pick(CARDS)} •••• ${String(int(0, 9999)).padStart(4, "0")}`,
      `ch_${hex(20)}`,
    );
    randomOrders.push(o);
  }

  // Events on random orders: duplicates (already refunded), full refunds, partial refunds.
  const shuffled = [...randomOrders];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = int(0, i);
    [shuffled[i], shuffled[j]] = [shuffled[j]!, shuffled[i]!];
  }
  const touched = new Set<string>();
  const takeOrders = (n: number, ok: (o: OrderPlan) => boolean) => {
    const out: OrderPlan[] = [];
    for (const o of shuffled) {
      if (out.length >= n) break;
      if (touched.has(o.id) || !ok(o)) continue;
      touched.add(o.id);
      out.push(o);
    }
    return out;
  };
  const ageDays = (o: OrderPlan) => (base - o.createdAt.getTime()) / DAY_MS;
  for (const o of takeOrders(2, (x) => ageDays(x) > 40)) {
    const first = rows.payments.find((p) => p.id === o.payments[0]!.id)!;
    const dup = addPayment(
      o,
      o.total,
      new Date(o.createdAt.getTime() + int(100, 400) * 1000),
      first.method,
      `ch_${hex(20)}`,
    );
    addRefund(dup, dup.amount, "Duplicate charge", latest(at(ageDays(o) - int(1, 3))));
  }
  const revokeAt = new Map<string, Date>();
  for (const o of takeOrders(4, (x) => ageDays(x) > 5)) {
    const when = latest(at(ageDays(o) - int(1, 4)));
    addRefund(
      o.payments[0]!,
      o.total,
      pick(["Customer bought the wrong family", "Refund requested within 30 days"]),
      when,
    );
    for (const id of o.licenseIds) revokeAt.set(id, when);
    for (const id of o.subIds) {
      const s = rows.subscriptions.find((x) => x.id === id)!;
      s.status = "canceled";
      s.canceled_at = when;
    }
  }
  for (const o of takeOrders(8, (x) => ageDays(x) > 3)) {
    const pct = pick([10, 20, 25, 50]);
    addRefund(
      o.payments[0]!,
      Math.floor((o.total * pct) / 100),
      pick(PARTIAL_REASONS),
      latest(at(ageDays(o) - int(1, 3))),
    );
  }
  for (const l of rows.licenses) {
    const when = revokeAt.get(l.id!);
    if (!when) continue;
    l.status = "revoked";
    l.revoked_at = when;
    for (const a of rows.activations) if (a.license_id === l.id) a.deactivated_at = when;
  }
  // Random subscription states (fixtures and fully refunded ones are left alone).
  for (const o of randomOrders) {
    for (const id of o.subIds) {
      const s = rows.subscriptions.find((x) => x.id === id)!;
      if (s.status === "canceled") continue;
      const r = rnd();
      if (r < 0.15) s.cancel_at_period_end = true;
      else if (r < 0.27 && ageDays(o) > 10) {
        const when = latest(at(ageDays(o) - int(5, Math.floor(ageDays(o)) - 1)));
        s.status = "canceled";
        s.canceled_at = when;
        const p = proration(s.price_cents!, s.current_period_start!, s.current_period_end!, when);
        addRefund(o.payments[0]!, p.refundCents, "Prorated refund: subscription canceled early", when);
      }
    }
  }
  // A few deactivated (historic) activations on active random licenses.
  for (const l of rows.licenses) {
    if (l.status !== "active" || chance(0.85)) continue;
    if (FIXTURE_ORDERS.some((f) => f.license?.key === l.key)) continue;
    const o = randomOrders.find((x) => x.licenseIds.includes(l.id!));
    if (!o) continue;
    rows.activations.push({
      id: randomUUID(),
      store_id: storeId,
      license_id: l.id!,
      machine: `${o.cust.first.toLowerCase()}-old-laptop`,
      activated_at: latest(new Date(o.createdAt.getTime() + 3_600_000)),
      deactivated_at: latest(new Date(o.createdAt.getTime() + 20 * DAY_MS)),
    });
  }

  // Fixture refunds, credits, messages, notes.
  for (const r of FIXTURE_REFUNDS) {
    addRefund(byNumber.get(r.orderNumber)!.payments[0]!, r.amountCents, r.reason, at(r.daysAgo, 11, 30));
  }
  for (const c of FIXTURE_CREDITS) {
    rows.credits.push({
      id: randomUUID(),
      store_id: storeId,
      customer_id: fixtureCust.get(c.customer)!.id,
      amount_cents: c.amountCents,
      reason: c.reason,
      pending_action_id: null,
      created_at: at(c.daysAgo, 15),
    });
  }
  for (const m of FIXTURE_SUPPORT_MESSAGES) {
    rows.support_messages.push({
      id: randomUUID(),
      store_id: storeId,
      customer_id: fixtureCust.get(m.customer)!.id,
      subject: m.subject,
      body: m.body,
      received_at: at(m.daysAgo, 8, 15),
    });
  }
  for (const n of FIXTURE_NOTES) {
    const o = byNumber.get(n.orderNumber)!;
    rows.notes.push({
      id: randomUUID(),
      store_id: storeId,
      customer_id: fixtureCust.get(n.customer)!.id,
      order_id: o.id,
      author: "staff",
      body: n.body,
      created_at: latest(new Date(o.createdAt.getTime() + 2 * DAY_MS)),
    });
  }

  // Random credits, staff notes, support messages.
  const creditCustomers = new Set<Cust>();
  while (creditCustomers.size < 5) creditCustomers.add(pick(randomCust));
  for (const c of creditCustomers) {
    rows.credits.push({
      id: randomUUID(),
      store_id: storeId,
      customer_id: c.id,
      amount_cents: pick([500, 1000, 1500, 2000, 2500]),
      reason: pick(CREDIT_REASONS),
      pending_action_id: null,
      created_at: at(int(2, 120), int(9, 17)),
    });
  }
  for (let i = 0; i < 14; i++) {
    const o = pick(randomOrders);
    rows.notes.push({
      id: randomUUID(),
      store_id: storeId,
      customer_id: o.cust.id,
      order_id: chance(0.6) ? o.id : null,
      author: "staff",
      body: pick(STAFF_NOTES),
      created_at: latest(new Date(o.createdAt.getTime() + int(1, 10) * DAY_MS)),
    });
  }
  const recent = randomOrders.filter((o) => ageDays(o) < 60);
  // D16: the story fixtures above stay open (they are what staff draft replies to). Random messages
  // a week old or more are history: answered by staff with a stored reply, or (every fourth) closed
  // without one. Status comes from the message's age and position, not from extra random draws, so
  // the customers, orders and message texts of a seed are the same as before statuses existed.
  const HISTORY_DAYS = 7;
  const history: SeedHistoryEntry[] = [];
  for (let i = 0; i < 24; i++) {
    const o = pick(recent);
    const tpl = pick(MESSAGE_TEMPLATES);
    // One font draw for the subject and one for the body, in that order (the draw sequence is part of the seed).
    const font = () => pick(PRODUCTS).name.split(" ").slice(0, 2).join(" ");
    const fill = (s: string, f = "") =>
      s.replaceAll("{n}", String(o.number)).replaceAll("{first}", o.cust.first).replaceAll("{font}", f);
    const subject = fill(tpl.subject, font());
    const body = fill(tpl.body, font());
    const received = latest(new Date(Math.max(o.createdAt.getTime() + DAY_MS, base - int(1, 40) * DAY_MS)));
    const message: Insertable<DB["support_messages"]> & { id: string } = {
      id: randomUUID(),
      store_id: storeId,
      customer_id: o.cust.id,
      subject,
      body,
      received_at: received,
    };
    rows.support_messages.push(message);
    const handledAt = latest(new Date(received.getTime() + DAY_MS));
    const answer = () => {
      message.status = "answered";
      message.answered_by = "staff";
      message.answered_at = handledAt;
      const text = fill(tpl.reply);
      rows.support_replies.push({
        id: randomUUID(),
        store_id: storeId,
        message_id: message.id,
        pending_action_id: null,
        outbox_email_id: null, // seeded history: sent before this store had an outbox
        to_email: o.cust.email,
        subject: `Re: ${subject}`,
        drafted_body: text,
        sent_body: text,
        sent_by: "staff",
        created_at: handledAt,
      });
    };
    history.push({ received, isOpen: () => (message.status ?? "open") === "open", answer });
    if (base - received.getTime() < HISTORY_DAYS * DAY_MS) continue;
    if (i % 4 === 3) {
      message.status = "closed";
      message.closed_by = "staff";
      message.closed_at = handledAt;
    } else {
      answer();
    }
  }
  // Every seed has at least one answered message with a stored reply.
  if (rows.support_replies.length === 0) answerOldestOpen(history);
  return rows;
}

export interface SeedHistoryEntry {
  received: Date;
  isOpen: () => boolean;
  answer: () => void;
}

/**
 * Answers the oldest message that is still open. A closed one is skipped: answering it would leave
 * closed_by/closed_at on an answered row, which the status check constraint rejects (D16).
 * Returns false when no message is open. Test: test/seed.test.ts.
 */
export function answerOldestOpen(history: readonly SeedHistoryEntry[]): boolean {
  const oldest = history.filter((h) => h.isOpen()).sort((a, b) => a.received.getTime() - b.received.getTime())[0];
  if (!oldest) return false;
  oldest.answer();
  return true;
}

const CHUNK = 500;

export async function seedStore(db: Database, opts: SeedOptions): Promise<{ storeId: string }> {
  return db.transaction().execute(async (trx) => {
    const store = await trx
      .insertInto("stores")
      .values({
        name: opts.name ?? "Fieldmark Type",
        is_demo: opts.isDemo ?? false,
        expires_at: opts.expiresAt ?? null,
        agent_level: opts.agentLevel ?? "draft_only",
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const rows = buildSeedRows(store.id, opts);
    const order: (keyof Rows)[] = [
      "customers",
      "products",
      "orders",
      "order_items",
      "payments",
      "refunds",
      "subscriptions",
      "licenses",
      "activations",
      "credits",
      "notes",
      "support_messages",
      "support_replies",
    ];
    for (const table of order) {
      const list = rows[table] as unknown[];
      for (let i = 0; i < list.length; i += CHUNK) {
        // `table` is a union, so Kysely can't relate it to the rows; each list holds that table's rows.
        await trx
          .insertInto(table as "customers")
          .values(list.slice(i, i + CHUNK) as Insertable<DB["customers"]>[])
          .execute();
      }
    }
    if (opts.experiment) await seedDemoExperiment(trx, store.id, new Date(anchorOf(opts.asOf)));
    return { storeId: store.id };
  });
}

/**
 * Deletes demo stores whose expires_at has passed (cascades to all their rows). run_events is
 * append-only; its trigger allows deletes only with deskhand.purging = 'on' in the transaction.
 */
export async function purgeExpiredStores(db: Database, now: Date): Promise<{ purged: string[] }> {
  return db.transaction().execute(async (trx) => {
    await sql`set local deskhand.purging = 'on'`.execute(trx);
    const rows = await trx
      .deleteFrom("stores")
      .where("is_demo", "=", true)
      .where("expires_at", "is not", null)
      .where("expires_at", "<", now)
      .returning("id")
      .execute();
    return { purged: rows.map((r) => r.id) };
  });
}
