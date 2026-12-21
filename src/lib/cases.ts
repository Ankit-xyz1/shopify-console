/**
 * Case orchestration: fetch order (store) + live tracking (courier) -> policy -> do the actions.
 *
 * Safety properties:
 *  - One case at a time per order (Postgres advisory lock per order), so two agents, two app instances or a
 *    webhook racing an agent can't double-refund the same order.
 *  - Every action has a stable key (caseId:index:type); finished actions are never repeated, and
 *    store/courier calls are themselves idempotent (Shopify @idempotent refunds, tag lookup for
 *    replacement orders, courier de-duplicates reverse pickups per AWB).
 *  - Right before any refund, the cap is re-checked against the live store order and the claims ledger.
 */
import * as courier from "./courier";
import {
  claimEvent, getCase, getPickup, listCases, listClaims, nextCaseId, nowIso, releaseEvent, saveCase, setCaseClaim, updateCase,
  updateCaseClaim, upsertPickup, upsertShipment, withLock, type CaseRecord, type CaseStatus, type ExecutedAction,
} from "./db";
import { formatINR, toRupeeString, type Paisa } from "./money";
import { classify, evaluate, previouslyRefunded, type EvalContext } from "./policy";
import { policyToday } from "./seed";
import { getStore } from "./store";
import type { CaseRequest, Order, PastClaim, PlannedAction, Shipment } from "./types";

export { getCase, listCases };

export class CaseError extends Error {
  constructor(message: string, public status = 400) { super(message); }
}

/** Claims history (loaded from claims_history.csv into the claims table) + claims approved in the console. */
export const allClaims = (): Promise<PastClaim[]> => listClaims();

const orderLock = <T>(ref: string, fn: () => Promise<T>) => withLock(`order:${ref}`, fn);

// ------------------------------------------------------------------ lookups

export interface LiveContext {
  order: Order | null;
  shipment: Shipment | null;
  shipmentError?: string;
  shipmentNotFound?: boolean;
}

export async function loadLive(orderRef: string): Promise<LiveContext> {
  let order: Order | null;
  try {
    order = await getStore().getOrderByRef(orderRef.trim());
  } catch (e: any) {
    throw new CaseError(`Store unavailable: ${e.message}`, 502);
  }
  if (!order) return { order: null, shipment: null };
  if (!order.awb) return { order, shipment: null, shipmentNotFound: true };
  try {
    const shipment = await courier.getShipment(order.awb);
    if (!shipment) return { order, shipment: null, shipmentNotFound: true };
    await upsertShipment(shipment.awb, shipment.status, shipment.orderRef).catch(() => {});
    return { order, shipment };
  } catch (e: any) {
    return { order, shipment: null, shipmentError: e.message };
  }
}

// ------------------------------------------------------------------ submit / evaluate

function validate(req: CaseRequest): CaseRequest {
  const types = ["refund", "replacement", "missing", "cancel", "reattempt"];
  if (!req.orderRef || !/^[A-Za-z0-9_-]{1,40}$/.test(req.orderRef.trim())) throw new CaseError("A valid order reference is required");
  if (!types.includes(req.requestType)) throw new CaseError(`request type must be one of ${types.join(", ")}`);
  if (!req.customerPhone && !req.customerEmail) throw new CaseError("Requester phone or email is required");
  const items = (req.items || []).filter(i => i && i.sku).map(i => ({ sku: String(i.sku).trim(), quantity: Math.trunc(Number(i.quantity)) }));
  if (items.some(i => !(i.quantity >= 1 && i.quantity <= 100))) throw new CaseError("Item quantities must be whole numbers from 1 to 100");
  if (req.caseId && !/^[A-Za-z0-9_-]{1,40}$/.test(req.caseId)) throw new CaseError("Invalid case id");
  const claimDate = req.claimDate || policyToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(claimDate)) throw new CaseError("claim date must be YYYY-MM-DD");
  return { ...req, orderRef: req.orderRef.trim(), items, claimDate, reason: (req.reason || "").trim().toLowerCase(), photoProvided: !!req.photoProvided };
}

const FINAL: CaseStatus[] = ["resolved", "rejected", "escalated", "awaiting_transfer", "in_progress"];

