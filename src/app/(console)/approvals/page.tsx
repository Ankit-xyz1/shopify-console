"use client";
import Link from "next/link";
import type { CaseRecord } from "@/lib/db";
import { NextStep, Receipt } from "@/components/case-parts";
import { useApi, useHealth } from "@/components/data";
import { ago, inrTight, REASON_LABEL, REQUEST_LABEL } from "@/components/format";
import { DecisionTag, Empty, Notice, PageHead, Panel, Skeleton } from "@/components/ui";

function ApprovalCard({ c, onChange }: { c: CaseRecord; onChange: () => void }) {
  const failed = c.checks.filter(k => k.ok === false);
  return (
    <section className="panel">
      <div className="panel-head" style={{ flexWrap: "wrap" }}>
        <Link href={`/cases/${encodeURIComponent(c.id)}`} className="panel-title" style={{ textDecoration: "none" }}>{c.id}: {REQUEST_LABEL[c.request.requestType]} for {c.orderRef}</Link>
        <DecisionTag decision={c.decision} />
        <span className="panel-note">{c.customerName ? `${c.customerName}, ` : ""}{ago(c.updatedAt)}</span>
      </div>
      <div className="panel-pad split-even">
        <div className="stack" style={{ gap: 10 }}>
          <div>
            <div className="strong">{REASON_LABEL[c.request.reason] || c.request.reason}{c.amount ? `, ${inrTight(c.amount)}` : ""}</div>
            <p className="small" style={{ margin: "4px 0 0", color: "var(--ink-2)" }}>{c.reason}</p>
          </div>
          {failed.length > 0 && <Receipt checks={failed} />}
        </div>
        <NextStep c={c} onChange={onChange} />
      </div>
    </section>
  );
}

export default function ApprovalsPage() {
  const { health } = useHealth();
  const { data, loading, reload } = useApi<{ cases: CaseRecord[] }>("/api/cases", 10000);
  const lead = (data?.cases || []).filter(c => c.status === "escalated");
  const transfers = (data?.cases || []).filter(c => c.status === "awaiting_transfer");
  return (
    <>
      <PageHead title="Approvals" sub="The exceptions the console won't decide alone: refunds over ₹2,000, repeat missing-item claimers, and anything the policy doesn't cover. Plus COD refunds waiting for a bank transfer." />
      {health && health.session.role !== "lead" && <div style={{ marginBottom: 16 }}><Notice kind="warn">You&apos;re signed in as an agent. Team lead sign-in is needed to approve, reject or mark transfers as paid.</Notice></div>}
      {loading && !data ? <Skeleton lines={6} /> : (
        <div className="stack" style={{ gap: 24 }}>
          <div className="stack">
            <h2 className="panel-title" style={{ fontSize: "var(--t-lg)" }}>Waiting for a team lead <span className="muted">{lead.length}</span></h2>
            {lead.length === 0 ? <Panel><Empty title="Nothing to approve">Escalated cases appear here.</Empty></Panel> : lead.map(c => <ApprovalCard key={c.id} c={c} onChange={reload} />)}
          </div>
          <div className="stack">
            <h2 className="panel-title" style={{ fontSize: "var(--t-lg)" }}>COD refunds to transfer <span className="muted">{transfers.length}</span></h2>
            {transfers.length === 0 ? <Panel><Empty title="No transfers due">Cash on delivery refunds appear here once their amount is recorded.</Empty></Panel> : transfers.map(c => <ApprovalCard key={c.id} c={c} onChange={reload} />)}
          </div>
        </div>
      )}
    </>
  );
}
