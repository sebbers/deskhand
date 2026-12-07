/**
 * The command line shared by the eval run (run.ts, `npm run eval`) and the support simulator
 * (simulate.ts, `npm run simulate`): the same flags, cost estimate, database handling, spend cap
 * and report file, over a different set of tasks and with a different summary.
 *
 *   --provider fake|anthropic|openai [--model <id>] [--effort <e>] [--k 3]
 *     [--tasks <id,glob*>] [--category <c>] [--concurrency 4] [--out <file>.json]
 *     [--max-turns 12] [--max-output-tokens 4096] [--timeout-s 300]
 *     [--fake-script reference|null|wrong:<name>|wrong:*] [--judge <provider>:<model>]
 *     [--database-url <url>] [--temp-db] [--no-trajectories] [--est-input-tokens <n>] [--yes]
 *
 * Database: every attempt seeds its own store in one eval database: --database-url, else
 * EVAL_DATABASE_URL, else postgres://localhost:5434/deskhand_eval (created and migrated if needed).
 * Runs and traces stay there, so a report's runIds can be opened later. --temp-db uses a throwaway
 * database instead (dropped at the end).
 *
 * Real providers cost money: the CLI prints a worst-case cost and needs --yes (or a "y" at an
 * interactive prompt). The daily spend cap (DESKHAND_DAILY_SPEND_CAP_MICROS, D9) is checked before
 * every model call against runs in the eval database and, when DATABASE_URL is set, the app
 * database too; hitting it stops the run (remaining attempts are not started).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { sql } from "kysely";
import {
  createPricing,
  createProvider,
  DEFAULT_MAX_OUTPUT_TOKENS,
  DEFAULT_MAX_TURNS,
  DEFAULT_MODELS,
  dailySpendBudget,
  pricingConfigFromEnv,
  spendCapFromEnv,
  type Budget,
  type ProviderName,
} from "@deskhand/agent";
import { createDb, createPool, loadDotEnv, migrate, type Database } from "@deskhand/store";
import { createTestDb } from "@deskhand/store/testing";
import { providerJudge } from "./judge.js";
import { formatMicros, userPath } from "./report.js";
import { estimateMaxCostMicros, fakeFor, runEval, scriptFor, selectTasks, type FakeScriptChoice } from "./runner.js";
import type { EvalReport, Task } from "./types.js";

/** What differs between `npm run eval` and `npm run simulate`. */
export interface CliSpec {
  /** Prefix of the default report file name ("" for the eval run, "sim" for the simulator). */
  filePrefix: string;
  /** "tasks" or "tickets", for messages. */
  noun: string;
  all: readonly Task[];
  /** Values --category accepts, and the category of a task for that filter. */
  categories: readonly string[];
  categoryOf: (task: Task) => string;
  /** Adds to the report before it is written (the simulator attaches its ticket data). */
  finish?: (report: EvalReport, tasks: readonly Task[]) => EvalReport;
  summary: (report: EvalReport) => string;
}

const EVALS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const DEFAULT_EVAL_DB = "postgres://localhost:5434/deskhand_eval";

function int(name: string, raw: string | undefined, def: number, min = 1): number {
  if (raw === undefined) return def;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < min) throw new Error(`--${name} must be a whole number ≥ ${min}`);
  return n;
}

/** Creates the eval database if it doesn't exist, then migrates it. */
async function ensureDatabase(url: string): Promise<void> {
  const target = new URL(url);
  const name = target.pathname.slice(1);
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`unsupported database name ${name}`);
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const pool = createPool(admin.toString(), 1);
  const adminDb = createDb(pool);
  try {
    const exists = await sql`select 1 from pg_database where datname = ${name}`.execute(adminDb);
    if (!exists.rows.length) await sql.raw(`create database ${name}`).execute(adminDb);
  } finally {
    await adminDb.destroy();
  }
  await migrate(url);
}

function combine(budgets: Budget[]): Budget {
  return {
    async check() {
      for (const b of budgets) {
        const d = await b.check();
        if (!d.allowed) return d;
      }
      return { allowed: true };
    },
  };
}

