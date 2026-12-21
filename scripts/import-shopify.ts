/**
 * Loads data/products.csv and data/orders.json into your Shopify development store, then replays the
 * refunds from data/claims_history.csv so the store's refunded totals match the claims history.
 *
 *   npm run import:shopify                  # everything (resumable: already-imported orders are skipped)
 *   npm run import:shopify -- --products    # products only
 *   npm run import:shopify -- --orders      # orders only
 *   npm run import:shopify -- --history     # historical refunds only
 *   npm run import:shopify -- --limit 5     # first N orders (for a quick trial)
 *
 * Development stores accept at most 5 new orders per minute through orderCreate, so a full import of
 * 101 orders takes about 21 minutes. Progress is saved to the shopify_refs table after every order.
 */
import "./env";
import { toPaisa, toRupeeString } from "../src/lib/money";
import { historyClaims, products, rawOrders, seedShipments } from "../src/lib/seed";
import { assertNoUserErrors, gql, hasScope, shopifyAuthInfo, shopifyConfigured } from "../src/lib/shopify";
import { listRefs, setRef } from "../src/lib/db";
import { getStore } from "../src/lib/store";

interface Refs { orders: Record<string, string>; variants: Record<string, string>; locationId?: string }
async function loadRefs(): Promise<Refs> {
  const loc = await listRefs("location");
  return { orders: await listRefs("order"), variants: await listRefs("variant"), locationId: loc.fulfillment };
}

const args = process.argv.slice(2);
const only = (f: string) => !args.some(a => ["--products", "--orders", "--history"].includes(a)) || args.includes(f);
const limitIdx = args.indexOf("--limit");
const LIMIT = limitIdx >= 0 ? Number(args[limitIdx + 1]) : Infinity;
const ORDER_GAP_MS = Number(process.env.IMPORT_ORDER_GAP_MS || 12_500); // 5 orders/min on dev stores
let CAN_UPSERT_CUSTOMER = true;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const money = (rupees: number) => ({ shopMoney: { amount: toRupeeString(toPaisa(rupees)), currencyCode: "INR" } });

const FULFILLMENT_STATUS: Record<string, string> = {
  picked_up: "CARRIER_PICKED_UP", in_transit: "IN_TRANSIT", out_for_delivery: "OUT_FOR_DELIVERY", delivered: "DELIVERED",
  ndr: "ATTEMPTED_DELIVERY", lost: "FAILURE", rto_initiated: "FAILURE", rto_delivered: "FAILURE",
};

async function main() {
  if (!shopifyConfigured()) {
    console.error("Set SHOPIFY_STORE_DOMAIN, SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env first (see README).");
    process.exit(1);
  }
  const shop = (await gql(`{ shop { name currencyCode myshopifyDomain } }`)).shop;
  console.log(`Store: ${shop.name} (${shop.myshopifyDomain}), currency ${shop.currencyCode}`);
  const auth = shopifyAuthInfo();
  console.log(`Auth: ${auth.method}${"scope" in auth && auth.scope ? `; token scopes: ${auth.scope}` : ""}`);
  // Refuse to start without the scopes the brief needs: a half import (orders without real products) can't be
  // repaired by re-running, because already-imported orders are skipped.
  const required = ["write_products", "write_orders"];
  const recommended = ["write_customers", "read_locations", "write_merchant_managed_fulfillment_orders", "read_all_orders"];
  const missingReq = [];
  for (const s of required) if (!(await hasScope(s))) missingReq.push(s);
  const missingRec = [];
  for (const s of recommended) if (!(await hasScope(s))) missingRec.push(s);
  if (missingReq.length) {
    console.error(`The app's token is missing required scopes: ${missingReq.join(", ")}.\nIn the Dev Dashboard: app > Versions > new version with these scopes > Release, then approve the update on the store. Nothing was imported.`);
    process.exit(1);
  }
  if (missingRec.length) console.warn(`WARNING: missing recommended scopes ${missingRec.join(", ")}: customers/fulfillment details will be skipped where needed.`);
  CAN_UPSERT_CUSTOMER = await hasScope("write_customers");
  if (shop.currencyCode !== "INR") console.warn("WARNING: store currency is not INR. Set it to INR in Settings > General > Store currency before importing.");

  const map = await loadRefs();
  if (only("--products")) await importProducts(map);
  if (only("--orders")) await importOrders(map);
  if (only("--history")) await replayHistory();
  console.log("Done.");
  process.exit(0);
}

