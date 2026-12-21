/**
 * The support policy (data/policy.md) as a pure function.
 * No I/O here: give it the order, the live shipment and the claims, get a decision back.
 * Section numbers in comments refer to policy.md.
 */
import { allocate, formatINR, type Paisa } from "./money";
import type {
  CaseRequest, ItemQty, Order, PastClaim, PlannedAction, PolicyCheck, PolicyResult,
  RefundBreakdown, RefundLineBreakdown, Shipment,
} from "./types";

export const LIMITS = {
  damageWindowDays: 7, // 2.1
  missingWindowDays: 3, // 3.1
  repeatMissingThreshold: 2, // 3.3
  repeatWindowDays: 90, // 3.3
  leadApprovalAbove: 200000 as Paisa, // 4.6: Rs 2,000
};

const IN_TRANSIT = new Set(["picked_up", "in_transit", "out_for_delivery", "shipped", "reached_hub"]);

export interface EvalContext {
  today: string; // YYYY-MM-DD
  order: Order | null;
  shipment: Shipment | null;
  /** Set when the courier could not be reached (after retries). */
  shipmentError?: string;
  /** Courier said the AWB does not exist. */
  shipmentNotFound?: boolean;
  claims: PastClaim[];
}

// ---------------------------------------------------------------- helpers

const DAY = 86_400_000;
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to.slice(0, 10)) - Date.parse(from.slice(0, 10))) / DAY);
}
export const normPhone = (p: string) => (p || "").replace(/\D/g, "").slice(-10);
export const normEmail = (e: string) => (e || "").trim().toLowerCase();

export function deliveredOn(s: Shipment | null): string | null {
  if (!s) return null;
  const d = [...s.history].reverse().find(h => h.status === "delivered");
  return d ? d.at.slice(0, 10) : null;
}

export type ClaimKind = "damaged" | "wrong_item" | "missing" | "not_received" | "cancel" | "reattempt" | "other";

export function classify(req: CaseRequest): ClaimKind {
  const r = (req.reason || "").toLowerCase();
  if (req.requestType === "cancel") return "cancel";
  if (req.requestType === "reattempt") return "reattempt";
  if (req.requestType === "missing" || r === "missing_item" || r === "missing") return "missing";
  if (r === "damaged" || r === "leaked") return "damaged";
  if (r === "wrong_item") return "wrong_item";
  if (r === "not_received" || r === "not_delivered") return "not_received";
  return "other";
}

function itemsText(items: ItemQty[]) {
  return items.map(i => `${i.sku} x${i.quantity}`).join(", ");
}

const counted = (c: PastClaim) => !/rejected|cancelled|reversed/i.test(c.status);

/** Units of each SKU on this order already refunded or replaced (4.5), excluding the current case. */
export function claimedUnits(ref: string, claims: PastClaim[], caseId?: string, only?: "refund") {
  const m = new Map<string, number>();
  for (const c of claims) {
    if (c.orderRef !== ref || !counted(c) || (caseId && c.caseId === caseId)) continue;
    if (only === "refund" && !(c.amount > 0)) continue;
    for (const it of c.items) m.set(it.sku, (m.get(it.sku) || 0) + it.quantity);
  }
  return m;
}

/**
 * Units already refunded/replaced: our ledger, but never less than what the store itself shows as refunded.
 * The store check matters when the ledger is missing something (e.g. a fresh database, or a refund made in the
 * Shopify admin), so the same units can't be refunded twice.
 */
export function unitsAlreadyClaimed(order: Order, claims: PastClaim[], caseId?: string, only?: "refund") {
  const m = claimedUnits(order.ref, claims, caseId, only);
  for (const [sku, n] of Object.entries(order.storeRefundedUnits || {})) m.set(sku, Math.max(m.get(sku) || 0, n));
  return m;
}

/** Money already refunded on the order: the larger of what the store says and what our ledger says (4.4). */
export function previouslyRefunded(order: Order, claims: PastClaim[], caseId?: string): Paisa {
  const ledger = claims
    .filter(c => c.orderRef === order.ref && counted(c) && !(caseId && c.caseId === caseId))
    .reduce((a, c) => a + (c.amount || 0), 0);
  return Math.max(ledger, order.storeRefunded || 0);
}

/**
 * 4.1/4.2: what the customer paid for `items`. An order-level discount is shared across lines
 * in proportion to line value; within a line, units are priced so all units add up to the line.
 * 4.3: shipping only when every item ends up refunded. 4.4: capped at what is still refundable.
 */