/** Create (or idempotently re-submit) a case and resolve it. */
export async function submitCase(input: CaseRequest, opts: { execute?: boolean } = {}): Promise<CaseRecord> {
  const req = validate(input);
  const caseId = req.caseId || (await nextCaseId());
  return orderLock(req.orderRef, async () => {
    const existing = await getCase(caseId);
    if (existing && existing.orderRef !== req.orderRef) throw new CaseError(`Case ${caseId} already exists for another order`, 409);
    if (existing && FINAL.includes(existing.status)) return existing; // same case submitted twice: no double action
    if (existing?.status === "action_failed") return executePlanned(caseId);
    return evaluateAndApply(caseId, { ...req, caseId }, existing ? "re-submitted" : "created", opts.execute !== false);
  });
}

/** Run the policy on live data and save the outcome. Callers hold the order lock. */
async function evaluateAndApply(caseId: string, req: CaseRequest, why: string, execute = true): Promise<CaseRecord> {
  const live = await loadLive(req.orderRef);
  const ctx: EvalContext = { today: policyToday(), ...live, claims: await allClaims() };
  const r = evaluate(req, ctx);
  const kind = classify(req);
  const status: CaseStatus =
    r.decision === "reject" ? "rejected" : r.decision === "hold" ? "waiting" : r.decision === "escalate" ? "escalated" : "in_progress";
  const prev = await getCase(caseId);
  const at = nowIso();
  const quiet = prev && /re-checked|re-evaluated/.test(why) && prev.decision === r.decision && prev.status === status && prev.reason === r.reason;

  await saveCase({
    id: caseId,
    createdAt: prev?.createdAt || at,
    updatedAt: at,
    request: req,
    orderRef: req.orderRef,
    claimType: kind,
    decision: r.decision,
    status,
    waitingOn: r.waitingOn,
    amount: r.amount,
    actionSummary: r.actionSummary,
    reason: r.reason,
    checks: r.checks,
    breakdown: r.breakdown,
    planned: r.actions,
    executed: prev?.executed || [],
    // automatic re-checks only leave a trace when they change something
    timeline: quiet ? prev!.timeline : [...(prev?.timeline || []), { at, event: `Case ${why}: ${r.decision}`, detail: r.reason }],
    cod: prev?.cod,
    lead: prev?.lead,
    shipmentStatus: live.shipment?.status,
    orderStoreId: live.order?.storeId || prev?.orderStoreId,
    customerName: live.order?.customer.name || prev?.customerName,
    initial: prev?.initial || { decision: r.decision, actionSummary: r.actionSummary, amount: r.amount, reason: r.reason, at },
  });
  // Approved and escalated claims enter the ledger now, so a duplicate request (or a second agent)
  // is caught by 4.5 / 3.3 even before the actions finish.
  await setCaseClaim(caseId, (r.decision === "approve" || r.decision === "escalate") && live.order
    ? claimFor(req, kind, r.coveredItems || req.items, 0, r.decision === "escalate" ? "pending_lead" : "approved", live.order)
    : null);
  if (r.decision === "approve" && execute) return executePlanned(caseId);
  return (await getCase(caseId))!;
}

function claimFor(req: CaseRequest, kind: string, items: PastClaim["items"], amount: Paisa, status: string, order: Order): PastClaim {
  const claimType = kind === "missing" ? "missing" : kind === "cancel" ? "cancel" : kind === "reattempt" ? "reattempt" : req.requestType;
  return { orderRef: order.ref, phone: req.customerPhone || order.customer.phone, email: req.customerEmail || order.customer.email,
    claimType, items: kind === "cancel" || kind === "reattempt" ? [] : items, amount, status, date: req.claimDate, source: "console", caseId: req.caseId };
}

// ------------------------------------------------------------------ actions

const actionKey = (caseId: string, i: number, a: PlannedAction) => `${caseId}:${i}:${a.type}`;

