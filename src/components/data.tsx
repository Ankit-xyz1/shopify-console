"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export async function api<T = any>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, body === undefined ? { cache: "no-store" } : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Request failed (${r.status})`);
  return j as T;
}

/** Fetch JSON, optionally re-fetching on an interval while the tab is visible. */
export function useApi<T>(path: string | null, refreshMs = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(!!path);
  const alive = useRef(true);
  const load = useCallback(async () => {
    if (!path) return;
    try {
      const d = await api<T>(path);
      if (alive.current) { setData(d); setError(null); }
    } catch (e: any) {
      if (alive.current) setError(e.message);
    } finally {
      if (alive.current) setLoading(false);
    }
  }, [path]);
  useEffect(() => {
    alive.current = true;
    setLoading(!!path);
    load();
    if (!refreshMs) return () => { alive.current = false; };
    const t = setInterval(() => { if (document.visibilityState === "visible") load(); }, refreshMs);
    return () => { alive.current = false; clearInterval(t); };
  }, [load, path, refreshMs]);
  return { data, error, loading, reload: load, setData };
}

// ---------------------------------------------------------------- toasts
type Toast = { text: string; bad?: boolean } | null;
const ToastCtx = createContext<(text: string, bad?: boolean) => void>(() => {});
export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [toast, setToast] = useState<Toast>(null);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 4200); return () => clearTimeout(t); }, [toast]);
  const show = useCallback((text: string, bad?: boolean) => setToast({ text, bad }), []);
  return (
    <ToastCtx.Provider value={show}>
      {children}
      {toast && <div role="status" className={`toast ${toast.bad ? "toast-bad" : ""}`}>{toast.text}</div>}
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

// ---------------------------------------------------------------- session / environment (shared by shell and pages)
export interface Health {
  store: string; storeKind: "shopify" | "local" | null; storeError: string | null;
  shopify: { configured: boolean; domain: string | null; handle: string | null; auth: { method: string; scope?: string | null; expiresAt?: string | null } };
  courier: { baseUrl: string | null; recentCalls: { method: string; path: string; attempts: number; status: number }[]; webhookUrl: string };
  webhookEventsProcessed: number;
  today: string;
  session: { role: "agent" | "lead"; user: string; authEnabled: boolean };
}
const HealthCtx = createContext<{ health: Health | null; reload: () => void }>({ health: null, reload: () => {} });
export function HealthProvider({ children }: { children: React.ReactNode }) {
  const { data, reload } = useApi<Health>("/api/health", 30000);
  return <HealthCtx.Provider value={{ health: data, reload }}>{children}</HealthCtx.Provider>;
}
export const useHealth = () => useContext(HealthCtx);
