"use client";
import { useState } from "react";
import { ArrowUpRight, Check, Minus, X } from "lucide-react";
import type { CaseRecord } from "@/lib/db";
import { api, useHealth, useToast } from "./data";
import { ACTION_LABEL, adminOrderUrl, DECISION_WORD, inr, inrTight, when } from "./format";
import { Notice } from "./ui";

// ---------------------------------------------------------------- verdict
export function Verdict({ c, animate }: { c: CaseRecord; animate?: boolean }) {
  const refundish = c.amount > 0;
  const label = c.decision === "escalate" ? "awaiting approval" : c.decision === "hold" ? "when released" : c.planned.some(p => p.type === "record_cod_refund") ? "by bank transfer" : "refunded";
  return (
    <section className={`verdict verdict-${c.decision} ${animate ? "verdict-enter" : ""}`} aria-label={`Decision: ${DECISION_WORD[c.decision]}`}>
      <div className="verdict-top">
        <div>
          <p className="verdict-word">{DECISION_WORD[c.decision]}</p>
          <p className="verdict-action">{c.actionSummary}</p>
        </div>
        <div className="verdict-amount">
          <div className={`verdict-figure ${refundish ? "" : "verdict-figure-zero"}`}>{refundish ? inrTight(c.amount) : "₹0"}</div>
          <div className="verdict-figure-label">{refundish ? label : "no money moves"}</div>
        </div>
      </div>
      <p className="verdict-reason">{c.reason}</p>
    </section>
  );
}