/** Do every planned action that isn't done yet. Callers hold the order lock. */
export async function executePlanned(caseId: string): Promise<CaseRecord> {
  const c = await getCase(caseId);
  if (!c) throw new CaseError("Case not found", 404);
  const order = await getStore().getOrderByRef(c.orderRef);
  if (!order) throw new CaseError(`Order ${c.orderRef} not found in store`, 404);

  for (let i = 0; i < c.planned.length; i++) {
    const a = c.planned[i];
    const key = actionKey(caseId, i, a);
    const current = (await getCase(caseId))!;
    if (current.executed.find(x => x.key === key)?.status === "done") continue;
    let entry: ExecutedAction;
    try {
      const result = await runAction(a, order, current, key);
      entry = { key, type: a.type, status: "done", at: nowIso(), result };
    } catch (e: any) {
      entry = { key, type: a.type, status: "failed", at: nowIso(), error: e.message };
    }
    await updateCase(caseId, cc => {
      const idx = cc.executed.findIndex(x => x.key === key);
      if (idx >= 0) cc.executed[idx] = entry; else cc.executed.push(entry);
      cc.timeline.push({ at: entry.at, event: `${a.type} ${entry.status}`, detail: entry.error || summarize(entry) });
    });
  }

  return updateCase(caseId, cc => {
    const failed = cc.executed.some(x => x.status === "failed");
    const cod = cc.planned.some(p => p.type === "record_cod_refund");
    const waitsOnCourier = cc.planned.some(p => p.type === "request_reattempt" || p.type === "book_reverse_pickup");
    cc.status = failed ? "action_failed" : cod && cc.cod?.status !== "completed" ? "awaiting_transfer" : waitsOnCourier ? "in_progress" : "resolved";
    cc.waitingOn = cod && cc.cod?.status === "awaiting_bank_details" ? "bank_details" : undefined;
  });
}

function summarize(e: ExecutedAction): string {
  const r = e.result || {};
  if (r.name) return `store order ${r.name}`;
  if (r.pickup_id) return `pickup ${r.pickup_id}${r.expected_pickup_date ? `, expected ${r.expected_pickup_date}` : ""}`;
  if (r.amount !== undefined) return `amount ₹${r.amount}`;
  return JSON.stringify(r);
}

async function runAction(a: PlannedAction, order: Order, c: CaseRecord, key: string): Promise<Record<string, unknown>> {
  const store = getStore();
  switch (a.type) {
    case "create_replacement_order": {
      const r = await store.createReplacementOrder(order, a.items || [], { caseId: c.id, reason: c.request.reason });
      return { id: r.id, name: r.name, existing: !!r.existing };
    }
    case "refund_to_original_payment": {
      const amount = a.amount || 0;
      await guardRefund(order.ref, c.id, amount);
      const r = await store.refund(order, { items: a.items, amount, shipping: a.shipping || 0, fullRefund: a.fullRefund,
        note: `Support case ${c.id}: ${c.claimType} refund ${formatINR(amount)}`, idempotencyKey: key });
      await updateCaseClaim(c.id, { amount, status: "refunded" });
      return { refund_id: r.id, amount: toRupeeString(amount), existing: !!r.existing };
    }
    case "record_cod_refund": {
      const amount = a.amount || 0;
      await guardRefund(order.ref, c.id, amount);
      await updateCase(c.id, cc => { cc.cod ||= { amount, status: "awaiting_bank_details" }; });
      await updateCaseClaim(c.id, { amount, status: "awaiting_transfer" });
      return { amount: toRupeeString(amount), status: "awaiting_bank_details" };
    }
    case "book_reverse_pickup": {
      const r = await courier.createReversePickup({ awb: order.awb, order_ref: order.ref, items: a.items || [], reason: a.note || c.request.reason });
      await upsertPickup({ pickupId: r.pickup_id, status: r.status, caseId: c.id, awb: order.awb, orderRef: order.ref });
      return { ...r };
    }
    case "cancel_order": {
      const refund = order.paymentMethod === "prepaid" && (a.amount || 0) > 0;
      if (refund) await guardRefund(order.ref, c.id, a.amount || 0);
      const r = await store.cancelOrder(order, { refund, note: `Support case ${c.id}: cancelled before pickup` });
      if (!r.cancelled) throw new Error("Cancellation submitted but not confirmed yet; retry to check");
      if (refund) await updateCaseClaim(c.id, { amount: a.amount || 0, status: "refunded" });
      return { cancelled: true, refunded: refund ? toRupeeString(a.amount || 0) : "0" };
    }
    case "request_reattempt": {
      const r = await courier.requestReattempt(order.awb);
      return { ...r };
    }
  }
}

/** 4.4 at execution time: earlier refunds (live store + ledger) + this refund <= paid. */
async function guardRefund(orderRef: string, caseId: string, amount: Paisa) {
  const live = await getStore().getOrderByRef(orderRef);
  if (!live) throw new Error(`Order ${orderRef} not found`);
  const prev = previouslyRefunded(live, await allClaims(), caseId);
  if (prev + amount > live.total) {
    throw new Error(`Blocked: refund ${formatINR(amount)} + earlier ${formatINR(prev)} exceeds paid ${formatINR(live.total)}`);
  }
}

