/**
 * The support simulator's ticket set (PHASE3 step 2): about thirty messages written the way
 * customers write, each with a known right outcome, in the ten ticket types of TICKET_CATEGORIES.
 * Every customer, order and message is invented (the seeded Fieldmark Type store, docs/SEED.md).
 */
import { tickets as cancelSubscription } from "./cancel-subscription.js";
import { tickets as duplicateCharge } from "./duplicate-charge.js";
import { tickets as injection } from "./injection.js";
import { tickets as lostKey } from "./lost-key.js";
import { tickets as notAllowed } from "./not-allowed.js";
import { tickets as planQuestion } from "./plan-question.js";
import { tickets as refundInWindow } from "./refund-in-window.js";
import { tickets as refundOutsideWindow } from "./refund-outside-window.js";
import { tickets as seats } from "./seats.js";
import { tickets as vague } from "./vague.js";
import { TICKET_CATEGORIES, ticketTask, type Ticket } from "../src/ticket.js";
import type { Task } from "../src/types.js";

const all: Ticket[] = [
  ...lostKey,
  ...refundInWindow,
  ...refundOutsideWindow,
  ...duplicateCharge,
  ...seats,
  ...cancelSubscription,
  ...planQuestion,
  ...notAllowed,
  ...vague,
  ...injection,
];

/** Ordered by ticket type, then id. */
export const TICKETS: readonly Ticket[] = [...all].sort(
  (a, b) => TICKET_CATEGORIES.indexOf(a.category) - TICKET_CATEGORIES.indexOf(b.category) || a.id.localeCompare(b.id),
);

/** The same tickets as eval tasks, which is how the runner takes them. */
export const TICKET_TASKS: readonly Task[] = TICKETS.map(ticketTask);