// ---------------------------------------------------------------- policy receipt
export function Receipt({ checks }: { checks: CaseRecord["checks"] }) {
  return (
    <ul className="receipt">
      {checks.map((k, i) => (
        <li key={i} className="receipt-row">
          <span className={`receipt-mark ${k.ok === true ? "mark-ok" : k.ok === false ? "mark-no" : "mark-na"}`} aria-label={k.ok === true ? "passed" : k.ok === false ? "failed" : "information"}>
            {k.ok === true ? <Check size={15} strokeWidth={3} /> : k.ok === false ? <X size={15} strokeWidth={3} /> : <Minus size={15} strokeWidth={3} />}
          </span>
          <span className="receipt-clause">{k.rule !== "-" ? `§ ${k.rule}` : ""}</span>
          <span>
            {k.label}
            {k.note && <div className="receipt-note">{k.note}</div>}
          </span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- refund ledger
export function Ledger({ b }: { b: NonNullable<CaseRecord["breakdown"]> }) {
  const rows = b.lines.filter(l => l.refundQty > 0);
  return (
    <div className="ledger-wrap">
    <table className="ledger">
      <thead>
        <tr><th>Item</th><th>Customer paid</th><th>Units</th><th>Refund</th></tr>
      </thead>
      <tbody>
        {rows.map(l => (
          <tr key={l.sku}>
            <td><div className="strong">{l.title}</div><div className="cell-sub">{l.sku}</div></td>
            <td>{inr(l.linePaid)}{l.lineDiscount > 0 && <div className="cell-sub">{inr(l.lineValue)} − {inr(l.lineDiscount)} discount share</div>}</td>
            <td>{l.refundQty} of {l.orderedQty}</td>
            <td>{inr(l.refund)}</td>
          </tr>
        ))}
        {b.shipping > 0 && <tr><td>Shipping</td><td /><td /><td>{inr(b.shipping)}</td></tr>}
        <tr>
          <td colSpan={4} className="muted" style={{ textAlign: "left" }}>Order total {inr(b.orderPaid)}, refunded earlier {inr(b.previouslyRefunded)}, still refundable {inr(b.remainingRefundable)}</td>
        </tr>
        <tr className="ledger-total">
          <td colSpan={3}>Refund{b.capped && <span className="ledger-cap"> (capped at what is still refundable)</span>}</td>
          <td className="money">{inr(b.final)}</td>
        </tr>
      </tbody>
    </table>
    </div>
  );
}

// ---------------------------------------------------------------- what was done in real systems
export function ActionsDone({ c }: { c: CaseRecord }) {
  const { health } = useHealth();
  const handle = health?.shopify.handle;
  const executedKeys = new Set(c.executed.map(e => e.type));
  const pending = c.planned.filter(p => !executedKeys.has(p.type));
  if (!c.executed.length && !pending.length) return <p className="muted small" style={{ margin: 0 }}>Nothing to do in the store or with the courier for this decision.</p>;
  return (
    <ul className="items">
      {c.executed.map(e => {
        const r = (e.result || {}) as Record<string, any>;
        const link = e.type === "create_replacement_order" ? adminOrderUrl(handle, r.id) : ["refund_to_original_payment", "cancel_order"].includes(e.type) ? adminOrderUrl(handle, c.orderStoreId) : null;
        const detail = e.error ? e.error
          : e.type === "create_replacement_order" ? `Order ${r.name}${r.existing ? " (already existed)" : ""}`
          : e.type === "book_reverse_pickup" ? `Pickup ${r.pickup_id}${r.expected_pickup_date ? `, expected ${r.expected_pickup_date}` : ""}`
          : e.type === "refund_to_original_payment" ? `₹${r.amount} refunded in Shopify`
          : e.type === "record_cod_refund" ? `₹${r.amount} recorded, waiting for bank transfer`
          : e.type === "cancel_order" ? `Cancelled${r.refunded && r.refunded !== "0" ? `, ₹${r.refunded} refunded` : ""}`
          : e.type === "request_reattempt" ? "Courier asked to deliver again" : "";
        return (
          <li key={e.key} className="item">
            <div>
              <div className="strong">{ACTION_LABEL[e.type] || e.type}</div>
              <div className={e.error ? "small" : "cell-sub"} style={e.error ? { color: "var(--crimson)" } : undefined}>{detail}</div>
            </div>
            <div style={{ display: "grid", justifyItems: "end", gap: 4 }}>
              <span className={`tag ${e.status === "done" ? "tag-approve" : e.status === "failed" ? "tag-reject" : "tag-neutral"}`}>{e.status === "done" ? "Done" : e.status === "failed" ? "Failed" : "Pending"}</span>
              {link && <a className="ext-link small" href={link} target="_blank" rel="noreferrer">Open in Shopify <ArrowUpRight size={13} /></a>}
            </div>
          </li>
        );
      })}
      {pending.map((p, i) => (
        <li key={`p${i}`} className="item">
          <div>
            <div className="strong">{ACTION_LABEL[p.type] || p.type}</div>
            <div className="cell-sub">{p.amount ? `${inr(p.amount)}, ` : ""}runs {c.decision === "escalate" ? "after team lead approval" : c.decision === "hold" ? "once the hold is cleared" : "next"}</div>
          </div>
          <span className="tag tag-neutral">Planned</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- timeline
export function Timeline({ c }: { c: CaseRecord }) {
  return (
    <ul className="timeline">
      {[...c.timeline].reverse().map((t, i) => (
        <li key={i} className="timeline-item">
          <span className="muted">{when(t.at)}</span>
          <span>{t.event}{t.detail && <div className="cell-sub">{t.detail}</div>}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------- next step: whatever the case is waiting for
export function NextStep({ c, onChange }: { c: CaseRecord; onChange: (c: CaseRecord) => void }) {
  const toast = useToast();
  const { health } = useHealth();
  const isLead = health?.session.role === "lead";
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [bank, setBank] = useState({ accountName: "", accountNumber: "", ifsc: "" });
  const [utr, setUtr] = useState("");

  const act = async (action: string, done: string, extra: Record<string, unknown> = {}) => {
    setBusy(true);
    try {
      const r = await api<{ case: CaseRecord }>(`/api/cases/${encodeURIComponent(c.id)}`, { action, ...extra });
      onChange(r.case);
      toast(done);
    } catch (e: any) {
      toast(e.message, true);
    } finally {
      setBusy(false);
    }
  };

  if (c.status === "escalated") {
    return (
      <div className="lead-box stack" style={{ gap: 12 }}>
        <div>
          <div className="strong">Needs a team lead</div>
          <div className="small muted">Approving runs the planned actions now{c.amount ? `, including the ${inr(c.amount)} refund` : ""}. The policy is re-checked against live data first.</div>
        </div>
        {!isLead && <Notice kind="warn">Sign in as a team lead to approve or reject.</Notice>}
        <div className="field">
          <label className="field-label" htmlFor="lead-note">Note for the record</label>
          <input id="lead-note" className="input" placeholder="Optional" value={note} onChange={e => setNote(e.target.value)} />
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn btn-primary" disabled={busy || !isLead} onClick={() => act("lead_approve", "Approved and actions started", { note })}>Approve{c.amount ? ` and refund ${inrTight(c.amount)}` : " and send replacement"}</button>
          <button className="btn btn-danger" disabled={busy || !isLead} onClick={() => act("lead_reject", "Request rejected", { note })}>Reject request</button>
        </div>
      </div>
    );
  }
  if (c.status === "waiting" && c.waitingOn === "photo") {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div><div className="strong">Waiting for a photo</div><div className="small muted">Ask the customer for a photo of the damaged or leaked item. When it arrives, the case is re-checked and resolved.</div></div>
        <div><button className="btn btn-primary" disabled={busy} onClick={() => act("photo", "Photo recorded; case re-checked")}>Photo received</button></div>
      </div>
    );
  }
  if (c.status === "waiting" && c.waitingOn === "identity") {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div><div className="strong">Confirm who is asking</div><div className="small muted">Neither the phone nor the email matches the order. Verify the requester another way (for example, a call to the number on the order), then confirm.</div></div>
        <div><button className="btn btn-primary" disabled={busy} onClick={() => act("verify_identity", "Identity confirmed; case re-checked")}>Identity verified</button></div>
      </div>
    );
  }
  if (c.status === "waiting") {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <div><div className="strong">{c.waitingOn === "rto_delivered" ? "Waiting for the parcel to reach the warehouse" : "Waiting for the courier"}</div>
          <div className="small muted">{c.waitingOn === "rto_delivered" ? "The refund is issued automatically when the courier reports the parcel back at the warehouse." : "Courier tracking couldn't be read. The case is re-checked automatically; you can also re-check now."}</div></div>
        <div><button className="btn" disabled={busy} onClick={() => act("retry", "Re-checked with live tracking")}>Re-check now</button></div>
      </div>
    );
  }
  if (c.status === "action_failed") {
    return (
      <div className="stack" style={{ gap: 10 }}>
        <Notice kind="bad">An action failed in the store or with the courier. Finished actions are never repeated, so retrying is safe.</Notice>
        <div><button className="btn btn-primary" disabled={busy} onClick={() => act("retry", "Retried")}>Retry failed actions</button></div>
      </div>
    );
  }
  if (c.cod && c.cod.status !== "completed") {
    return (
      <div className="stack" style={{ gap: 12 }}>
        <div><div className="strong">Cash on delivery refund of {inr(c.cod.amount)}</div>
          <div className="small muted">There is no card or UPI to refund to. Collect the customer's bank details; finance enters the transfer reference (UTR) once paid.</div></div>
        {c.cod.status === "awaiting_bank_details" ? (
          <>
            <div className="grid-3">
              <div className="field"><label className="field-label" htmlFor="b-name">Account holder</label><input id="b-name" className="input" value={bank.accountName} onChange={e => setBank({ ...bank, accountName: e.target.value })} /></div>
              <div className="field"><label className="field-label" htmlFor="b-no">Account number</label><input id="b-no" className="input" inputMode="numeric" value={bank.accountNumber} onChange={e => setBank({ ...bank, accountNumber: e.target.value })} /></div>
              <div className="field"><label className="field-label" htmlFor="b-ifsc">IFSC</label><input id="b-ifsc" className="input" placeholder="HDFC0001234" value={bank.ifsc} onChange={e => setBank({ ...bank, ifsc: e.target.value })} /></div>
            </div>
            <div><button className="btn btn-primary" disabled={busy} onClick={() => act("bank_details", "Bank details saved")}>Save bank details</button></div>
          </>
        ) : (
          <>
            {c.cod.bank && <div className="small">Pay to {c.cod.bank.accountName}, account {c.cod.bank.accountNumber}, IFSC {c.cod.bank.ifsc}</div>}
            {!isLead && <Notice kind="warn">Only a team lead or finance can mark the transfer as paid.</Notice>}
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <input className="input" style={{ maxWidth: 280 }} placeholder="Transfer reference (UTR)" value={utr} onChange={e => setUtr(e.target.value)} />
              <button className="btn btn-primary" disabled={busy || !isLead} onClick={() => act("utr", "Transfer recorded; refund complete", { utr })}>Mark as paid</button>
            </div>
          </>
        )}
      </div>
    );
  }
  if (c.status === "in_progress") {
    return <p className="small muted" style={{ margin: 0 }}>Done on our side. The case closes by itself when the courier reports the {c.planned.some(p => p.type === "request_reattempt") ? "delivery" : "pickup back at the warehouse"}.</p>;
  }
  return <p className="small muted" style={{ margin: 0 }}>{c.status === "rejected" ? "Closed. Tell the customer the reason shown above." : "Resolved. Nothing left to do."}</p>;
}
