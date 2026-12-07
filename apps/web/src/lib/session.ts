import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { ApiError, api } from "./api";
import type { Session } from "./types";

export const SESSION_KEY = ["session"] as const;

/** GET /api/session; null when there is no live session (401). */
export async function fetchSession(): Promise<Session | null> {
  try {
    return await api.session();
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

/**
 * Whether this browser has had a demo store before. Only a flag, set while a session is live
 * (App), so the landing page can tell a returning visitor that their store has expired.
 */
const HAD_STORE_KEY = "deskhand.hadStore";
export function rememberStore(): void {
  try {
    localStorage.setItem(HAD_STORE_KEY, "1");
  } catch {
    // ignore: private mode or storage off
  }
}
export function hadStore(): boolean {
  try {
    return localStorage.getItem(HAD_STORE_KEY) === "1";
  } catch {
    return false;
  }
}

export function useSession() {
  return useQuery({ queryKey: SESSION_KEY, queryFn: fetchSession, staleTime: 60_000, retry: 1 });
}

/** Forget the session (store expired or reset): every page falls back to the landing screen. */
export function useEndSession() {
  const qc = useQueryClient();
  return useCallback(() => {
    try {
      sessionStorage.removeItem("deskhand.conversationId");
    } catch {
      // ignore
    }
    qc.setQueryData(SESSION_KEY, null);
    qc.removeQueries({ predicate: (q) => q.queryKey[0] !== SESSION_KEY[0] });
  }, [qc]);
}