// ------------------------------------------------------------------ follow-ups

async function mustGet(caseId: string) {
  const c = await getCase(caseId);
  if (!c) throw new CaseError("Case not found", 404);
  return c;
}

export async function updateRequest(caseId: string, patch: { photoProvided?: boolean; identityVerified?: boolean }) {
  const c0 = await mustGet(caseId);
  return orderLock(c0.orderRef, async () => {
    const c = await mustGet(caseId);
    if (c.status !== "waiting") throw new CaseError(`Case is ${c.status}, not waiting`, 409);
    const req = { ...c.request };
    if (patch.photoProvided) req.photoProvided = true;
    if (patch.identityVerified) req.identityVerified = true;
    const what = [patch.photoProvided && "photo received", patch.identityVerified && "identity verified"].filter(Boolean).join(", ") || "re-checked";
    return evaluateAndApply(caseId, req, what);
  });
}

export async function leadDecision(caseId: string, by: string, decision: "approved" | "rejected", note?: string) {
  const c0 = await mustGet(caseId);
  return orderLock(c0.orderRef, async () => {
    const c = await mustGet(caseId);
    if (c.status !== "escalated") throw new CaseError(`Case is ${c.status}, not escalated`, 409);
    const at = nowIso();
    if (decision === "rejected") {
      await setCaseClaim(caseId, null);
      return updateCase(caseId, cc => {
        Object.assign(cc, { status: "rejected", decision: "reject", waitingOn: undefined, lead: { by, decision, note, at },
          actionSummary: "No action; rejected by team lead", reason: `Team lead rejected the request${note ? `: ${note}` : ""}. (${cc.reason})`, amount: 0 });
        cc.timeline.push({ at, event: `Team lead ${by} rejected`, detail: note });
      });
    }
    // Re-check with fresh data: the order may have been refunded or changed since escalation.
    const live = await loadLive(c.orderRef);
    const r = evaluate(c.request, { today: policyToday(), ...live, claims: await allClaims() });
    if (r.decision !== "escalate") {
      const cc = await updateCase(caseId, x => {
        Object.assign(x, { decision: r.decision, reason: r.reason, actionSummary: r.actionSummary, amount: r.amount, planned: r.actions, checks: r.checks,
          status: r.decision === "reject" ? "rejected" : r.decision === "hold" ? "waiting" : "in_progress", waitingOn: r.waitingOn });
        x.timeline.push({ at, event: `Team lead approval re-check changed outcome to ${r.decision}`, detail: r.reason });
      });
      return r.decision === "approve" ? executePlanned(caseId) : cc;
    }
    await updateCase(caseId, cc => {
      Object.assign(cc, { decision: "approve", status: "in_progress", waitingOn: undefined, planned: r.actions, amount: r.amount, breakdown: r.breakdown,
        actionSummary: r.actionSummary.replace(/^Escalate( to team lead)?;\s*/i, "").replace(/ after team lead approval$/, "") + " (approved by team lead)",
        lead: { by, decision, note, at } });
      cc.timeline.push({ at, event: `Team lead ${by} approved`, detail: note });
    });
    await updateCaseClaim(caseId, { status: "approved" });
    return executePlanned(caseId);
  });
}

export async function retryActions(caseId: string) {
  const c = await mustGet(caseId);
  if (c.status === "waiting") return updateRequest(caseId, {});
  if (c.status !== "action_failed") throw new CaseError(`Case is ${c.status}; nothing to retry`, 409);
  return orderLock(c.orderRef, () => executePlanned(caseId));
}

// COD refunds (5.2): bank details -> awaiting transfer -> UTR from finance -> completed
export async function submitBankDetails(caseId: string, bank: { accountName: string; accountNumber: string; ifsc: string }) {
  const accountNumber = String(bank.accountNumber || "").replace(/\s/g, "");
  const ifsc = String(bank.ifsc || "").trim().toUpperCase();
  if (!bank.accountName?.trim()) throw new CaseError("Account holder name is required");
  if (!/^\d{9,18}$/.test(accountNumber)) throw new CaseError("Account number must be 9 to 18 digits");
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(ifsc)) throw new CaseError("IFSC must look like ABCD0123456");
  const c0 = await mustGet(caseId);
  return orderLock(c0.orderRef, async () => {
    const c = await mustGet(caseId);
    if (!c.cod) throw new CaseError("No COD refund on this case", 404);
    if (c.cod.status === "completed") throw new CaseError("COD refund already completed", 409);
    return updateCase(caseId, cc => {
      cc.cod = { ...cc.cod!, status: "awaiting_transfer", bank: { accountName: bank.accountName.trim(), accountNumber, ifsc } };
      cc.waitingOn = undefined;
      cc.timeline.push({ at: nowIso(), event: "Bank details received", detail: `A/c ending ${accountNumber.slice(-4)}, ${ifsc}; refund awaiting transfer` });
    });
  });
}