export function computeItemRefund(order: Order, items: ItemQty[], claims: PastClaim[], caseId?: string): RefundBreakdown {
  const discounts = allocate(order.discount, order.lines.map(l => l.unitPrice * l.quantity));
  const refundedUnits = unitsAlreadyClaimed(order, claims, caseId, "refund");
  const lines: RefundLineBreakdown[] = [];
  let computed = 0;
  let everyUnitRefunded = true;
  order.lines.forEach((l, i) => {
    const lineValue = l.unitPrice * l.quantity;
    const linePaid = lineValue - discounts[i];
    const want = items.find(x => x.sku === l.sku)?.quantity || 0;
    const before = refundedUnits.get(l.sku) || 0;
    const qty = Math.max(0, Math.min(want, l.quantity - before));
    const cum = (u: number) => (u >= l.quantity ? linePaid : Math.round((linePaid * u) / l.quantity));
    const refund = cum(before + qty) - cum(before);
    if (before + qty < l.quantity) everyUnitRefunded = false;
    computed += refund;
    lines.push({ sku: l.sku, title: l.title, orderedQty: l.quantity, unitPrice: l.unitPrice, lineValue,
      lineDiscount: discounts[i], linePaid, refundQty: qty, refund });
  });
  const shipping = everyUnitRefunded ? order.shipping : 0;
  computed += shipping;
  return finish(order, claims, caseId, lines, shipping, computed);
}

/** Full refund of the order (lost, returned to origin, cancelled before pickup). */
export function computeFullRefund(order: Order, claims: PastClaim[], caseId?: string): RefundBreakdown {
  const discounts = allocate(order.discount, order.lines.map(l => l.unitPrice * l.quantity));
  const lines = order.lines.map((l, i) => ({
    sku: l.sku, title: l.title, orderedQty: l.quantity, unitPrice: l.unitPrice, lineValue: l.unitPrice * l.quantity,
    lineDiscount: discounts[i], linePaid: l.unitPrice * l.quantity - discounts[i], refundQty: l.quantity,
    refund: l.unitPrice * l.quantity - discounts[i],
  }));
  return finish(order, claims, caseId, lines, order.shipping, order.total);
}

function finish(order: Order, claims: PastClaim[], caseId: string | undefined, lines: RefundLineBreakdown[], shipping: Paisa, computed: Paisa): RefundBreakdown {
  const prev = previouslyRefunded(order, claims, caseId);
  const remaining = Math.max(0, order.total - prev);
  const final = Math.min(computed, remaining);
  return { lines, shipping, computed, previouslyRefunded: prev, orderPaid: order.total, remainingRefundable: remaining, final, capped: final < computed };
}

/** 3.3: previous missing-item claims by the same customer (phone OR email) in the last 90 days. */
export function priorMissingClaims(req: CaseRequest, order: Order, claims: PastClaim[], today: string) {
  const phones = new Set([normPhone(req.customerPhone), normPhone(order.customer.phone)].filter(Boolean));
  const emails = new Set([normEmail(req.customerEmail), normEmail(order.customer.email)].filter(Boolean));
  return claims.filter(c =>
    c.claimType === "missing" && counted(c) && !(req.caseId && c.caseId === req.caseId) &&
    (phones.has(normPhone(c.phone)) || emails.has(normEmail(c.email))) &&
    daysBetween(c.date, today) >= 0 && daysBetween(c.date, today) <= LIMITS.repeatWindowDays);
}

// ---------------------------------------------------------------- evaluate

