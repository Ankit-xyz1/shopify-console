"use client";
import { useState } from "react";
import { ArrowUpRight, RefreshCw } from "lucide-react";
import { api, useHealth, useToast } from "@/components/data";
import { when } from "@/components/format";
import { Notice, PageHead, Panel, Skeleton } from "@/components/ui";

export default function IntegrationsPage() {
  const { health, reload } = useHealth();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const isLead = health?.session.role === "lead";

  const run = async (op: string, done: (r: any) => string) => {
    setBusy(op);
    try { const r = await api(`/api/admin/${op}`, {}); toast(done(r)); reload(); }
    catch (e: any) { toast(e.message, true); }
    finally { setBusy(null); }
  };

  if (!health) return <Skeleton lines={8} />;
  const calls = health.courier.recentCalls;
  const last = calls[calls.length - 1];
  const scopes = health.shopify.auth.scope?.split(",") || [];
  const needed = ["write_products", "write_orders", "write_customers", "read_locations"];

  return (
    <>
      <PageHead title="Integrations" sub="The systems the console reads from and acts in. Keys stay on the server; this page never shows them.">
        <button className="btn" onClick={reload}><RefreshCw size={15} /> Refresh</button>
      </PageHead>
      <div className="split-even">
        <Panel title="Shopify store" note={health.storeKind === "shopify" ? <span className="status"><span className="dot dot-ok" />Connected</span> : <span className="status"><span className="dot dot-warn" />{health.storeKind === "local" ? "Local simulation" : "Not connected"}</span>}>
          <dl className="kv">
            <dt>Store</dt><dd>{health.shopify.domain || "Not set"}{health.shopify.handle && <> <a className="ext-link small" href={`https://admin.shopify.com/store/${health.shopify.handle}`} target="_blank" rel="noreferrer">Admin <ArrowUpRight size={12} /></a></>}</dd>
            <dt>Sign-in</dt><dd>{health.shopify.auth.method === "client credentials" ? "App client credentials, token renewed automatically" : health.shopify.auth.method === "static admin token" ? "Static admin token" : "Not configured"}</dd>
            {health.shopify.auth.expiresAt && <><dt>Token renews</dt><dd>{when(health.shopify.auth.expiresAt)}</dd></>}
            {scopes.length > 0 && <><dt>Access</dt><dd>{needed.map(s => <div key={s} className="small">{scopes.includes(s) || scopes.includes(s.replace("read_", "write_")) ? "✓" : "✗"} {s}</div>)}</dd></>}
          </dl>
          {health.storeError && <div style={{ marginTop: 12 }}><Notice kind="bad">{health.storeError}</Notice></div>}
          <p className="small muted" style={{ margin: "14px 0 0" }}>Orders are read live from the store. Replacement orders, refunds and cancellations are created there, each with a key so a retry never repeats one.</p>
        </Panel>

        <Panel title="Courier" note={last ? <span className="status"><span className={`dot ${last.status && last.status < 500 ? "dot-ok" : "dot-bad"}`} />{last.status && last.status < 500 ? "Reachable" : "Unreachable"}</span> : <span className="status"><span className="dot" />No calls yet</span>}>
          <dl className="kv">
            <dt>API</dt><dd>{health.courier.baseUrl || "Not set"}</dd>
            <dt>Updates to</dt><dd className="small">{health.courier.webhookUrl}</dd>
            <dt>Received</dt><dd>{health.webhookEventsProcessed} status updates</dd>
          </dl>
          <div className="subhead">Recent calls</div>
          {calls.length === 0 ? <p className="small muted" style={{ margin: 0 }}>None since the server started.</p> : (
            <ul className="items">
              {[...calls].reverse().slice(0, 6).map((c, i) => (
                <li key={i} className="item"><span className="small">{c.method} {c.path}</span><span className="small muted">{c.status || "no answer"}{c.attempts > 1 ? `, ${c.attempts} tries` : ""}</span></li>
              ))}
            </ul>
          )}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 16 }}>
            <button className="btn" disabled={!isLead || !!busy} onClick={() => run("register-webhook", () => "Courier will send status updates to this console")}>Connect status updates</button>
            <button className="btn" disabled={!isLead || !!busy} onClick={() => run("sync", r => `Re-checked ${r.rechecked.length} waiting case${r.rechecked.length === 1 ? "" : "s"}`)}>Re-check waiting cases</button>
            <button className="btn btn-quiet" disabled={!isLead || !!busy} title="Mock courier only" onClick={() => run("tick", r => `Courier moved ${r.moved} shipments and pickups one step`)}>Advance mock courier</button>
          </div>
          {!isLead && <p className="field-hint" style={{ marginTop: 8 }}>Team lead sign-in is needed for these.</p>}
        </Panel>

        <Panel title="Policy">
          <dl className="kv">
            <dt>Today</dt><dd>{health.today} <span className="muted small">(fixed by the brief)</span></dd>
            <dt>Windows</dt><dd>Damaged, leaked or wrong: 7 days. Missing: 3 days.</dd>
            <dt>Team lead</dt><dd>Refunds over ₹2,000; 2 or more missing-item claims in 90 days</dd>
          </dl>
        </Panel>
      </div>
    </>
  );
}