async function confirm(question: string): Promise<boolean> {
  if (!process.stdin.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return /^y(es)?$/i.test((await rl.question(question)).trim());
  } finally {
    rl.close();
  }
}

async function main(spec: CliSpec): Promise<number> {
  loadDotEnv();
  const { values } = parseArgs({
    options: {
      provider: { type: "string", default: "fake" },
      model: { type: "string" },
      effort: { type: "string" },
      k: { type: "string" },
      tasks: { type: "string" },
      category: { type: "string" },
      concurrency: { type: "string" },
      out: { type: "string" },
      "max-turns": { type: "string" },
      "max-output-tokens": { type: "string" },
      "timeout-s": { type: "string" },
      "fake-script": { type: "string", default: "reference" },
      judge: { type: "string" },
      "database-url": { type: "string" },
      "temp-db": { type: "boolean", default: false },
      "no-trajectories": { type: "boolean", default: false },
      "est-input-tokens": { type: "string" },
      yes: { type: "boolean", short: "y", default: false },
    },
  });

  const providerName = values.provider as ProviderName;
  if (!(providerName in DEFAULT_MODELS)) throw new Error("--provider must be fake, anthropic or openai");
  const model = values.model ?? process.env.DESKHAND_MODEL ?? DEFAULT_MODELS[providerName];
  if (!model) throw new Error(`--model is required for --provider ${providerName}`);
  if (values.category && !spec.categories.includes(values.category)) {
    throw new Error(`--category must be one of ${spec.categories.join(", ")}`);
  }
  const k = int("k", values.k, 3);
  const concurrency = int("concurrency", values.concurrency, 4);
  const maxTurns = int("max-turns", values["max-turns"], DEFAULT_MAX_TURNS);
  const maxOutputTokens = int(
    "max-output-tokens",
    values["max-output-tokens"] ?? process.env.DESKHAND_MAX_OUTPUT_TOKENS,
    DEFAULT_MAX_OUTPUT_TOKENS,
  );
  const timeoutMs = int("timeout-s", values["timeout-s"], 300) * 1000;
  const fakeScript = values["fake-script"] as FakeScriptChoice;
  if (!/^(reference|null|wrong:.+)$/.test(fakeScript))
    throw new Error("--fake-script: reference, null or wrong:<name>");

  let tasks = selectTasks(spec.all, { tasks: values.tasks }).filter(
    (t) => !values.category || spec.categoryOf(t) === values.category,
  );
  if (providerName === "fake") tasks = tasks.filter((t) => scriptFor(t, fakeScript) !== null);
  if (!tasks.length) throw new Error(`no ${spec.noun} selected`);

  const env = process.env;
  const judgeSpec = values.judge?.split(":");
  const paid = providerName !== "fake" || (judgeSpec !== undefined && judgeSpec[0] !== "fake");

  if (paid) {
    const pricing = createPricing(pricingConfigFromEnv(env));
    const lines: string[] = [];
    let total = 0;
    if (providerName !== "fake") {
      const price = pricing.priceFor(model);
      if (!price) throw new Error(`no price for ${model}: set DESKHAND_PRICES (see packages/agent/src/pricing.ts)`);
      const est = estimateMaxCostMicros({
        tasks,
        k,
        maxTurns,
        maxOutputTokens,
        price,
        inputTokensPerTurn: values["est-input-tokens"]
          ? int("est-input-tokens", values["est-input-tokens"], 1)
          : undefined,
      });
      total += est.micros;
      lines.push(
        `agent: ${tasks.length} ${spec.noun} × k=${k}, up to ${est.turns} model turns × (${est.inputTokensPerTurn} input + ` +
          `${maxOutputTokens} output tokens) on ${model}: at most ${formatMicros(est.micros)}`,
      );
    }
    if (judgeSpec && judgeSpec[0] !== "fake") {
      const price = pricing.priceFor(judgeSpec[1] ?? "");
      if (!price) throw new Error(`no price for judge model ${judgeSpec[1]}`);
      const judged = tasks.filter((t) => t.rubric?.length).length * k;
      const micros = Math.ceil((judged * (6000 * price.input + 1024 * price.output)) / 1_000_000);
      total += micros;
      lines.push(`judge: ${judged} gradings on ${judgeSpec[1]}: at most ${formatMicros(micros)}`);
    }
    console.log(`Estimated worst-case cost (no caching, every turn at the limits):\n  ${lines.join("\n  ")}`);
    console.log(`  total: at most ${formatMicros(total)}`);
    const cap = spendCapFromEnv(env);
    console.log(cap === null ? "  daily spend cap: not set" : `  daily spend cap: ${formatMicros(cap)} (D9)`);
    if (!values.yes && !(await confirm("Proceed? [y/N] "))) {
      console.error("Not run. Pass --yes to run against a paid provider.");
      return 2;
    }
  }

  // Database
  let db: Database;
  let cleanup: () => Promise<void>;
  if (values["temp-db"]) {
    const t = await createTestDb();
    db = t.db;
    cleanup = t.drop;
  } else {
    const url = values["database-url"] ?? env.EVAL_DATABASE_URL ?? DEFAULT_EVAL_DB;
    await ensureDatabase(url);
    const pool = createPool(url, concurrency * 2 + 4);
    db = createDb(pool);
    cleanup = () => pool.end();
  }
  const extra: { end: () => Promise<void> }[] = [];
  try {
    const budgets: Budget[] = [];
    const cap = spendCapFromEnv(env);
    if (cap !== null) {
      budgets.push(dailySpendBudget(db, { capMicros: cap }));
      if (env.DATABASE_URL) {
        const appPool = createPool(env.DATABASE_URL, 2);
        extra.push(appPool);
        budgets.push(dailySpendBudget(createDb(appPool), { capMicros: cap }));
      }
    }

    const judge =
      judgeSpec && judgeSpec.length === 2
        ? {
            judge: providerJudge(createProvider({ provider: judgeSpec[0] as ProviderName, model: judgeSpec[1]!, env })),
            provider: judgeSpec[0]!,
            model: judgeSpec[1]!,
          }
        : null;
    if (values.judge && !judge) throw new Error("--judge must be <provider>:<model>");

    const effort = values.effort ?? env.DESKHAND_EFFORT ?? null;
    const shared =
      providerName === "fake"
        ? null
        : createProvider({ provider: providerName, model, effort: effort ?? undefined, env });
    let done = 0;
    const total = tasks.length * k;
    const raw = await runEval({
      db,
      tasks,
      k,
      concurrency,
      provider: {
        name: providerName,
        model,
        effort,
        make: (task) => shared ?? fakeFor(task, fakeScript),
      },
      fakeScript: providerName === "fake" ? fakeScript : null,
      maxTurns,
      maxOutputTokens,
      budget: budgets.length ? combine(budgets) : undefined,
      timeoutMs,
      judge,
      keepEvents: !values["no-trajectories"],
      onAttempt: (a) => {
        done++;
        process.stderr.write(`[${done}/${total}] ${a.taskId} #${a.attempt + 1}: ${a.status}\n`);
      },
    });

    const report = spec.finish ? spec.finish(raw, tasks) : raw;
    const stamp = report.createdAt.replace(/[:.]/g, "-");
    const out = values.out
      ? userPath(values.out)
      : join(
          EVALS_DIR,
          "reports",
          `${spec.filePrefix ? `${spec.filePrefix}-` : ""}${stamp}-${providerName}-${model.replace(/[^\w.-]/g, "_")}.json`,
        );
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(report, null, 2));
    console.log(spec.summary(report));
    console.log(`\nReport: ${out}`);
    if (report.attempts.length < total)
      console.log(`Stopped early: ${total - report.attempts.length} attempts not run (spend cap).`);
    return report.attempts.every((a) => a.status === "pass") ? 0 : 1;
  } finally {
    for (const p of extra) await p.end();
    await cleanup();
  }
}

/** Runs the command line and exits: 0 when every attempt passed, 1 when not, 2 when it could not run. */
export function runCli(spec: CliSpec): void {
  main(spec).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(err instanceof Error ? err.message : err);
      process.exit(2);
    },
  );
}
