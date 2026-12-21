"use client";
import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Search } from "lucide-react";
import type { CaseRecord } from "@/lib/db";
import { NextStep, Verdict } from "@/components/case-parts";
import { api, useHealth } from "@/components/data";
import { REASON_LABEL, REQUEST_LABEL } from "@/components/format";
import { OrderContext, type OrderLookup } from "@/components/order-context";
import { Notice, PageHead, Panel, Skeleton } from "@/components/ui";

const REASONS: Record<string, string[]> = {
  refund: ["damaged", "leaked", "wrong_item", "not_received"],
  replacement: ["damaged", "leaked", "wrong_item", "not_received"],
  missing: ["missing_item"],
  cancel: ["changed_mind", "ordered_by_mistake", "other"],
  reattempt: ["customer_available_now"],
};

function Step({ n, title, state, children }: { n: number; title: string; state: "done" | "now" | "later"; children?: React.ReactNode }) {
  return (
    <div className={`step step-${state}`}>
      <span className="step-n" aria-hidden>{n}</span>
      <div><h2 className="step-title" style={{ color: state === "later" ? "var(--ink-3)" : undefined }}>{title}</h2>{state !== "later" && children}</div>
    </div>
  );
}

function NewCaseInner() {
  const params = useSearchParams();
  const { health } = useHealth();
  const [ref, setRef] = useState(params.get("ref") || "");
  const [lookup, setLookup] = useState<OrderLookup | null>(null);
  const [finding, setFinding] = useState(false);
  const [err, setErr] = useState("");
  const [type, setType] = useState("refund");
  const [reason, setReason] = useState("damaged");
  const [qty, setQty] = useState<Record<string, number>>({});
  const [freeItems, setFreeItems] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [photo, setPhoto] = useState(false);
  const [claimDate, setClaimDate] = useState("");
  const [result, setResult] = useState<CaseRecord | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => { if (health?.today && !claimDate) setClaimDate(health.today); }, [health?.today, claimDate]);

  const find = async (value = ref) => {
    const v = value.trim();
    if (!v) return;
    setFinding(true); setErr(""); setResult(null); setQty({});
    try { setLookup(await api<OrderLookup>(`/api/orders/${encodeURIComponent(v)}`)); }
    catch (e: any) { setErr(e.message); setLookup(null); }
    finally { setFinding(false); }
  };
  useEffect(() => { if (params.get("ref")) find(params.get("ref")!); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, []);

  const order = lookup?.found ? lookup.order : undefined;
  const wholeOrder = type === "cancel" || type === "reattempt" || reason === "not_received";
  const items = wholeOrder
    ? (type === "cancel" || type === "reattempt" ? [] : (order?.lines || []).map(l => ({ sku: l.sku, quantity: l.quantity })))
    : order ? Object.entries(qty).filter(([, q]) => q > 0).map(([sku, quantity]) => ({ sku, quantity }))
    : freeItems.split(";").map(x => x.trim()).filter(Boolean).map(x => { const [sku, q] = x.split(":"); return { sku: sku.trim(), quantity: Number(q || 1) }; });
  const ready = !!lookup && (wholeOrder || items.length > 0) && !!(phone.trim() || email.trim());

  const submit = async () => {
    setSubmitting(true); setErr("");
    try {
      const r = await api<{ case: CaseRecord }>("/api/cases", { orderRef: ref.trim(), requestType: type, reason, items, customerPhone: phone.trim(), customerEmail: email.trim(), photoProvided: photo, claimDate: claimDate || undefined });
      setResult(r.case);
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (e: any) { setErr(e.message); }
    finally { setSubmitting(false); }
  };
  const reset = () => { setResult(null); setLookup(null); setRef(""); setQty({}); setPhone(""); setEmail(""); setPhoto(false); setFreeItems(""); };

  return (
    <>
      <PageHead title="New case" sub="Enter the customer's request once. The console checks the order, live tracking and claim history, applies the policy, and does the work in Shopify and with the courier." />
      <div className="split">
        <div className="stack" style={{ gap: 20 }}>
          {result && (
            <div className="stack" style={{ gap: 12 }}>
              <Verdict c={result} animate />
              <Panel title="Next step"><NextStep c={result} onChange={setResult} /></Panel>
              <div style={{ display: "flex", gap: 8 }}>
                <Link className="btn" href={`/cases/${encodeURIComponent(result.id)}`}>Open case {result.id}</Link>
                <button className="btn btn-quiet" onClick={reset}>Start another case</button>
              </div>
            </div>
          )}

          {!result && (
            <Panel>
              <div className="stack" style={{ gap: 22 }}>
                <Step n={1} title="Find the order" state={lookup ? "done" : "now"}>
                  <form className="stack" style={{ gap: 8 }} onSubmit={e => { e.preventDefault(); find(); }}>
                    <div style={{ display: "flex", gap: 8 }}>
                      <input className="input input-lg" placeholder="Order reference, for example CX-1071" aria-label="Order reference" value={ref} onChange={e => setRef(e.target.value)} autoFocus />
                      <button className="btn btn-primary" style={{ height: 44 }} disabled={finding || !ref.trim()}><Search size={16} />{finding ? "Finding" : "Find order"}</button>
                    </div>
                    {lookup && !lookup.found && <Notice kind="warn">{ref} isn&apos;t in the store. You can still log the request; it will be rejected with that reason.</Notice>}
                  </form>
                </Step>

                <Step n={2} title="What does the customer need?" state={lookup ? "now" : "later"}>
                  <div className="stack" style={{ gap: 14 }}>
                    <div className="field">
                      <span className="field-label">Request</span>
                      <div className="segmented" role="group" aria-label="Request type">
                        {Object.keys(REASONS).map(t => <button key={t} type="button" aria-pressed={type === t} onClick={() => { setType(t); setReason(REASONS[t][0]); }}>{REQUEST_LABEL[t]}</button>)}
                      </div>
                    </div>
                    <div className="field">
                      <span className="field-label">Reason</span>
                      <div className="segmented" role="group" aria-label="Reason">
                        {REASONS[type].map(r => <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)}>{REASON_LABEL[r]}</button>)}
                      </div>
                    </div>

                    {!wholeOrder && order && (
                      <div className="field">
                        <span className="field-label">Which items, and how many?</span>
                        <ul className="items">
                          {order.lines.map(l => (
                            <li key={l.sku} className="item" style={{ alignItems: "center" }}>
                              <label htmlFor={`q-${l.sku}`}><div>{l.title}</div><div className="cell-sub">{l.sku}, ordered {l.quantity}</div></label>
                              <input id={`q-${l.sku}`} className="input qty" type="number" min={0} max={l.quantity} value={qty[l.sku] || 0} onChange={e => setQty({ ...qty, [l.sku]: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} />
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {!wholeOrder && !order && lookup && (
                      <div className="field">
                        <label className="field-label" htmlFor="free-items">Items</label>
                        <input id="free-items" className="input" placeholder="SKU:qty;SKU:qty" value={freeItems} onChange={e => setFreeItems(e.target.value)} />
                      </div>
                    )}
                    {wholeOrder && type !== "cancel" && type !== "reattempt" && <p className="small muted" style={{ margin: 0 }}>Covers the whole order.</p>}

                    <div className="grid-2">
                      <div className="field">
                        <label className="field-label" htmlFor="phone">Requester&apos;s phone</label>
                        <input id="phone" className="input" inputMode="tel" placeholder="+91" value={phone} onChange={e => setPhone(e.target.value)} />
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="email">Requester&apos;s email</label>
                        <input id="email" className="input" type="email" placeholder="name@example.com" value={email} onChange={e => setEmail(e.target.value)} />
                      </div>
                    </div>
                    <p className="field-hint" style={{ margin: "-6px 0 0" }}>As the customer gave them. One must match the order, or the case is held for an identity check.</p>
                    <div className="grid-2" style={{ alignItems: "end" }}>
                      <div className="field">
                        <label className="field-label" htmlFor="claim-date">Raised on</label>
                        <input id="claim-date" className="input" type="date" value={claimDate} onChange={e => setClaimDate(e.target.value)} />
                      </div>
                      {(reason === "damaged" || reason === "leaked" || reason === "wrong_item") && (
                        <label className="check" style={{ height: 36 }}><input type="checkbox" checked={photo} onChange={e => setPhoto(e.target.checked)} />Customer sent a photo</label>
                      )}
                    </div>
                  </div>
                </Step>

                <Step n={3} title="Get the decision" state={lookup ? "now" : "later"}>
                  {err && <div style={{ marginBottom: 10 }}><Notice kind="bad">{err}</Notice></div>}
                  <button className="btn btn-primary" disabled={!ready || submitting} onClick={submit}>{submitting ? "Checking policy and acting" : "Resolve request"}</button>
                  {!ready && lookup && <p className="field-hint" style={{ marginTop: 6 }}>{!wholeOrder && !items.length ? "Choose at least one item." : "Add the requester's phone or email."}</p>}
                </Step>
              </div>
            </Panel>
          )}
        </div>

        <div className="stack">
          <Panel title="Order">
            {finding ? <Skeleton lines={8} /> : order ? <OrderContext data={lookup!} /> : (
              <p className="muted small" style={{ margin: 0 }}>Find an order to see the customer, what they paid, live tracking from the courier, and their earlier claims.</p>
            )}
          </Panel>
        </div>
      </div>
    </>
  );
}

export default function NewCasePage() {
  return <Suspense fallback={<Skeleton lines={6} />}><NewCaseInner /></Suspense>;
}