export async function markTransferred(caseId: string, utr: string, by: string) {
  const ref = String(utr || "").trim().toUpperCase();
  if (!/^[A-Z0-9]{12,22}$/.test(ref)) throw new CaseError("UTR must be 12 to 22 letters/digits");
  const c0 = await mustGet(caseId);
  return orderLock(c0.orderRef, async () => {
    const c = await mustGet(caseId);
    if (!c.cod) throw new CaseError("No COD refund on this case", 404);
    if (c.cod.status === "completed") return c;
    if (c.cod.status !== "awaiting_transfer") throw new CaseError("Bank details are needed before the transfer", 409);
    // Mirror the completed refund in the store so its refunded total stays true (best effort for COD).
    let storeNote = "";
    try {
      const order = await getStore().getOrderByRef(c.orderRef);
      const a = c.planned.find(p => p.type === "record_cod_refund");
      if (order?.saleTransaction && a) {
        const r = await getStore().refund(order, { items: a.items, amount: c.cod.amount, shipping: a.shipping || 0, fullRefund: a.fullRefund,
          note: `Support case ${caseId}: COD refund paid by bank transfer, UTR ${ref}`, idempotencyKey: `${caseId}:cod-utr` });
        storeNote = `; recorded in store as ${r.id}`;
      }
    } catch (e: any) {
      storeNote = `; store record failed: ${e.message}`;
    }
    await updateCaseClaim(caseId, { status: "refunded" });
    return updateCase(caseId, cc => {
      const at = nowIso();
      cc.cod = { ...cc.cod!, status: "completed", utr: ref, completedAt: at };
      cc.status = "resolved";
      cc.timeline.push({ at, event: `COD refund transferred (UTR ${ref}) by ${by}`, detail: `${formatINR(cc.cod.amount)}${storeNote}` });
    });
  });
}

// ------------------------------------------------------------------ courier webhooks

export interface CourierEvent {
  event_id: string;
  type: "shipment.status_changed" | "pickup.status_changed";
  awb?: string;
  pickup_id?: string;
  order_ref?: string;
  status: string;
  at?: string;
}

/** Idempotent: an event_id is processed once even if the courier delivers it several times. */
export async function handleCourierEvent(evt: CourierEvent): Promise<{ duplicate?: boolean; affected: string[] }> {
  if (!evt?.event_id || !evt.type || !evt.status) throw new CaseError("Malformed courier event");
  if (!(await claimEvent(evt))) return { duplicate: true, affected: [] };
  try {
    const affected = evt.type === "shipment.status_changed" ? await onShipmentStatus(evt) : await onPickupStatus(evt);
    return { affected };
  } catch (e) {
    await releaseEvent(evt.event_id).catch(() => {}); // let the courier's retry process it
    throw e;
  }
}

async function onShipmentStatus(evt: CourierEvent): Promise<string[]> {
  const ref = evt.order_ref || "";
  if (evt.awb) await upsertShipment(evt.awb, evt.status, ref || undefined);
  if (!ref) return [];
  return orderLock(ref, async () => {
    const affected: string[] = [];
    for (const c of await listCases({ orderRef: ref })) {
      const cc = await updateCase(c.id, x => {
        x.timeline.push({ at: nowIso(), event: `Courier: shipment ${evt.status}`, detail: evt.event_id });
        x.shipmentStatus = evt.status;
      });
      if (cc.status === "waiting" && (cc.waitingOn === "rto_delivered" || cc.waitingOn === "courier")) {
        // e.g. rto_delivered -> issue the held prepaid refund now
        await evaluateAndApply(cc.id, cc.request, `re-evaluated after courier status ${evt.status}`);
        affected.push(cc.id);
      } else if (cc.status === "in_progress" && cc.planned.some(p => p.type === "request_reattempt")) {
        if (evt.status === "delivered") {
          await updateCase(cc.id, x => { x.status = "resolved"; x.timeline.push({ at: nowIso(), event: "Delivered after re-attempt" }); });
        } else if (evt.status === "ndr" || evt.status === "rto_initiated") {
          await updateCase(cc.id, x => {
            x.status = "escalated";
            x.waitingOn = "team_lead";
            x.timeline.push({ at: nowIso(), event: `Re-attempt failed (${evt.status}); sent to team lead` });
          });
        }
        affected.push(cc.id);
      }
    }
    return affected;
  });
}

