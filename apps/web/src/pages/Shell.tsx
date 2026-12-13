/**
 * App frame: left nav, the page, and the persistent agent panel on the right. Pages reach the
 * panel through the outlet context (`askAgent`), and the store strip holds the store's agent level
 * (D18).
 */
import { AGENT_LEVEL_ID, RESET_STORE_ID } from "../components/AgentLevelLink";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { AgentPanel, type AgentRequest } from "../agent/AgentPanel";
import { clearReplyEdits } from "../agent/replyEdits";
import { CONVERSATION_KEY } from "../agent/useConversation";
import { ABOUT_PATH, TourDialog } from "../components/TourPlayer";
import { api, errorMessage } from "../lib/api";
import { isSameOriginPath, TOUR_VIDEO_LABEL, TOUR_VIDEO_URL } from "../lib/config";
import { hoursUntil } from "../lib/format";
import { SESSION_KEY, useEndSession } from "../lib/session";
import type { AgentLevel, Session, Settings } from "../lib/types";
import { useTourLocal } from "../tour/progress";
import { replyCaret } from "../tour/replyCaret";
import { tourSteps, type TourStep } from "../tour/steps";
import { TryIt, TryItButton } from "../tour/TryIt";
import { useStacked } from "../lib/useStacked";
import { useWideInbox } from "../lib/useWideInbox";
import { SupportInbox } from "./SupportInbox";

/** What pages get from the shell through `useOutletContext`. */
export interface ShellContext {
  /** Starts an agent run with this request in a new conversation (the Support inbox's "Draft a reply"). */
  /** `display`: what the chat shows for the request when `text` carries only an id. */
  askAgent: (text: string, display?: string) => void;
  /** The Support inbox is showing as its own column (wide screens): pages need not repeat it. */
  inboxColumn?: boolean;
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
  { to: "/support", label: "Support", icon: "support" },
  { to: "/orders", label: "Orders", icon: "orders" },
  { to: "/customers", label: "Customers", icon: "customers" },
  { to: "/subscriptions", label: "Subscriptions", icon: "subscriptions" },
  { to: "/approvals", label: "Approvals", icon: "approvals" },
  { to: "/runs", label: "Runs", icon: "runs" },
  { to: "/storefront", label: "Storefront", icon: "storefront" },
  { to: "/experiments", label: "Experiments", icon: "experiments" },
] as const;

/** Rail icons: decoration beside the label, hidden from assistive technology. */
const ICONS: Record<(typeof NAV)[number]["icon"], string> = {
  support: "M4 5h16v11H9l-5 4z",
  orders: "M5 4h14v16l-3.5-2-3.5 2-3.5-2L5 20zM9 9h6M9 13h6",
  customers: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20c1.5-3.5 4.5-5 8-5s6.5 1.500 8 5",
  subscriptions: "M4 12a8 8 0 0 1 14-5.300L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.300L4 15M4 20v-5h5",
  approvals: "M12 3l8 3v6c0 4.500-3.200 7.800-8 9-4.800-1.200-8-4.500-8-9V6zM8.500 12l2.500 2.500 4.500-5",
  runs: "M4 6h10M4 12h16M4 18h7M18 4v4M15 16v4",
  storefront: "M4 9l1.500-5h13L20 9M4 9h16M4 9v11h16V9M9 20v-6h6v6",
  experiments: "M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.700 3h10.600a2 2 0 0 0 1.700-3l-5-9V3M7.500 14h9",
};

