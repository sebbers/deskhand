/**
 * The eval CLI: `npm run eval -- --provider fake|anthropic|openai [...]`. Flags, database, cost
 * estimate and spend cap are in cli.ts; this file says which tasks run and how they are summarized.
 */
import { TASKS } from "../tasks/index.js";
import { runCli } from "./cli.js";
import { terminalSummary } from "./report.js";
import { CATEGORIES } from "./types.js";

runCli({
  filePrefix: "",
  noun: "tasks",
  all: TASKS,
  categories: CATEGORIES,
  categoryOf: (task) => task.category,
  summary: (report) => terminalSummary(report),
});