export function evaluate(req: CaseRequest, ctx: EvalContext): PolicyResult {
  const checks: PolicyCheck[] = [];
  const kind = classify(req);
  const out = (decision: PolicyResult["decision"], actionSummary: string, reason: string, extra: Partial<PolicyResult> = {}): PolicyResult =>
    ({ decision, claimType: kind, actions: [], amount: 0, actionSummary, reason, checks, ...extra });

  // --- the order must exist
  const order = ctx.order;
  if (!order) {
    checks.push({ rule: "-", label: "Order exists in store", ok: false, note: `${req.orderRef} not found` });
    return out("reject", "No action; order not found", `Order ${req.orderRef} does not exist in the store, so nothing can be refunded or replaced.`);
  }
  checks.push({ rule: "-", label: "Order exists in store", ok: true, note: order.storeName || order.ref });
  if (order.cancelled) {
    return out("reject", "No action; order already cancelled", `Order ${order.ref} is already cancelled.`);
  }

  // --- 1.1 identity
  const phoneOk = !!req.customerPhone && normPhone(req.customerPhone) === normPhone(order.customer.phone);
  const emailOk = !!req.customerEmail && normEmail(req.customerEmail) === normEmail(order.customer.email);
  const idOk = phoneOk || emailOk || !!req.identityVerified;
  checks.push({ rule: "1.1", label: "Requester phone or email matches customer", ok: idOk,
    note: req.identityVerified ? "verified by agent" : phoneOk ? "phone matches" : emailOk ? "email matches" : "neither matches" });
  if (!idOk) {
    return out("hold", "Hold; verify requester identity", "Neither the requester's phone nor email matches the customer on the order, so the request is on hold until identity is verified.", { waitingOn: "identity" });
  }

  // --- live shipment status is needed for every decision
  const s = ctx.shipment;
  if (!s) {
    if (ctx.shipmentNotFound) {
      checks.push({ rule: "-", label: "Courier tracking", ok: false, note: `AWB ${order.awb} unknown to courier` });
      return out("escalate", "Escalate; courier has no record of the AWB", `The courier has no shipment for AWB ${order.awb}, so a team lead must check the order before anything is done.`, { waitingOn: "team_lead" });
    }
    checks.push({ rule: "-", label: "Courier tracking", ok: null, note: ctx.shipmentError || "unavailable" });
    return out("hold", "Hold; retry courier tracking lookup", "The courier tracking service is unavailable right now, so no decision is made until the live delivery status can be read.", { waitingOn: "courier" });
  }
  const delivered = deliveredOn(s);
  checks.push({ rule: "-", label: "Courier status", ok: null, note: `${s.status}${delivered ? ` (delivered ${delivered})` : ""}` });

  switch (kind) {
    case "cancel": return cancel(req, order, s, ctx, out, checks);
    case "reattempt": return reattempt(order, s, out);
    case "not_received": return notReceived(req, order, s, ctx, out, checks);
    case "damaged":
    case "wrong_item":
    case "missing": return itemClaim(kind, req, order, s, delivered, ctx, out, checks);
    default:
      return out("escalate", "Escalate to team lead; reason not covered by policy",
        `The reason "${req.reason}" is not covered by the support policy, so a team lead must decide.`, { waitingOn: "team_lead" });
  }
}

type Out = (d: PolicyResult["decision"], a: string, r: string, e?: Partial<PolicyResult>) => PolicyResult;

// 6. cancellations
function cancel(req: CaseRequest, order: Order, s: Shipment, ctx: EvalContext, out: Out, checks: PolicyCheck[]): PolicyResult {
  const ok = s.status === "manifested";
  checks.push({ rule: "6.1", label: "Not yet picked up by courier", ok, note: s.status });
  if (!ok) {
    if (s.status === "delivered") return out("reject", "No action; order already delivered", `Order ${order.ref} was already delivered, so it can no longer be cancelled.`);
    return out("reject", "No action; tell customer to refuse delivery",
      `The courier already picked up the parcel (status ${s.status}), so it cannot be cancelled; the customer can refuse the delivery.`);
  }
  if (order.paymentMethod === "cod") {
    return out("approve", "Cancel order in store; nothing to refund (COD)", `Order ${order.ref} is not yet picked up and is cash on delivery, so it is cancelled with nothing to refund.`,
      { actions: [{ type: "cancel_order", restock: true, amount: 0 }] });
  }
  const b = computeFullRefund(order, ctx.claims, req.caseId);
  checks.push({ rule: "6.2", label: "Prepaid: full refund incl. shipping", ok: true, note: formatINR(b.final) });
  const actions: PlannedAction[] = [{ type: "cancel_order", restock: true, amount: b.final, fullRefund: true, shipping: order.shipping }];
  if (b.final > LIMITS.leadApprovalAbove) {
    checks.push({ rule: "4.6", label: "Refund within ₹2,000", ok: false, note: formatINR(b.final) });
    return out("escalate", `Escalate; cancel and refund ${formatINR(b.final)} after team lead approval`,
      `Cancellation refund of ${formatINR(b.final)} is above ₹2,000 and needs team lead approval.`, { actions, amount: b.final, breakdown: b, waitingOn: "team_lead" });
  }
  return out("approve", `Cancel order and refund ${formatINR(b.final)} to original payment`,
    `Order ${order.ref} is not yet picked up (manifested) and is prepaid, so it is cancelled with a full refund including shipping.`, { actions, amount: b.final, breakdown: b });
}

