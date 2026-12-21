/** Loaders for the files in data/. Server-side only. */
import fs from "node:fs";
import path from "node:path";
import { toPaisa } from "./money";
import type { CaseRequest, ItemQty, Order, PastClaim, RequestType, Shipment } from "./types";

export const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");

export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some(c => c !== "")) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell);
  if (row.some(c => c !== "")) rows.push(row);
  const [head, ...body] = rows;
  return body.map(r => Object.fromEntries(head.map((h, i) => [h.trim(), (r[i] ?? "").trim()])));
}

export function csvCell(v: string | number): string {
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** "SKU:1;SKU2:2" -> [{sku, quantity}] */
export function parseItems(s: string): ItemQty[] {
  return (s || "").split(";").map(x => x.trim()).filter(Boolean).map(x => {
    const [sku, q] = x.split(":");
    return { sku: sku.trim(), quantity: Number(q ?? 1) };
  });
}

interface RawOrder {
  order_ref: string; created_at: string;
  customer: { name: string; email: string; phone: string };
  line_items: { sku: string; title: string; quantity: number; unit_price: number }[];
  discount_code: string; discount_amount: number; shipping: number; total: number;
  payment_method: "prepaid" | "cod"; awb: string;
}

export function rawOrders(): RawOrder[] {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, "orders.json"), "utf8"));
}

export function toOrder(o: RawOrder): Order {
  return {
    ref: o.order_ref, createdAt: o.created_at, customer: { ...o.customer },
    lines: o.line_items.map(l => ({ sku: l.sku, title: l.title, quantity: l.quantity, unitPrice: toPaisa(l.unit_price) })),
    discountCode: o.discount_code || "", discount: toPaisa(o.discount_amount || 0), shipping: toPaisa(o.shipping || 0),
    total: toPaisa(o.total), paymentMethod: o.payment_method, awb: o.awb,
  };
}

export function seedOrders(): Order[] {
  return rawOrders().map(toOrder);
}

export function products(): { sku: string; title: string; price: number }[] {
  return parseCsv(fs.readFileSync(path.join(DATA_DIR, "products.csv"), "utf8")).map(r => ({ sku: r.sku, title: r.title, price: Number(r.price_inr) }));
}

export function seedShipments(): Shipment[] {
  const p = path.join(DATA_DIR, "courier_shipments.json");
  if (!fs.existsSync(p)) return [];
  return JSON.parse(fs.readFileSync(p, "utf8")).map((s: any) => ({ awb: s.awb, orderRef: s.order_ref, courier: s.courier, status: s.current_status, history: s.history }));
}

export function historyClaims(): PastClaim[] {
  return parseCsv(fs.readFileSync(path.join(DATA_DIR, "claims_history.csv"), "utf8")).map(r => ({
    orderRef: r.order_ref, phone: r.customer_phone, email: r.customer_email, claimType: r.claim_type,
    items: parseItems(r.items), amount: toPaisa(r.amount || 0), status: r.status, date: r.date, source: "history" as const,
  }));
}

export function testCases(): CaseRequest[] {
  return parseCsv(fs.readFileSync(path.join(DATA_DIR, "test_cases.csv"), "utf8")).map(r => ({
    caseId: r.case_id, orderRef: r.order_ref, requestType: r.request_type as RequestType, items: parseItems(r.items),
    reason: r.reason, customerPhone: r.customer_phone, customerEmail: r.customer_email, claimDate: r.claim_date,
    photoProvided: /^y/i.test(r.photo_provided),
  }));
}

export function policyToday(): string {
  return process.env.POLICY_TODAY || new Date().toISOString().slice(0, 10);
}
