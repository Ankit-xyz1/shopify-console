/**
 * The store the console reads orders from and writes replacements / refunds / cancellations to.
 *  - ShopifyStore: the real Shopify development store (Admin GraphQL API).
 *  - LocalStore: a file-backed simulation seeded from data/orders.json, for running without Shopify
 *    credentials (STORE_MODE=local). It enforces the same refund cap as Shopify.
 */
import fs from "node:fs";
import path from "node:path";
import { toPaisa, toRupeeString, type Paisa } from "./money";
import { seedOrders } from "./seed";
import { getRef, setRef } from "./db";
import { assertNoUserErrors, gql, hasScope, shopifyConfigured, ShopifyError } from "./shopify";
import type { ItemQty, Order } from "./types";

export interface RefundInput {
  items?: ItemQty[];
  amount: Paisa;
  shipping: Paisa;
  fullRefund?: boolean;
  note: string;
  idempotencyKey: string;
}

export interface StoreAdapter {
  kind: "shopify" | "local";
  label: string;
  getOrderByRef(ref: string): Promise<Order | null>;
  createReplacementOrder(order: Order, items: ItemQty[], ctx: { caseId: string; reason: string }): Promise<{ id: string; name: string; existing?: boolean }>;
  refund(order: Order, input: RefundInput): Promise<{ id: string; amount: Paisa; existing?: boolean }>;
  cancelOrder(order: Order, input: { refund: boolean; note: string }): Promise<{ cancelled: boolean; jobId?: string }>;
}

export const VAR_DIR = process.env.VAR_DIR || path.join(process.cwd(), "var");
const validRef = (ref: string) => /^[A-Za-z0-9_-]{1,40}$/.test(ref);

// ============================================================ local simulation

interface LocalState {
  refunds: { orderRef: string; amount: Paisa; key: string; note: string; at: string; items?: ItemQty[] }[];
  replacements: { name: string; caseId: string; orderRef: string; items: ItemQty[]; at: string }[];
  cancelled: Record<string, string>;
}

