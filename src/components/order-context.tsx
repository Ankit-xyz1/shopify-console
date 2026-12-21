"use client";
import { ArrowUpRight } from "lucide-react";
import type { CaseRecord } from "@/lib/db";
import type { Order, PastClaim, Shipment } from "@/lib/types";
import { useHealth } from "./data";
import { adminOrderUrl, day, humanize, inr } from "./format";
import { Notice } from "./ui";

export interface OrderLookup {
  found: boolean; ref?: string; order?: Order; shipment?: Shipment | null; shipmentError?: string; shipmentNotFound?: boolean;
  claims?: PastClaim[]; cases?: CaseRecord[];
}

const ALERT = new Set(["ndr", "lost", "rto_initiated", "rto_delivered"]);

/** Everything an agent needs to know about an order, from the store and the courier. */
export function OrderContext({ data }: { data: OrderLookup }) {
  const { health } = useHealth();
  const o = data.order!;
  const s = data.shipment;
  const link = adminOrderUrl(health?.shopify.handle, o.storeId);
  return (
    <div className="stack" style={{ gap: 0 }}>
      <div style={{ display: "flex", alignItems: "baseline", gap: 10, flexWrap: "wrap" }}>
        <h3 style={{ margin: 0, fontSize: "var(--t-xl)" }}>{o.ref}</h3>
        {o.cancelled && <span className="tag tag-reject">Cancelled</span>}
        <span className="tag tag-neutral">{o.paymentMethod === "cod" ? "Cash on delivery" : "Prepaid"}</span>
        {link && <a className="ext-link small" style={{ marginLeft: "auto" }} href={link} target="_blank" rel="noreferrer">Open in Shopify <ArrowUpRight size={13} /></a>}
      </div>
      <p className="muted small" style={{ margin: "2px 0 14px" }}>Placed {day(o.createdAt)}</p>

      <dl className="kv">
        <dt>Customer</dt><dd><div className="strong">{o.customer.name}</div><div>{o.customer.phone}</div><div>{o.customer.email}</div></dd>
        <dt>Paid</dt>
        <dd>
          <span className="strong">{inr(o.total)}</span>
          {o.discount > 0 && <div className="cell-sub">after {o.discountCode} discount of {inr(o.discount)}</div>}
          {o.shipping > 0 && <div className="cell-sub">includes {inr(o.shipping)} shipping</div>}
          {!!o.storeRefunded && <div className="cell-sub" style={{ color: "var(--crimson)" }}>{inr(o.storeRefunded)} already refunded</div>}
        </dd>
      </dl>

      <div className="subhead">Items</div>
      <ul className="items">
        {o.lines.map(l => (
          <li key={l.sku} className="item">
            <div><div>{l.title}</div><div className="cell-sub">{l.sku}</div></div>
            <div className="num">{l.quantity} × {inr(l.unitPrice)}</div>
          </li>
        ))}
      </ul>

      <div className="subhead">Delivery{s ? `: ${s.courier}, AWB ${s.awb}` : ""}</div>
      {s ? (
        <ol className="scan">
          {s.history.map((h, i) => {
            const last = i === s.history.length - 1;
            return (
              <li key={i} className={`scan-step ${last ? (ALERT.has(h.status) ? "scan-alert" : "scan-now") : ""}`}>
                <span className="scan-status">{humanize(h.status)}</span><span className="scan-date">{day(h.at)}</span>
              </li>
            );
          })}
        </ol>
      ) : data.shipmentNotFound ? (
        <Notice kind="bad">The courier has no shipment for AWB {o.awb}.</Notice>
      ) : (
        <Notice kind="warn">Live tracking is unavailable right now ({data.shipmentError}). Decisions wait until it can be read.</Notice>
      )}

      {!!data.claims?.length && (
        <>
          <div className="subhead">Earlier claims by this customer</div>
          <ul className="items">
            {data.claims.map((c, i) => (
              <li key={i} className="item">
                <div>
                  <div>{humanize(c.claimType)} on {c.orderRef}</div>
                  <div className="cell-sub">{c.items.map(x => `${x.sku} × ${x.quantity}`).join(", ") || "whole order"}{c.caseId ? `, case ${c.caseId}` : ""}</div>
                </div>
                <div className="num small"><div>{day(c.date)}</div><div className="cell-sub">{c.amount ? inr(c.amount) : humanize(c.status)}</div></div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
