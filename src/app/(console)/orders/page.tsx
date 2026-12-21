"use client";
import { Suspense, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { PlusCircle, Search } from "lucide-react";
import { useApi } from "@/components/data";
import { inr } from "@/components/format";
import { OrderContext, type OrderLookup } from "@/components/order-context";
import { CaseLink, DecisionTag, Empty, Notice, PageHead, Panel, Skeleton, Status } from "@/components/ui";

function OrdersInner() {
  const params = useSearchParams();
  const router = useRouter();
  const ref = params.get("ref") || "";
  const [value, setValue] = useState(ref);
  const { data, error, loading } = useApi<OrderLookup>(ref ? `/api/orders/${encodeURIComponent(ref)}` : null);

  return (
    <>
      <PageHead title="Orders" sub="Look up any order: what was bought and paid, where the parcel is now, and every claim on it." />
      <form style={{ display: "flex", gap: 8, maxWidth: 560, marginBottom: 20 }} onSubmit={e => { e.preventDefault(); if (value.trim()) router.replace(`/orders?ref=${encodeURIComponent(value.trim())}`); }}>
        <input className="input input-lg" placeholder="Order reference, for example CX-1092" aria-label="Order reference" value={value} onChange={e => setValue(e.target.value)} />
        <button className="btn btn-primary" style={{ height: 44 }} disabled={!value.trim()}><Search size={16} /> Look up</button>
      </form>
      {!ref ? (
        <Panel><Empty title="Look up an order">Orders come live from Shopify; tracking comes live from the courier.</Empty></Panel>
      ) : loading ? <Skeleton lines={8} /> : error ? <Notice kind="bad">{error}</Notice> : data && !data.found ? (
        <Notice kind="warn">{ref} isn&apos;t in the store.</Notice>
      ) : data && (
        <div className="split">
          <Panel title="Order"><OrderContext data={data} /></Panel>
          <div className="stack">
            <Link className="btn btn-primary" style={{ justifySelf: "start" }} href={`/cases/new?ref=${encodeURIComponent(ref)}`}><PlusCircle size={16} /> Open a case for {ref}</Link>
            <Panel title="Cases on this order" pad={false}>
              {!data.cases?.length ? <Empty title="No cases yet" /> : (
                <table className="table">
                  <tbody>
                    {data.cases.map(c => (
                      <tr key={c.id}><td><CaseLink id={c.id} /></td><td><DecisionTag decision={c.decision} /></td><td><Status c={c} /></td><td className="num">{c.amount ? inr(c.amount) : ""}</td></tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Panel>
          </div>
        </div>
      )}
    </>
  );
}

export default function OrdersPage() {
  return <Suspense fallback={<Skeleton lines={6} />}><OrdersInner /></Suspense>;
}
