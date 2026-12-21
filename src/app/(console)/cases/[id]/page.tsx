"use client";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft } from "lucide-react";
import type { CaseRecord } from "@/lib/db";
import { ActionsDone, Ledger, NextStep, Receipt, Timeline, Verdict } from "@/components/case-parts";
import { useApi } from "@/components/data";
import { day, REASON_LABEL, REQUEST_LABEL } from "@/components/format";
import { OrderContext, type OrderLookup } from "@/components/order-context";
import { Notice, Panel, Skeleton, Status } from "@/components/ui";

export default function CasePage() {
  const { id } = useParams<{ id: string }>();
  const caseId = decodeURIComponent(id);
  const { data, error, setData } = useApi<{ case: CaseRecord }>(`/api/cases/${encodeURIComponent(caseId)}`, 8000);
  const c = data?.case;
  const order = useApi<OrderLookup>(c ? `/api/orders/${encodeURIComponent(c.orderRef)}` : null, 30000);

  if (error) return <Notice kind="bad">{error === "Case not found" ? `There is no case ${caseId}.` : error}</Notice>;
  if (!c) return <Skeleton lines={6} />;
  const r = c.request;
  const initialDiffers = c.initial && c.initial.decision !== c.decision;

  return (
    <>
      <Link href="/cases" className="btn btn-quiet btn-sm" style={{ marginBottom: 10 }}><ChevronLeft size={15} /> Cases</Link>
      <header className="page-head" style={{ marginBottom: 16 }}>
        <div>
          <h1 className="page-title">{c.id}: {REQUEST_LABEL[r.requestType]} for {c.orderRef}</h1>
          <p className="page-sub">
            {REASON_LABEL[r.reason] || r.reason}
            {r.items.length ? `, ${r.items.map(i => `${i.sku} × ${i.quantity}`).join(", ")}` : ""}. Raised {day(r.claimDate)} by {r.customerPhone || r.customerEmail}{r.photoProvided ? ", photo attached" : ""}.
          </p>
        </div>
        <div className="page-head-actions"><Status c={c} /></div>
      </header>

      <div className="split">
        <div className="stack">
          <Verdict c={c} />
          {initialDiffers && (
            <Notice kind="info">First decided as {c.initial!.decision} ({c.initial!.actionSummary}). The timeline shows what changed it.</Notice>
          )}
          <Panel title="Next step"><NextStep c={c} onChange={nc => setData({ case: nc })} /></Panel>
          <Panel title="Policy checks" note="clauses from the support policy"><Receipt checks={c.checks} /></Panel>
          {c.breakdown && <Panel title="How the refund was worked out"><Ledger b={c.breakdown} /></Panel>}
          <Panel title="Done in the store and with the courier"><ActionsDone c={c} /></Panel>
          <Panel title="Timeline"><Timeline c={c} /></Panel>
        </div>
        <div className="stack">
          <Panel title="Order">
            {order.data?.found ? <OrderContext data={order.data} /> : order.data && !order.data.found ? <Notice kind="warn">{c.orderRef} is not in the store.</Notice> : order.error ? <Notice kind="bad">{order.error}</Notice> : <Skeleton lines={8} />}
          </Panel>
        </div>
      </div>
    </>
  );
}