function NavIcon({ name }: { name: keyof typeof ICONS }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/**
 * Focuses the draft's text box once a navigation has rendered it, with the cursor where a sentence
 * is most naturally added: at the end of the body, before the signature (replyCaret).
 */
function focusReplyWhenThere(selector: string, tries = 40) {
  const el = document.querySelector<HTMLTextAreaElement>(selector);
  if (el) {
    el.focus();
    const at = replyCaret(el.value);
    el.setSelectionRange?.(at, at);
    el.scrollIntoView?.({ block: "center" });
  } else if (tries > 0) setTimeout(() => focusReplyWhenThere(selector, tries - 1), 50);
}

function useNow(intervalMs: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** `tourUrl` is the build's setting (lib/config.ts); tests pass their own. */
export function Shell({ session, tourUrl = TOUR_VIDEO_URL }: { session: Session; tourUrl?: string }) {
  const qc = useQueryClient();
  const [tourOpen, setTourOpen] = useState(false);
  const tourPlayable = !!tourUrl && isSameOriginPath(tourUrl);
  const endSession = useEndSession();
  const now = useNow(60_000);
  // The ticking clock can be up to a minute old. A store made since then (Reset store) would read
  // "25h" against it, so never measure from before this render's own clock.
  const hours = hoursUntil(session.expiresAt, Math.max(now, Date.now()));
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

  // The "Try it" checklist, for demo stores only (the flag is the store's own, from the session).
  const navigate = useNavigate();
  const tourOn = session.isDemo === true;
  const tour = useQuery({ queryKey: ["actions", "tour"], queryFn: api.tour, enabled: tourOn });
  const [tourLocal, setTourLocal] = useTourLocal(session.storeId);
  const steps = tourOn && tour.data ? tourSteps(tour.data, level, tourLocal.traceOpened) : null;
  // Focus follows the checklist when the visitor hides or shows it, not when the page first loads.
  const [tourToggled, setTourToggled] = useState(false);
  const toggleTour = (hidden: boolean) => {
    setTourToggled(true);
    setTourLocal({ hidden });
  };

  // The Support inbox stays beside an open message as its own column when there is room for it.
  const location = useLocation();
  const wideInbox = useWideInbox();
  const stacked = useStacked();
  const inboxColumn = wideInbox && /^\/support(\/|$)/.test(location.pathname);

  const [agentRequest, setAgentRequest] = useState<AgentRequest | null>(null);
  const askAgent = useCallback((text: string, display?: string) => {
    setAgentRequest((r) => ({ id: (r?.id ?? 0) + 1, text, display }));
  }, []);

  // Counts store resets. A step that is still waiting (for the level change) when the store is
  // reset belongs to the old store: it is dropped, not asked of the new one.
  const resets = useRef(0);
  const actOnStep = async (step: TourStep) => {
    const a = step.action;
    const startedIn = resets.current;
    // Fold to the next step, so what this one opens is in view and not below the list.
    setTourLocal({ open: false });
    if (a.setLevel && a.setLevel !== level) {
      try {
        await setLevel.mutateAsync(a.setLevel);
      } catch {
        return; // shown beside Agent level in the store strip
      }
      if (resets.current !== startedIn) return;
    }
    if (a.go) void navigate(a.go);
    if (a.ask) askAgent(a.ask.text, a.ask.display);
    if (a.focusReply) focusReplyWhenThere("main .approval-card textarea:not([readonly])");
    // The checklist is at the top of the page column: show it, and the top of what was opened.
    else document.querySelector(".main")?.scrollTo?.({ top: 0 });
    // Narrow screens stack the assistant under the page: when a step only asks it something,
    // bring it into view, or the visitor would press the button and see nothing happen.
    if (a.ask && !a.go) {
      const panel = document.querySelector(".agent-panel");
      if (panel && panel.getBoundingClientRect().top > window.innerHeight * 0.6)
        panel.scrollIntoView?.({ block: "start" });
    }
  };

  const reset = useMutation({
    mutationFn: api.resetStore,
    onMutate: () => {
      resets.current += 1; // from here on, a step still in flight is the old store's
    },
    onSuccess: async () => {
      // Whatever page was open may be about something the new store does not have (a run, an
      // order, a message): start again where a new visitor starts.
      void navigate("/support");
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
    <div className={`shell${inboxColumn ? " has-inbox" : ""}`}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <nav className="rail" aria-label="Main">
        {/* The brand mark is the way back to the first screen (what this is, and the tour). */}
        <Link className="rail-brand" to={ABOUT_PATH} title="About this demo">
          <span className="brand-glyph" aria-hidden="true">
            D
          </span>
          <span className="sr-only">Deskhand: about this demo (the start page)</span>
        </Link>
        <ul className="nav">
          {NAV.map((item) => (
            <li key={item.to}>
              <NavLink to={item.to} className={({ isActive }) => `nav-link${isActive ? " is-active" : ""}`}>
                <NavIcon name={item.icon} />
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
      </nav>
      {inboxColumn ? <SupportInbox /> : null}
      <main id="main" className="main" tabIndex={-1}>
        {/* Stacked layout: the strip that brings a hidden checklist back is below the whole page. */}
        {steps && tourLocal.hidden && stacked ? (
          <p className="tryit-show-top">
            <TryItButton steps={steps} focusOnMount={tourToggled} onShow={() => toggleTour(false)} />
          </p>
        ) : null}
        {steps && !tourLocal.hidden ? (
          <TryIt
            steps={steps}
            open={tourLocal.open ?? tour.data?.latestRunId == null}
            onToggle={(open) => setTourLocal({ open })}
            busy={setLevel.isPending}
            focusOnMount={tourToggled}
            onAct={(step) => void actOnStep(step)}
            onHide={() => toggleTour(true)}
            onWatchTour={tourPlayable ? () => setTourOpen(true) : undefined}
          />
        ) : null}
        <Outlet context={{ askAgent, inboxColumn } satisfies ShellContext} />
      </main>
      <footer className="store-foot" aria-label="Store">
        <div className="agent-level">
          <label htmlFor={AGENT_LEVEL_ID}>Agent level</label>
          <select
            id={AGENT_LEVEL_ID}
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
        <div className="store-id">
          {steps && tourLocal.hidden ? (
            <TryItButton steps={steps} focusOnMount={tourToggled && !stacked} onShow={() => toggleTour(false)} />
          ) : null}
          <p className="store-expiry">
            <strong>{session.name || "Fieldmark Type"}</strong> · demo, expires in {hours}h
          </p>
          <Link className="store-link" to={ABOUT_PATH}>
            About this demo
          </Link>
          {tourPlayable ? (
            <button
              type="button"
              className="link-btn store-link"
              aria-haspopup="dialog"
              onClick={() => setTourOpen(true)}
            >
              {TOUR_VIDEO_LABEL}
            </button>
          ) : tourUrl ? (
            <a className="store-link" href={tourUrl} target="_blank" rel="noreferrer noopener">
              {TOUR_VIDEO_LABEL}
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          ) : null}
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
            <button
              type="button"
              id={RESET_STORE_ID}
              className="btn btn-ghost btn-small"
              onClick={() => setConfirmReset(true)}
            >
              Reset store
            </button>
          )}
          {reset.isError ? (
            <p className="form-error" role="alert">
              {errorMessage(reset.error)}
            </p>
          ) : null}
        </div>
      </footer>
      {/* Over the app, not in place of it: the run and any waiting card stay as they are. */}
      {tourOpen && tourPlayable ? <TourDialog url={tourUrl} onClose={() => setTourOpen(false)} /> : null}
      <AgentPanel
        key={panelKey}
        model={session.provider?.model}
        rehearsal={session.provider?.name === "fake"}
        onUnauthenticated={endSession}
        request={agentRequest}
        agentLevel={level}
      />
    </div>
  );
}