// 7.3 failed delivery
function reattempt(order: Order, s: Shipment, out: Out): PolicyResult {
  if (s.status === "ndr") {
    return out("approve", "Request re-delivery attempt from courier",
      `The courier recorded a failed delivery attempt (ndr) and the customer is available, so a re-delivery attempt is requested.`,
      { actions: [{ type: "request_reattempt" }] });
  }
  if (s.status === "delivered") return out("reject", "No action; already delivered", `Order ${order.ref} is already delivered, so no re-delivery is needed.`);
  return out("reject", "No action; share tracking status", `A re-delivery can only be requested after a failed attempt (ndr); the shipment is currently ${s.status}.`);
}

// 7. parcel never received
function notReceived(req: CaseRequest, order: Order, s: Shipment, ctx: EvalContext, out: Out, checks: PolicyCheck[]): PolicyResult {
  const wantsReplacement = req.requestType === "replacement";
  const st = s.status;
  checks.push({ rule: "7", label: "Delivery status", ok: null, note: st });

  if (IN_TRANSIT.has(st) || st === "manifested") {
    const last = s.history[s.history.length - 1];
    return out("reject", "No action; share tracking status with customer",
      `The parcel is still in transit (${st} since ${last?.at.slice(0, 10)}), so no refund or replacement is due yet.`);
  }
  if (st === "ndr") {
    return out("reject", "No refund; offer re-delivery attempt",
      "The courier recorded a failed delivery attempt (ndr), so no refund is due; a re-delivery can be requested if the customer is available.");
  }
  if (st === "delivered") {
    return out("escalate", "Escalate; courier shows delivered but customer says not received",
      `The courier marked the parcel delivered on ${deliveredOn(s)}, but the customer says it never arrived, so a team lead must investigate.`, { waitingOn: "team_lead" });
  }

  const full = computeFullRefund(order, ctx.claims, req.caseId);
  if (st === "lost") {
    checks.push({ rule: "7.2", label: "Courier marked lost", ok: true });
    if (wantsReplacement) {
      const items = order.lines.map(l => ({ sku: l.sku, quantity: l.quantity }));
      return out("approve", "Create free replacement order in store", "The courier marked the shipment lost and the customer prefers a replacement, so a free replacement order is created.",
        { actions: [{ type: "create_replacement_order", items }], coveredItems: items });
    }
    if (order.paymentMethod === "cod") {
      return out("reject", "No refund (COD not paid); offer replacement", "The shipment was lost but the order is cash on delivery and was never paid for, so there is nothing to refund; a replacement can be offered.");
    }
    return refundDecision(full, order, "full", out, checks,
      `The courier marked the shipment lost, so the customer gets a full refund including shipping.`);
  }

  if (st === "rto_initiated" || st === "rto_delivered") {
    checks.push({ rule: "7.4", label: "Returning to origin: no replacement", ok: !wantsReplacement });
    if (order.paymentMethod === "cod") {
      return out("reject", wantsReplacement ? "No replacement; parcel returning to origin" : "No refund (COD not paid)",
        `The parcel is returning to origin (${st}) and the order is cash on delivery, so there is no replacement and nothing to refund.`);
    }
    if (st === "rto_initiated") {
      return out("hold", `Hold; auto-refund ${formatINR(full.final)} when parcel is back at warehouse`,
        `The parcel is returning to origin (rto_initiated); the full prepaid refund of ${formatINR(full.final)} is issued automatically once the courier reports rto_delivered.`,
        { waitingOn: "rto_delivered", amount: full.final, breakdown: full,
          actions: [{ type: "refund_to_original_payment", amount: full.final, fullRefund: true, shipping: order.shipping }] });
    }
    return refundDecision(full, order, "full", out, checks,
      `The parcel is back at the warehouse (rto_delivered) and the order is prepaid, so the full amount including shipping is refunded${wantsReplacement ? " instead of a replacement" : ""}.`);
  }

  return out("escalate", "Escalate; unexpected courier status", `The courier status "${st}" is not covered by the policy, so a team lead must decide.`, { waitingOn: "team_lead" });
}

