/**
 * App frame: left nav, the page, and the persistent agent panel on the right. Pages reach the
 * panel through the outlet context (`askAgent`), and the sidebar holds the store's agent level
 * (D18).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import { AgentPanel, type AgentRequest } from "../agent/AgentPanel";
import { clearReplyEdits } from "../agent/replyEdits";
import { CONVERSATION_KEY } from "../agent/useConversation";
import { api, errorMessage } from "../lib/api";
import { hoursUntil } from "../lib/format";
import { SESSION_KEY, useEndSession } from "../lib/session";
import type { AgentLevel, Session, Settings } from "../lib/types";

/** What pages get from the shell through `useOutletContext`. */
export interface ShellContext {
  /** Starts an agent run with this request in a new conversation (the Support inbox's "Draft a reply"). */
  askAgent: (text: string) => void;
}

const LEVELS: { value: AgentLevel; label: string; help: string }[] = [
  {
    value: "draft_only",
    label: "Draft only",
    help: "The assistant looks things up and drafts replies. It can't propose refunds or other changes.",
  },
  {
    value: "actions_with_approval",
    label: "Actions with approval",
    help: "The assistant can also propose refunds, cancellations, credits and license changes. Each one waits for you.",
  },
];

const NAV = [
  { to: "/support", label: "Support" },
  { to: "/orders", label: "Orders" },
  { to: "/customers", label: "Customers" },
  { to: "/subscriptions", label: "Subscriptions" },
  { to: "/approvals", label: "Approvals" },
  { to: "/runs", label: "Runs" },
];

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function Shell({ session }: { session: Session }) {
  const qc = useQueryClient();
  const endSession = useEndSession();
  const now = useNow(60_000);
  const hours = hoursUntil(session.expiresAt, now);
  const [confirmReset, setConfirmReset] = useState(false);
  // Remount the agent panel when the store changes so the old conversation is dropped.
  const [panelKey, setPanelKey] = useState(0);

  const pending = useQuery({
    queryKey: ["actions", "pending"],
    queryFn: () => api.actions("pending"),
    refetchInterval: 15_000,
  });
  const pendingCount = pending.data?.items.length ?? 0;

  const openMessages = useQuery({
    queryKey: ["support", "list", "open-count"],
    queryFn: () => api.supportMessages("open", 1),
    refetchInterval: 30_000,
  });
  const openCount = openMessages.data?.counts.open ?? 0;

  // D18: the store's agent level, shown and changed here.
  const settings = useQuery({ queryKey: ["settings"], queryFn: api.settings });
  const setLevel = useMutation({
    mutationFn: (level: AgentLevel) => api.setAgentLevel(level),
    // Put the saved level into the settings query before the mutation stops being pending, so
    // the select never shows the old cached level while the refetch is under way.
    onSuccess: (saved) => {
      qc.setQueryData<Settings>(["settings"], (old) => (old ? { ...old, agentLevel: saved.agentLevel } : old));
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["settings"] }),
  });
  const level = setLevel.isPending ? setLevel.variables : settings.data?.agentLevel;

  const [agentRequest, setAgentRequest] = useState<AgentRequest | null>(null);
  const askAgent = useCallback((text: string) => {
    setAgentRequest((r) => ({ id: (r?.id ?? 0) + 1, text }));
  }, []);

  const reset = useMutation({
    mutationFn: api.resetStore,
    onSuccess: async () => {
      try {
        sessionStorage.removeItem(CONVERSATION_KEY);
      } catch {
        // ignore
      }
      setConfirmReset(false);
      setAgentRequest(null);
      clearReplyEdits();
      setPanelKey((k) => k + 1);
      qc.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
      await qc.invalidateQueries({ queryKey: SESSION_KEY });
    },
  });

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <nav className="sidebar" aria-label="Main">
        <div className="brand">
          <p className="brand-mark">
            <span className="brand-glyph" aria-hidden="true">
              F
            </span>
            <span>
              {session.name || "Fieldmark Type"}
              <span className="brand-sub">Deskhand</span>
            </span>
          </p>
          <p className="store-expiry">demo, expires in {hours}h</p>
        </div>
        <ul className="nav">
          {NAV.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}>
                <span>{item.label}</span>
                {item.to === "/approvals" && pendingCount > 0 ? (
                  <span className="nav-count" aria-label={`${pendingCount} pending`}>
                    {pendingCount}
                  </span>
                ) : null}
                {item.to === "/support" && openCount > 0 ? (
                  <span className="nav-count" aria-label={`${openCount} open`}>
                    {openCount}
                  </span>
                ) : null}
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
          <div className="agent-level">
            <label htmlFor="agent-level">Agent level</label>
            <select
              id="agent-level"
              value={level ?? ""}
              disabled={!settings.data || setLevel.isPending}
              aria-describedby="agent-level-help"
              onChange={(e) => setLevel.mutate(e.target.value as AgentLevel)}
            >
              {level === undefined ? <option value="">Loading…</option> : null}
              {LEVELS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
            <p id="agent-level-help" className="agent-level-help">
              {LEVELS.find((l) => l.value === level)?.help ?? ""}
            </p>
            {setLevel.isError || settings.isError ? (
              <p className="form-error" role="alert">
                {errorMessage(setLevel.error ?? settings.error)}
              </p>
            ) : null}
          </div>
          {confirmReset ? (
            <div className="reset-confirm" role="group" aria-label="Reset store">
              <p>Replace this store with a fresh copy? Changes and conversations are lost.</p>
              <div className="row">
                <button
                  type="button"
                  className="btn btn-danger btn-small"
                  onClick={() => reset.mutate()}
                  disabled={reset.isPending}
                >
                  {reset.isPending ? "Resetting…" : "Reset"}
                </button>
                <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmReset(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button type="button" className="btn btn-ghost btn-small" onClick={() => setConfirmReset(true)}>
              Reset store
            </button>
          )}
          {reset.isError ? (
            <p className="form-error" role="alert">
              {errorMessage(reset.error)}
            </p>
          ) : null}
        </div>
      </nav>
      <main id="main" className="main" tabIndex={-1}>
        <Outlet context={{ askAgent } satisfies ShellContext} />
      </main>
      <AgentPanel
        key={panelKey}
        model={session.provider?.model}
        onUnauthenticated={endSession}
        request={agentRequest}
        agentLevel={level}
      />
    </div>
  );
}