async function importProducts(map: Refs) {
  const m = `mutation($identifier: ProductSetIdentifiers, $input: ProductSetInput!) {
    productSet(identifier: $identifier, input: $input, synchronous: true) {
      product { id handle variants(first: 1) { nodes { id sku } } } userErrors { field message } } }`;
  for (const p of products()) {
    const handle = p.sku.toLowerCase();
    const d = await gql(m, {
      identifier: { handle },
      input: {
        title: p.title, handle, status: "ACTIVE", vendor: "Support console import", productType: "Skincare",
        productOptions: [{ name: "Title", values: [{ name: "Default Title" }] }],
        variants: [{ optionValues: [{ optionName: "Title", name: "Default Title" }], price: toRupeeString(toPaisa(p.price)), sku: p.sku,
          inventoryItem: { tracked: false }, inventoryPolicy: "CONTINUE" }],
      },
    });
    assertNoUserErrors(d.productSet, `productSet ${p.sku}`);
    map.variants[p.sku] = d.productSet.product.variants.nodes[0].id;
    await setRef("variant", p.sku, map.variants[p.sku]);
    console.log(`product ${p.sku} -> ${map.variants[p.sku]}`);
  }
}

/** Locations to try for fulfilling imported orders; the one that worked last time comes first. */
async function locationCandidates(map: Refs): Promise<string[]> {
  try {
    const d = await gql(`{ locations(first: 20) { nodes { id name isActive fulfillsOnlineOrders } } }`);
    const ids: string[] = d.locations.nodes.filter((l: any) => l.isActive).map((l: any) => l.id);
    return map.locationId && ids.includes(map.locationId) ? [map.locationId, ...ids.filter(i => i !== map.locationId)] : ids;
  } catch (e: any) {
    console.warn(`Could not read locations (${e.message}); orders will be imported unfulfilled.`);
    return [];
  }
}

async function findOrder(ref: string): Promise<string | null> {
  const d = await gql(`query($q: String!) { orders(first: 5, query: $q) { nodes { id name tags customAttributes { key value } } } }`, { q: `tag:'${ref}'` });
  const n = d.orders.nodes.find((x: any) => !x.tags.includes("replacement") && x.customAttributes.some((a: any) => a.key === "order_ref" && a.value === ref));
  return n?.id || null;
}

