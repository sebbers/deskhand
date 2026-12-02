/** App frame: left nav, the page, and the persistent agent panel on the right. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { NavLink, Outlet } from "react-router";
import { AgentPanel } from "../agent/AgentPanel";
import { CONVERSATION_KEY } from "../agent/useConversation";
import { api, errorMessage } from "../lib/api";
import { hoursUntil } from "../lib/format";
import { SESSION_KEY, useEndSession } from "../lib/session";
import type { Session } from "../lib/types";

const NAV = [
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

  const reset = useMutation({
    mutationFn: api.resetStore,
    onSuccess: async () => {
      try {
        sessionStorage.removeItem(CONVERSATION_KEY);
      } catch {
        // ignore
      }
      setConfirmReset(false);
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
              </NavLink>
            </li>
          ))}
        </ul>
        <div className="sidebar-foot">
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
        <Outlet />
      </main>
      <AgentPanel key={panelKey} model={session.provider?.model} onUnauthenticated={endSession} />
    </div>
  );
}
