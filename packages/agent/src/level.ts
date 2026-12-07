/**
 * D18: the store's agent level, enforced in one place for every way a tool call arrives.
 *
 *   draft_only             read tools and reply_to_customer (which still waits for a person, D14)
 *   actions_with_approval  every tool; guarded ones wait for a person (D4)
 *
 * The loop (loop.ts runToolCall) and the MCP server (apps/api/src/mcp/server.ts) both call
 * agentLevelRefusal before a write runs or a guarded action is proposed. A refused call changes
 * nothing, creates no pending action, and goes back to the model as an error it can read and
 * explain. The level is read from the store on each call, so changing it takes effect at once.
 * Approving an action that was proposed earlier is a person's decision and is not checked here.
 * Tests: packages/agent/test/support.test.ts ("agent level"), apps/api/test/support.test.ts.
 */
import { getAgentLevel, type AgentLevel, type Database } from "@deskhand/store";
import type { ToolDef } from "./types.js";

/** Write or guarded tools that stay available at draft_only. */
export const DRAFT_ONLY_TOOLS: ReadonlySet<string> = new Set(["reply_to_customer"]);

export const AGENT_LEVEL_ERROR = "agent_level";

export function toolAllowedAtLevel(level: AgentLevel, tool: Pick<ToolDef, "name" | "kind">): boolean {
  if (level === "actions_with_approval") return true;
  return tool.kind === "read" || DRAFT_ONLY_TOOLS.has(tool.name);
}

export function agentLevelMessage(tool: Pick<ToolDef, "name">): string {
  return (
    `Not allowed at this store's agent level (draft_only): ${tool.name} was not run and nothing changed. ` +
    "At draft_only you can use the read tools and draft a reply with reply_to_customer. " +
    "Tell the staff member three things in plain words: what you would have proposed; that nothing was done; and " +
    'that to let you propose it they can set "Agent level" to "Actions with approval" (in the Deskhand admin, ' +
    "bottom of the left sidebar) and ask again, or do it themselves. Don't retry it, and don't say it was done."
  );
}

/** null when the call may go ahead; otherwise the error to hand back to the model. */
export async function agentLevelRefusal(
  db: Database,
  storeId: string,
  tool: Pick<ToolDef, "name" | "kind">,
): Promise<{ code: typeof AGENT_LEVEL_ERROR; message: string; level: AgentLevel } | null> {
  if (tool.kind === "read") return null; // allowed at every level; no lookup needed
  const level = await getAgentLevel({ db, storeId });
  if (toolAllowedAtLevel(level, tool)) return null;
  return { code: AGENT_LEVEL_ERROR, message: agentLevelMessage(tool), level };
}