// 2. damaged / leaked / wrong item, 3. missing item
function itemClaim(kind: "damaged" | "wrong_item" | "missing", req: CaseRequest, order: Order, s: Shipment, delivered: string | null,
  ctx: EvalContext, out: Out, checks: PolicyCheck[]): PolicyResult {
  if (!delivered || s.status !== "delivered") {
    checks.push({ rule: "2/3", label: "Order delivered", ok: false, note: s.status });
    return out("reject", "No action; order not delivered", `Order ${order.ref} has not been delivered (status ${s.status}), so a ${kind.replace("_", " ")} claim cannot be raised yet.`);
  }

  // 2.5 items must be on the order
  if (!req.items.length) return out("reject", "No action; no items given", "The request does not say which items are affected.");
  for (const it of req.items) {
    const line = order.lines.find(l => l.sku === it.sku);
    if (!line || it.quantity < 1 || it.quantity > line.quantity) {
      checks.push({ rule: "2.5", label: "Items and quantities are on the order", ok: false, note: `${it.sku} x${it.quantity}` });
      return out("reject", "No action; item not on order",
        line ? `The order has only ${line.quantity} of ${it.sku}, not ${it.quantity}.` : `Item ${it.sku} is not part of order ${order.ref}.`);
    }
  }
  checks.push({ rule: "2.5", label: "Items and quantities are on the order", ok: true, note: itemsText(req.items) });

  // 2.1 / 3.1 time window from delivery date
  const age = daysBetween(delivered, req.claimDate || ctx.today);
  const window = kind === "missing" ? LIMITS.missingWindowDays : LIMITS.damageWindowDays;
  const inWindow = age >= 0 && age <= window;
  checks.push({ rule: kind === "missing" ? "3.1" : "2.1", label: `Raised within ${window} days of delivery`, ok: inWindow, note: `${age} days (delivered ${delivered})` });
  if (!inWindow) {
    return out("reject", "No action; outside claim window",
      `The claim was raised ${age} days after delivery on ${delivered}, past the ${window}-day limit for ${kind === "missing" ? "missing items" : "damaged, leaked or wrong items"}.`);
  }

  // 4.5 same item/quantity can't be refunded or replaced twice
  const already = unitsAlreadyClaimed(order, ctx.claims, req.caseId);
  const covered: ItemQty[] = [];
  const dupNotes: string[] = [];
  for (const it of req.items) {
    const line = order.lines.find(l => l.sku === it.sku)!;
    const avail = line.quantity - (already.get(it.sku) || 0);
    const q = Math.min(it.quantity, Math.max(0, avail));
    if (q < it.quantity) dupNotes.push(`${it.sku}: ${it.quantity - q} of ${it.quantity} already refunded/replaced`);
    if (q > 0) covered.push({ sku: it.sku, quantity: q });
  }
  checks.push({ rule: "4.5", label: "Not already refunded or replaced", ok: dupNotes.length === 0 ? true : covered.length ? null : false, note: dupNotes.join("; ") || "no earlier claim on these items" });
  if (!covered.length) {
    return out("reject", "No action; duplicate claim",
      `${itemsText(req.items)} on order ${order.ref} was already refunded or replaced in an earlier claim, so it cannot be claimed again.`);
  }

  // 2.2 photo for damaged/leaked
  if (kind === "damaged") {
    checks.push({ rule: "2.2", label: "Photo provided", ok: req.photoProvided });
    if (!req.photoProvided) {
      return out("hold", "Hold; ask customer for a photo", `A photo is required for a ${req.reason} item and none was provided, so the request is on hold until the customer sends one.`, { waitingOn: "photo", coveredItems: covered });
    }
  }

  // 3.2 / 3.3 repeat missing-item claims
  if (kind === "missing") {
    const prior = priorMissingClaims(req, order, ctx.claims, ctx.today);
    const repeat = prior.length >= LIMITS.repeatMissingThreshold;
    checks.push({ rule: "3.3", label: "Fewer than 2 missing-item claims in 90 days", ok: !repeat,
      note: prior.length ? prior.map(c => `${c.orderRef} ${c.date}`).join(", ") : "none" });
    const actions: PlannedAction[] = [{ type: "create_replacement_order", items: covered }];
    if (repeat) {
      return out("escalate", "Escalate to team lead; replacement on hold",
        `The same customer (matched by phone or email) already made ${prior.length} missing-item claims in the last 90 days (${prior.map(c => c.orderRef).join(", ")}), so a team lead must review.`,
        { waitingOn: "team_lead", actions, coveredItems: covered });
    }
    return out("approve", "Create free replacement order in store",
      `Missing item reported ${age} day${age === 1 ? "" : "s"} after delivery with ${prior.length ? "only one" : "no"} earlier missing-item claim in 90 days, so a free replacement is sent.`,
      { actions, coveredItems: covered });
  }

  // 2.3 replacement or refund, 2.4 reverse pickup for wrong item
  const label = kind === "wrong_item" ? "wrong item" : `${req.reason} item`;
  const pickup: PlannedAction[] = kind === "wrong_item" ? [{ type: "book_reverse_pickup", items: covered, note: "wrong item sent" }] : [];
  const partial = dupNotes.length ? ` (${dupNotes.join("; ")}, so only ${itemsText(covered)} is covered)` : "";

  if (req.requestType === "replacement") {
    return out("approve", `Create free replacement order${pickup.length ? " and book reverse pickup" : ""}`,
      `${cap(label)} reported ${age} day${age === 1 ? "" : "s"} after delivery${kind === "damaged" ? " with a photo" : ""}, so a free replacement is sent${pickup.length ? " and the wrong product is picked up" : ""}${partial}.`,
      { actions: [{ type: "create_replacement_order", items: covered }, ...pickup], coveredItems: covered });
  }

  const b = computeItemRefund(order, covered, ctx.claims, req.caseId);
  const discNote = order.discount ? ` after its share of the ${order.discountCode || "order"} discount` : "";
  return refundDecision(b, order, "items", out, checks,
    `${cap(label)} reported ${age} day${age === 1 ? "" : "s"} after delivery${kind === "damaged" ? " with a photo" : ""}, so the customer is refunded what they paid for it${discNote}${pickup.length ? " and the wrong product is picked up" : ""}${partial}.`,
    pickup, covered);
}

