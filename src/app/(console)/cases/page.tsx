"use client";
import { Suspense, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PlusCircle, Search } from "lucide-react";
import type { CaseRecord } from "@/lib/db";
import { useApi } from "@/components/data";
import { ago, inr, REASON_LABEL, REQUEST_LABEL } from "@/components/format";
import { DecisionTag, Empty, Notice, PageHead, Panel, Skeleton, Status } from "@/components/ui";

const VIEWS: Record<string, { label: string; test: (c: CaseRecord) => boolean }> = {
  all: { label: "All", test: () => true },
  open: { label: "Open", test: c => !["resolved", "rejected"].includes(c.status) },
  lead: { label: "Team lead", test: c => c.status === "escalated" },
  waiting: { label: "On hold", test: c => c.status === "waiting" },
  failed: { label: "Action failed", test: c => c.status === "action_failed" },
  transfer: { label: "Bank transfer due", test: c => c.status === "awaiting_transfer" },
  closed: { label: "Closed", test: c => ["resolved", "rejected"].includes(c.status) },
};

function CasesInner() {
  const params = useSearchParams();
  const router = useRouter();
  const view = VIEWS[params.get("view") || ""] ? params.get("view")! : "all";
  const [q, setQ] = useState("");
  const { data, error, loading } = useApi<{ cases: CaseRecord[] }>("/api/cases", 10000);
  const cases = data?.cases || [];
  const shown = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return cases.filter(VIEWS[view].test).filter(c => !needle || [c.id, c.orderRef, c.customerName, c.request.customerPhone, c.request.customerEmail].some(v => (v || "").toLowerCase().includes(needle)));
  }, [cases, view, q]);
  const setView = (v: string) => router.replace(v === "all" ? "/cases" : `/cases?view=${v}`, { scroll: false });

  return (
    <>
      <PageHead title="Cases" sub="Every request, its decision, and where it stands.">
        <Link href="/cases/new" className="btn btn-primary"><PlusCircle size={16} /> New case</Link>
      </PageHead>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "center", marginBottom: 14 }}>
        <div className="chips" role="group" aria-label="Filter cases">
          {Object.entries(VIEWS).map(([k, v]) => (
            <button key={k} className="chip" aria-pressed={view === k} onClick={() => setView(k)}>{v.label} <span className="chip-n">{cases.filter(v.test).length}</span></button>
          ))}
        </div>
        <label style={{ marginLeft: "auto", position: "relative", width: 280, maxWidth: "100%" }}>
          <Search size={15} style={{ position: "absolute", left: 10, top: 10, color: "var(--ink-3)" }} aria-hidden />
          <input className="input" style={{ paddingLeft: 32 }} placeholder="Case, order, customer, phone" aria-label="Search cases" value={q} onChange={e => setQ(e.target.value)} />
        </label>
      </div>
      {error && <Notice kind="bad">Cases couldn&apos;t be loaded: {error}</Notice>}
      <Panel pad={false}>
        {loading && !data ? <div className="panel-pad"><Skeleton lines={6} /></div> : shown.length === 0 ? (
          <Empty title={cases.length ? "No cases match" : "No cases yet"}>{cases.length ? "Try another filter or search." : <>Open <Link href="/cases/new">a new case</Link> to resolve a customer request.</>}</Empty>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table className="table">
              <thead><tr><th>Case</th><th>Order and customer</th><th>Request</th><th>Decision and status</th><th className="num">Refund</th></tr></thead>
              <tbody>
                {shown.map(c => (
                  <tr key={c.id} className="row-link" onClick={() => router.push(`/cases/${encodeURIComponent(c.id)}`)}>
                    <td><Link href={`/cases/${encodeURIComponent(c.id)}`} className="mono-id" onClick={e => e.stopPropagation()} style={{ textDecoration: "none" }}>{c.id}</Link></td>
                    <td><div>{c.orderRef}</div><div className="cell-sub">{c.customerName || c.request.customerEmail || c.request.customerPhone}</div></td>
                    <td><div>{REQUEST_LABEL[c.request.requestType]}</div><div className="cell-sub">{REASON_LABEL[c.request.reason] || c.request.reason}</div></td>
                    <td><DecisionTag decision={c.decision} /><div style={{ marginTop: 4 }}><Status c={c} /></div><div className="cell-sub">{ago(c.updatedAt)}</div></td>
                    <td className="num">{c.amount ? inr(c.amount) : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </>
  );
}

export default function CasesPage() {
  return <Suspense fallback={<Skeleton lines={6} />}><CasesInner /></Suspense>;
}