async function importOrders(map: Refs) {
  let locs = await locationCandidates(map);
  const ships = new Map(seedShipments().map(s => [s.awb, s]));
  const m = `mutation($order: OrderCreateOrderInput!, $options: OrderCreateOptionsInput) {
    orderCreate(order: $order, options: $options) {
      order { id name totalPriceSet { shopMoney { amount } } } userErrors { field message } } }`;
  let created = 0;
  for (const o of rawOrders()) {
    if (created >= LIMIT) break;
    if (map.orders[o.order_ref]) { continue; }
    const existing = await findOrder(o.order_ref);
    if (existing) { map.orders[o.order_ref] = existing; await setRef("order", o.order_ref, existing); console.log(`${o.order_ref} already in store`); continue; }

    const ship = ships.get(o.awb);
    const status = ship?.status || "manifested";
    const shipped = status !== "manifested";
    const collected = o.payment_method === "prepaid" || status === "delivered";
    const [first, ...rest] = o.customer.name.split(" ");
    const lineItems = o.line_items.map(l => {
      const vid = map.variants[l.sku];
      return vid ? { variantId: vid, quantity: l.quantity, priceSet: money(l.unit_price) }
        : { title: l.title, sku: l.sku, quantity: l.quantity, priceSet: money(l.unit_price) };
    });
    const order: any = {
      name: o.order_ref,
      currency: "INR",
      processedAt: `${o.created_at}T10:00:00+05:30`,
      email: o.customer.email,
      phone: o.customer.phone,
      ...(CAN_UPSERT_CUSTOMER ? { customer: { toUpsert: { email: o.customer.email, firstName: first, lastName: rest.join(" ") } } } : {}),
      billingAddress: { firstName: first, lastName: rest.join(" "), phone: o.customer.phone, countryCode: "IN" },
      lineItems,
      shippingLines: o.shipping > 0 ? [{ title: "Standard shipping", priceSet: money(o.shipping) }] : [],
      financialStatus: collected ? "PAID" : "PENDING",
      transactions: collected ? [{ kind: "SALE", status: "SUCCESS", gateway: o.payment_method === "cod" ? "Cash on Delivery (COD)" : "manual", amountSet: money(o.total) }] : [],
      tags: [o.order_ref, "imported", `payment-${o.payment_method}`, `awb-${o.awb}`],
      note: `Imported test order ${o.order_ref}. Courier AWB ${o.awb}.`,
      customAttributes: [
        { key: "order_ref", value: o.order_ref },
        { key: "awb", value: o.awb },
        { key: "payment_method", value: o.payment_method },
        { key: "customer_name", value: o.customer.name },
        { key: "customer_email", value: o.customer.email },
        { key: "customer_phone", value: o.customer.phone },
      ],
    };
    if (o.discount_code && o.discount_amount > 0) {
      // Fixed amount = exactly the discount in orders.json, so totals match to the paisa.
      order.discountCode = { itemFixedDiscountCode: { code: o.discount_code, amountSet: money(o.discount_amount) } };
    }
    if (shipped && locs.length) {
      order.fulfillmentStatus = "FULFILLED";
      order.fulfillment = { locationId: locs[0], notifyCustomer: false, trackingNumber: o.awb, trackingCompany: ship?.courier || "Courier",
        shipmentStatus: FULFILLMENT_STATUS[status] || "IN_TRANSIT" };
    }

    for (let attempt = 1; ; attempt++) {
      try {
        const d = await gql(m, { order, options: { inventoryBehaviour: "BYPASS", sendReceipt: false, sendFulfillmentReceipt: false } });
        assertNoUserErrors(d.orderCreate, `orderCreate ${o.order_ref}`);
        const got = toPaisa(d.orderCreate.order.totalPriceSet.shopMoney.amount);
        map.orders[o.order_ref] = d.orderCreate.order.id;
        await setRef("order", o.order_ref, d.orderCreate.order.id);
        if (order.fulfillment && map.locationId !== order.fulfillment.locationId) {
          map.locationId = order.fulfillment.locationId;
          await setRef("location", "fulfillment", order.fulfillment.locationId);
        }
        created++;
        const okTotal = got === toPaisa(o.total);
        console.log(`${o.order_ref} -> ${d.orderCreate.order.id} total ${toRupeeString(got)} ${okTotal ? "OK" : `MISMATCH (expected ${o.total})`}`);
        break;
      } catch (e: any) {
        // The products may be stocked at another location: try the next one, and remember the one that works.
        if (/fulfillable at the given location/i.test(e.message) && order.fulfillment) {
          locs = locs.filter(l => l !== order.fulfillment.locationId);
          if (locs.length) { order.fulfillment.locationId = locs[0]; attempt--; continue; }
          console.warn(`${o.order_ref}: no location can fulfil these items; importing it unfulfilled.`);
          delete order.fulfillment; delete order.fulfillmentStatus; attempt--; continue;
        }
        const limited = /too many|rate|throttl|limit/i.test(e.message);
        if (attempt >= 5 || !limited) {
          // the order may have been created even though the call failed: check before giving up
          const id = await findOrder(o.order_ref).catch(() => null);
          if (id) { map.orders[o.order_ref] = id; await setRef("order", o.order_ref, id); console.log(`${o.order_ref} created (confirmed by lookup)`); break; }
          throw e;
        }
        console.log(`${o.order_ref}: store limit hit, waiting 60s…`);
        await sleep(60_000);
      }
    }
    await sleep(ORDER_GAP_MS);
  }
  console.log(`Orders created this run: ${created}; in store: ${Object.keys(map.orders).length}/${rawOrders().length}`);
}

/** Make the store's refund history match claims_history.csv (policy 4.4 relies on it). */
async function replayHistory() {
  const store = getStore();
  for (const c of historyClaims().filter(c => c.amount > 0 && /refund/i.test(c.status))) {
    const order = await store.getOrderByRef(c.orderRef);
    if (!order) { console.warn(`history: ${c.orderRef} not in store, skipped`); continue; }
    if ((order.storeRefunded || 0) >= c.amount) { console.log(`history: ${c.orderRef} already refunded ${toRupeeString(order.storeRefunded || 0)}`); continue; }
    const r = await store.refund(order, { items: c.items, amount: c.amount, shipping: 0, note: `Historical claim ${c.date} (claims_history.csv)`,
      idempotencyKey: `history:${c.orderRef}:${c.items.map(i => `${i.sku}x${i.quantity}`).join(",")}` });
    console.log(`history: refunded ${toRupeeString(c.amount)} on ${c.orderRef} (${r.id})`);
  }
}

main().catch(e => { console.error(e.message, e.details ? JSON.stringify(e.details) : ""); process.exit(1); });
