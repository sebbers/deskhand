/**
 * The support simulator CLI (PHASE3 step 2):
 *
 *   npm run simulate -- --provider fake                    # reference trajectories, free (what CI checks)
 *   npm run simulate -- --provider anthropic --model <id> --k 3 [--yes]
 *   npm run simulate -- --provider fake --category injection --tasks 'inject-*'
 *
 * The same command line as `npm run eval` (cli.ts): provider and model flags, cost estimate and
 * confirmation for paid providers, spend cap, database, --judge (off by default). It runs the
 * ticket set in evals/tickets instead of the eval tasks, --category takes a ticket type, and the
 * summary is the simulator's (sim-report.ts). A real-model run needs no code change.
 */
import { TICKETS, TICKET_TASKS } from "../tickets/index.js";
import { runCli } from "./cli.js";
import { simTerminalSummary, simulatorSection } from "./sim-report.js";
import { TICKET_CATEGORIES } from "./ticket.js";

const categoryById = new Map(TICKETS.map((t) => [t.id, t.category]));

runCli({
  filePrefix: "sim",
  noun: "tickets",
  all: TICKET_TASKS,
  categories: TICKET_CATEGORIES,
  categoryOf: (task) => categoryById.get(task.id) ?? "",
  finish: (report, tasks) => ({
    ...report,
    simulator: simulatorSection(TICKETS.filter((t) => tasks.some((task) => task.id === t.id))),
  }),
  summary: (report) => simTerminalSummary(report),
});