function refundDecision(b: RefundBreakdown, order: Order, scope: "items" | "full", out: Out, checks: PolicyCheck[], why: string,
  extraActions: PlannedAction[] = [], covered?: ItemQty[]): PolicyResult {
  checks.push({ rule: "4.4", label: "Total refunds stay within amount paid", ok: !b.capped || b.final > 0,
    note: `paid ${formatINR(b.orderPaid)}, earlier refunds ${formatINR(b.previouslyRefunded)}, remaining ${formatINR(b.remainingRefundable)}` });
  if (b.final <= 0) {
    return out("reject", "No refund; order already fully refunded", `Earlier refunds of ${formatINR(b.previouslyRefunded)} already equal what was paid for order ${order.ref}.`, { breakdown: b });
  }
  const capNote = b.capped ? ` (capped at the ${formatINR(b.remainingRefundable)} still refundable)` : "";
  const refundAction: PlannedAction = order.paymentMethod === "cod"
    ? { type: "record_cod_refund", amount: b.final, shipping: b.shipping, fullRefund: scope === "full", items: covered }
    : { type: "refund_to_original_payment", amount: b.final, shipping: b.shipping, fullRefund: scope === "full", items: covered };
  const actions = [refundAction, ...extraActions];
  const how = order.paymentMethod === "cod" ? "record COD refund awaiting bank transfer" : "refund to original payment";
  const pickupTxt = extraActions.some(a => a.type === "book_reverse_pickup") ? " and book reverse pickup" : "";

  const over = b.final > LIMITS.leadApprovalAbove;
  checks.push({ rule: "4.6", label: "Single refund within ₹2,000", ok: !over, note: formatINR(b.final) });
  if (over) {
    return out("escalate", `Escalate; ${how} ${formatINR(b.final)}${pickupTxt} after team lead approval`,
      `The refund of ${formatINR(b.final)} is above ₹2,000, so it needs team lead approval before it is issued.`,
      { actions, amount: b.final, breakdown: b, waitingOn: "team_lead", coveredItems: covered });
  }
  const codTail = order.paymentMethod === "cod" ? " As the order is cash on delivery, bank details are collected and the refund is recorded as awaiting transfer." : "";
  return out("approve", `${cap(how)} ${formatINR(b.final)}${pickupTxt}`, `${why}${capNote}${codTail}`.trim(),
    { actions, amount: b.final, breakdown: b, coveredItems: covered });
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