class LocalStore implements StoreAdapter {
  kind = "local" as const;
  label = "Local store simulation (no Shopify credentials)";
  private file = path.join(VAR_DIR, "local_store.json");
  private orders = new Map(seedOrders().map(o => [o.ref, o]));
  private load(): LocalState {
    try { return JSON.parse(fs.readFileSync(this.file, "utf8")); } catch { return { refunds: [], replacements: [], cancelled: {} }; }
  }
  private save(s: LocalState) {
    fs.mkdirSync(VAR_DIR, { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(s, null, 2));
  }
  async getOrderByRef(ref: string) {
    const o = this.orders.get(ref);
    if (!o) return null;
    const s = this.load();
    const refunded = s.refunds.filter(r => r.orderRef === ref).reduce((a, r) => a + r.amount, 0);
    const units: Record<string, number> = {};
    for (const r of s.refunds.filter(r => r.orderRef === ref)) for (const it of r.items || []) units[it.sku] = (units[it.sku] || 0) + it.quantity;
    if (s.cancelled[ref]) for (const l of o.lines) units[l.sku] = l.quantity;
    return { ...o, storeId: `local:${ref}`, storeName: ref, storeRefunded: refunded, storeRefundedUnits: units, cancelled: !!s.cancelled[ref],
      saleTransaction: o.paymentMethod === "prepaid" ? { id: `local-sale-${ref}`, gateway: "manual" } : { id: `local-sale-${ref}`, gateway: "Cash on Delivery (COD)" } };
  }
  async createReplacementOrder(order: Order, items: ItemQty[], ctx: { caseId: string }) {
    const s = this.load();
    const found = s.replacements.find(r => r.caseId === ctx.caseId);
    if (found) return { id: `local:${found.name}`, name: found.name, existing: true };
    const name = `${order.ref}-R-${ctx.caseId}`;
    s.replacements.push({ name, caseId: ctx.caseId, orderRef: order.ref, items, at: new Date().toISOString() });
    this.save(s);
    return { id: `local:${name}`, name };
  }
  async refund(order: Order, input: RefundInput) {
    const s = this.load();
    const dup = s.refunds.find(r => r.key === input.idempotencyKey);
    if (dup) return { id: dup.key, amount: dup.amount, existing: true };
    const refunded = s.refunds.filter(r => r.orderRef === order.ref).reduce((a, r) => a + r.amount, 0);
    if (refunded + input.amount > order.total) throw new ShopifyError(`Refund would exceed amount paid (${toRupeeString(order.total)})`);
    s.refunds.push({ orderRef: order.ref, amount: input.amount, key: input.idempotencyKey, note: input.note, at: new Date().toISOString(), items: input.items });
    this.save(s);
    return { id: input.idempotencyKey, amount: input.amount };
  }
  async cancelOrder(order: Order, input: { refund: boolean; note: string }) {
    const s = this.load();
    s.cancelled[order.ref] ||= new Date().toISOString();
    if (input.refund && !s.refunds.some(r => r.key === `cancel:${order.ref}`)) {
      const refunded = s.refunds.filter(r => r.orderRef === order.ref).reduce((a, r) => a + r.amount, 0);
      s.refunds.push({ orderRef: order.ref, amount: order.total - refunded, key: `cancel:${order.ref}`, note: input.note, at: new Date().toISOString() });
    }
    this.save(s);
    return { cancelled: true };
  }
}

// ============================================================ Shopify


const ORDER_FIELDS = `
  id name tags cancelledAt displayFinancialStatus email phone processedAt
  customAttributes { key value }
  discountCodes
  totalDiscountsSet { shopMoney { amount } }
  totalShippingPriceSet { shopMoney { amount } }
  originalTotalPriceSet { shopMoney { amount } }
  totalRefundedSet { shopMoney { amount } }
  billingAddress { firstName lastName phone }
  lineItems(first: 50) { nodes { id sku title quantity refundableQuantity variant { id } originalUnitPriceSet { shopMoney { amount } } } }
  transactions(first: 25) { id kind status gateway amountSet { shopMoney { amount } } }
`;

const money = (m: any) => toPaisa(m?.shopMoney?.amount ?? 0);

export function mapShopifyOrder(n: any): Order {
  const attr = Object.fromEntries((n.customAttributes || []).map((a: any) => [a.key, a.value]));
  const sale = (n.transactions || []).find((t: any) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS");
  const name = attr.customer_name || [n.billingAddress?.firstName, n.billingAddress?.lastName].filter(Boolean).join(" ");
  return {
    ref: attr.order_ref || n.name,
    createdAt: (n.processedAt || "").slice(0, 10),
    customer: { name, email: attr.customer_email || n.email || "", phone: attr.customer_phone || n.phone || n.billingAddress?.phone || "" },
    lines: n.lineItems.nodes.map((l: any) => ({ sku: l.sku, title: l.title, quantity: l.quantity, unitPrice: money(l.originalUnitPriceSet), storeLineId: l.id, variantId: l.variant?.id })),
    discountCode: (n.discountCodes || [])[0] || "",
    discount: money(n.totalDiscountsSet),
    shipping: money(n.totalShippingPriceSet),
    total: money(n.originalTotalPriceSet),
    paymentMethod: attr.payment_method === "cod" ? "cod" : "prepaid",
    awb: attr.awb || "",
    storeId: n.id,
    storeName: n.name,
    cancelled: !!n.cancelledAt,
    storeRefunded: money(n.totalRefundedSet),
    storeRefundedUnits: Object.fromEntries(n.lineItems.nodes.filter((l: any) => l.sku && l.quantity > l.refundableQuantity).map((l: any) => [l.sku, l.quantity - l.refundableQuantity])),
    saleTransaction: sale ? { id: sale.id, gateway: sale.gateway } : null,
    financialStatus: n.displayFinancialStatus,
  };
}

class ShopifyStore implements StoreAdapter {
  kind = "shopify" as const;
  label = `Shopify: ${process.env.SHOPIFY_STORE_DOMAIN}`;

  async getOrderByRef(ref: string) {
    if (!validRef(ref)) return null;
    const known = await getRef("order", ref);
    if (known) {
      const d = await gql(`query($id: ID!) { order(id: $id) { ${ORDER_FIELDS} } }`, { id: known });
      if (d.order) return mapShopifyOrder(d.order);
    }
    const d = await gql(`query($q: String!) { orders(first: 10, query: $q) { nodes { ${ORDER_FIELDS} } } }`, { q: `tag:'${ref}'` });
    const n = d.orders.nodes.find((x: any) => !x.tags.includes("replacement") &&
      (x.customAttributes.some((a: any) => a.key === "order_ref" && a.value === ref) || x.name === ref || x.name === `#${ref}`));
    if (!n) return null;
    await setRef("order", ref, n.id);
    return mapShopifyOrder(n);
  }

  private async variantId(sku: string): Promise<string | null> {
    const known = await getRef("variant", sku);
    if (known) return known;
    const d = await gql(`query($q: String!) { productVariants(first: 1, query: $q) { nodes { id sku } } }`, { q: `sku:'${sku}'` });
    const v = d.productVariants.nodes.find((x: any) => x.sku === sku);
    if (v) await setRef("variant", sku, v.id);
    return v?.id || null;
  }

  private async findByTag(tag: string) {
    const d = await gql(`query($q: String!) { orders(first: 5, query: $q) { nodes { id name tags } } }`, { q: `tag:'${tag}'` });
    return d.orders.nodes.find((x: any) => x.tags.includes(tag)) || null;
  }

  async createReplacementOrder(order: Order, items: ItemQty[], ctx: { caseId: string; reason: string }) {
    const caseTag = `case-${ctx.caseId}`;
    const existing = await this.findByTag(caseTag);
    if (existing) return { id: existing.id, name: existing.name, existing: true };
    const lineItems = [];
    for (const it of items) {
      const line = order.lines.find(l => l.sku === it.sku);
      const vid = line?.variantId || (await this.variantId(it.sku));
      const zero = { shopMoney: { amount: "0.00", currencyCode: "INR" } };
      lineItems.push(vid ? { variantId: vid, quantity: it.quantity, priceSet: zero }
        : { title: line?.title || it.sku, sku: it.sku, quantity: it.quantity, priceSet: zero });
    }
    const [first, ...rest] = order.customer.name.split(" ");
    const canUpsertCustomer = await hasScope("write_customers");
    const input = {
      name: `${order.ref}-R-${ctx.caseId}`,
      currency: "INR",
      email: order.customer.email,
      phone: order.customer.phone,
      ...(canUpsertCustomer ? { customer: { toUpsert: { email: order.customer.email, firstName: first, lastName: rest.join(" ") } } } : {}),
      billingAddress: { firstName: first, lastName: rest.join(" "), phone: order.customer.phone, countryCode: "IN" },
      lineItems,
      financialStatus: "PAID",
      tags: ["replacement", `replacement-for-${order.ref}`, caseTag],
      note: `Free replacement for ${order.ref} (${ctx.reason}), support case ${ctx.caseId}.`,
      customAttributes: [
        { key: "replacement_for", value: order.ref },
        { key: "case_id", value: ctx.caseId },
        { key: "customer_email", value: order.customer.email },
        { key: "customer_phone", value: order.customer.phone },
      ],
    };
    const m = `mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
      orderCreate(order: $order, options: $options) { order { id name } userErrors { field message } } }`;
    try {
      const d = await gql(m, { order: input, options: { inventoryBehaviour: "BYPASS", sendReceipt: false, sendFulfillmentReceipt: false } });
      assertNoUserErrors(d.orderCreate, "orderCreate");
      return d.orderCreate.order;
    } catch (e) {
      // outcome unknown (timeout / 5xx): check whether it was created before reporting failure
      const after = await this.findByTag(caseTag).catch(() => null);
      if (after) return { id: after.id, name: after.name, existing: true };
      throw e;
    }
  }

  async refund(order: Order, input: RefundInput) {
    // re-read the live order right before refunding: the store is the last guard against over-refunding
    const live = await this.getOrderByRef(order.ref);
    if (!live?.storeId) throw new ShopifyError(`Order ${order.ref} not found in Shopify`);
    if ((live.storeRefunded || 0) + input.amount > live.total) {
      throw new ShopifyError(`Refund of ${toRupeeString(input.amount)} would exceed amount paid (${toRupeeString(live.total)}, already refunded ${toRupeeString(live.storeRefunded || 0)})`);
    }
    const sale = live.saleTransaction;
    if (!sale) throw new ShopifyError(`Order ${order.ref} has no successful payment transaction to refund against`);
    const refundLineItems = input.fullRefund
      ? live.lines.filter(l => l.storeLineId).map(l => ({ lineItemId: l.storeLineId, quantity: l.quantity, restockType: "NO_RESTOCK" }))
      : (input.items || []).map(it => {
        const l = live.lines.find(x => x.sku === it.sku);
        if (!l?.storeLineId) throw new ShopifyError(`Line ${it.sku} not found on Shopify order ${order.ref}`);
        return { lineItemId: l.storeLineId, quantity: it.quantity, restockType: "NO_RESTOCK" };
      });
    const refundInput: any = {
      orderId: live.storeId,
      note: input.note.slice(0, 250),
      notify: false,
      refundLineItems,
      transactions: [{ orderId: live.storeId, gateway: sale.gateway, kind: "REFUND", amount: toRupeeString(input.amount), parentId: sale.id }],
    };
    if (input.shipping > 0) refundInput.shipping = { amount: toRupeeString(input.shipping) };
    const m = `mutation($input: RefundInput!, $key: String!) {
      refundCreate(input: $input) @idempotent(key: $key) {
        refund { id totalRefundedSet { shopMoney { amount } } } userErrors { field message } } }`;
    const d = await gql(m, { input: refundInput, key: input.idempotencyKey }, { safeToRetry: true });
    assertNoUserErrors(d.refundCreate, "refundCreate");
    return { id: d.refundCreate.refund.id, amount: money(d.refundCreate.refund.totalRefundedSet) };
  }

  async cancelOrder(order: Order, input: { refund: boolean; note: string }) {
    const live = await this.getOrderByRef(order.ref);
    if (!live?.storeId) throw new ShopifyError(`Order ${order.ref} not found in Shopify`);
    if (live.cancelled) return { cancelled: true };
    const m = `mutation($id: ID!, $refund: OrderCancelRefundMethodInput, $note: String) {
      orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, refundMethod: $refund, staffNote: $note) {
        job { id done } orderCancelUserErrors { field message code } } }`;
    const d = await gql(m, { id: live.storeId, refund: input.refund ? { originalPaymentMethodsRefund: true } : null, note: input.note.slice(0, 250) });
    assertNoUserErrors(d.orderCancel, "orderCancel");
    // cancellation runs as a job; wait briefly for it to land
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 1000));
      const o = await gql(`query($id: ID!) { order(id: $id) { cancelledAt } }`, { id: live.storeId });
      if (o.order?.cancelledAt) return { cancelled: true, jobId: d.orderCancel.job?.id };
    }
    return { cancelled: false, jobId: d.orderCancel.job?.id };
  }
}

// ============================================================ selection

const g = globalThis as unknown as { __store?: StoreAdapter };
export function getStore(): StoreAdapter {
  if (g.__store) return g.__store;
  const mode = (process.env.STORE_MODE || "").toLowerCase();
  if (mode === "local") return (g.__store = new LocalStore());
  if (!shopifyConfigured()) {
    throw new ShopifyError("Shopify is not configured. Set SHOPIFY_STORE_DOMAIN with SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET, or STORE_MODE=local to use the local simulation.");
  }
  return (g.__store = new ShopifyStore());
}
