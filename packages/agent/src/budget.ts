/**
 * D9 daily spend cap: before each model call, the run asks whether today's spend (all runs since
 * UTC midnight, from the runs table) is under the cap. The cap comes from the environment
 * (DESKHAND_DAILY_SPEND_CAP_MICROS); unset means no cap. Tests: test/loop.test.ts ("spend cap").
 */
import type { Database } from "@deskhand/store";
import { spendSince } from "./db.js";
import type { Budget } from "./loop.js";

export function dailySpendBudget(db: Database, opts: { capMicros: number; clock?: () => Date }): Budget {
  return {
    async check() {
      const now = (opts.clock ?? (() => new Date()))();
      const midnight = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
      const spent = await spendSince(db, midnight);
      if (spent < opts.capMicros) return { allowed: true };
      return {
        allowed: false,
        message: "Today's spending limit for model calls has been reached. Try again tomorrow.",
      };
    },
  };
}

/** The cap from DESKHAND_DAILY_SPEND_CAP_MICROS, or null when unset. */
export function spendCapFromEnv(env: NodeJS.ProcessEnv = process.env): number | null {
  const raw = env.DESKHAND_DAILY_SPEND_CAP_MICROS;
  if (!raw) return null;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) throw new Error("DESKHAND_DAILY_SPEND_CAP_MICROS must be a whole number");
  return n;
}