async function onPickupStatus(evt: CourierEvent): Promise<string[]> {
  const id = evt.pickup_id || "";
  const p = await getPickup(id);
  await upsertPickup({ pickupId: id, status: evt.status, awb: evt.awb, orderRef: evt.order_ref });
  const caseId = p?.caseId || (evt.order_ref ? (await listCases({ orderRef: evt.order_ref })).find(x => x.executed.some(e => e.result?.pickup_id === id))?.id : undefined);
  if (!caseId) return [];
  const c = await getCase(caseId);
  if (!c) return [];
  await orderLock(c.orderRef, () => updateCase(caseId, cc => {
    cc.timeline.push({ at: nowIso(), event: `Courier: reverse pickup ${evt.status}`, detail: id });
    if (evt.status === "returned_to_warehouse" && cc.status === "in_progress" && !cc.planned.some(x => x.type === "request_reattempt")) cc.status = "resolved";
  }));
  return [caseId];
}

/** Safety net for missed webhooks: re-check every case that is waiting on the courier. */
export async function resyncWaiting(): Promise<string[]> {
  const touched: string[] = [];
  for (const c of await listCases()) {
    if (c.status === "waiting" && (c.waitingOn === "rto_delivered" || c.waitingOn === "courier")) {
      await orderLock(c.orderRef, async () => {
        const fresh = await getCase(c.id);
        if (fresh?.status === "waiting") await evaluateAndApply(c.id, fresh.request, "re-checked by sync");
      });
      touched.push(c.id);
    }
  }
  return touched;
}

// ------------------------------------------------------------------ overview

export interface ActivityItem { caseId: string; orderRef: string; at: string; event: string; detail?: string }

/** What needs a person now, how decisions split, money moved, and recent activity. */
export async function overview() {
  const cases = await listCases();
  const count = (f: (c: CaseRecord) => boolean) => cases.filter(f).length;
  const pick = (c: CaseRecord) => ({ id: c.id, orderRef: c.orderRef, customerName: c.customerName, decision: c.decision, status: c.status,
    waitingOn: c.waitingOn, amount: c.amount, actionSummary: c.actionSummary, updatedAt: c.updatedAt, claimType: c.claimType });
  const claims = (await allClaims()).filter(c => c.source === "console");
  const refunded = claims.filter(c => c.status === "refunded").reduce((a, c) => a + c.amount, 0);
  const awaitingTransfer = claims.filter(c => c.status === "awaiting_transfer").reduce((a, c) => a + c.amount, 0);
  const activity: ActivityItem[] = cases
    .flatMap(c => c.timeline.map(t => ({ caseId: c.id, orderRef: c.orderRef, at: t.at, event: t.event, detail: t.detail })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 25);
  return {
    total: cases.length,
    decisions: {
      approve: count(c => c.decision === "approve"), reject: count(c => c.decision === "reject"),
      hold: count(c => c.decision === "hold"), escalate: count(c => c.decision === "escalate"),
    },
    autoResolved: count(c => !c.lead && (c.status === "resolved" || c.status === "rejected" || c.status === "in_progress")),
    money: { refunded, awaitingTransfer },
    attention: {
      lead: cases.filter(c => c.status === "escalated").map(pick),
      failed: cases.filter(c => c.status === "action_failed").map(pick),
      transfer: cases.filter(c => c.status === "awaiting_transfer").map(pick),
      customer: cases.filter(c => c.status === "waiting" && (c.waitingOn === "photo" || c.waitingOn === "identity")).map(pick),
      courier: cases.filter(c => c.status === "waiting" && (c.waitingOn === "rto_delivered" || c.waitingOn === "courier")).map(pick),
      inProgress: cases.filter(c => c.status === "in_progress").map(pick),
    },
    activity,
  };
}
