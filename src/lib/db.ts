/**
 * Repository: every read and write of console state goes through here (tables in db/schema.sql).
 */
import type { Paisa } from "./money";
import { db } from "./sql";
import type { CaseRequest, Decision, ItemQty, PastClaim, PlannedAction, PolicyCheck, RefundBreakdown, WaitingOn } from "./types";

export type CaseStatus =
  | "resolved" // approved and every action done
  | "rejected"
  | "waiting" // hold: photo, identity, parcel returning, courier down
  | "escalated" // with a team lead
  | "action_failed" // approved but an action failed: retry
  | "awaiting_transfer" // COD refund: waiting for bank details / UTR
  | "in_progress"; // approved, waiting on the courier to finish (re-delivery, reverse pickup)

export interface ExecutedAction {
  key: string;
  type: PlannedAction["type"];
  status: "done" | "failed" | "pending";
  at: string;
  result?: Record<string, unknown>;
  error?: string;
}

export interface TimelineEntry { at: string; event: string; detail?: string }

export interface CodRefund {
  amount: Paisa;
  status: "awaiting_bank_details" | "awaiting_transfer" | "completed";
  bank?: { accountName: string; accountNumber: string; ifsc: string };
  utr?: string;
  completedAt?: string;
}

export interface CaseRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  request: CaseRequest;
  orderRef: string;
  claimType: string;
  decision: Decision;
  status: CaseStatus;
  waitingOn?: WaitingOn;
  amount: Paisa;
  actionSummary: string;
  reason: string;
  checks: PolicyCheck[];
  breakdown?: RefundBreakdown;
  planned: PlannedAction[];
  executed: ExecutedAction[];
  timeline: TimelineEntry[];
  cod?: CodRefund;
  lead?: { by: string; decision: "approved" | "rejected"; note?: string; at: string };
  shipmentStatus?: string;
  /** Store-side order id (Shopify gid), for admin links. */
  orderStoreId?: string;
  customerName?: string;
  /** The first decision on the request, kept even after later events (photo, webhook, lead) change it. */
  initial?: { decision: Decision; actionSummary: string; amount: Paisa; reason: string; at: string };
}

export const nowIso = () => new Date().toISOString();
const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : nowIso());
const json = (v: unknown) => (v === undefined ? null : JSON.stringify(v));
const opt = <T>(v: T | null): T | undefined => (v === null ? undefined : v);

// ---------------------------------------------------------------- cases

const CASE_COLS = `id, order_ref, claim_type, decision, status, waiting_on, amount_paise, action_summary, reason, customer_name,
  order_store_id, shipment_status, request, checks, breakdown, planned, executed, timeline, cod, lead, initial, created_at, updated_at`;

function toCase(r: any): CaseRecord {
  return {
    id: r.id, orderRef: r.order_ref, claimType: r.claim_type, decision: r.decision, status: r.status, waitingOn: opt(r.waiting_on),
    amount: Number(r.amount_paise), actionSummary: r.action_summary, reason: r.reason, customerName: opt(r.customer_name),
    orderStoreId: opt(r.order_store_id), shipmentStatus: opt(r.shipment_status), request: r.request, checks: r.checks || [],
    breakdown: opt(r.breakdown), planned: r.planned || [], executed: r.executed || [], timeline: r.timeline || [], cod: opt(r.cod),
    lead: opt(r.lead), initial: opt(r.initial), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at),
  };
}

export async function getCase(id: string): Promise<CaseRecord | null> {
  const [r] = await (await db()).query(`select ${CASE_COLS} from cases where id = $1`, [id]);
  return r ? toCase(r) : null;
}

export async function listCases(filter: { orderRef?: string } = {}): Promise<CaseRecord[]> {
  const d = await db();
  const rows = filter.orderRef
    ? await d.query(`select ${CASE_COLS} from cases where order_ref = $1 order by created_at desc`, [filter.orderRef])
    : await d.query(`select ${CASE_COLS} from cases order by created_at desc, id desc`);
  return rows.map(toCase);
}

export async function saveCase(c: CaseRecord): Promise<CaseRecord> {
  c.updatedAt = nowIso();
  await (await db()).query(
    `insert into cases (${CASE_COLS})
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15::jsonb,$16::jsonb,$17::jsonb,$18::jsonb,$19::jsonb,$20::jsonb,$21::jsonb,$22,$23)
     on conflict (id) do update set order_ref = excluded.order_ref, claim_type = excluded.claim_type, decision = excluded.decision,
       status = excluded.status, waiting_on = excluded.waiting_on, amount_paise = excluded.amount_paise, action_summary = excluded.action_summary,
       reason = excluded.reason, customer_name = excluded.customer_name, order_store_id = excluded.order_store_id,
       shipment_status = excluded.shipment_status, request = excluded.request, checks = excluded.checks, breakdown = excluded.breakdown,
       planned = excluded.planned, executed = excluded.executed, timeline = excluded.timeline, cod = excluded.cod, lead = excluded.lead,
       initial = excluded.initial, updated_at = excluded.updated_at`,
    [c.id, c.orderRef, c.claimType, c.decision, c.status, c.waitingOn ?? null, c.amount, c.actionSummary, c.reason, c.customerName ?? null,
      c.orderStoreId ?? null, c.shipmentStatus ?? null, json(c.request), json(c.checks), json(c.breakdown), json(c.planned), json(c.executed),
      json(c.timeline), json(c.cod), json(c.lead), json(c.initial), c.createdAt, c.updatedAt],
  );
  return c;
}

/** Read-modify-write one case. Callers hold the case's order lock. */
export async function updateCase(id: string, fn: (c: CaseRecord) => void): Promise<CaseRecord> {
  const c = await getCase(id);
  if (!c) throw new Error(`Case ${id} not found`);
  fn(c);
  return saveCase(c);
}

export async function nextCaseId(): Promise<string> {
  const [r] = await (await db()).query(`select nextval('case_number_seq') as n`);
  return `C-${String(Number(r.n)).padStart(4, "0")}`;
}

// ---------------------------------------------------------------- claims ledger

export async function listClaims(): Promise<PastClaim[]> {
  const rows = await (await db()).query(`select order_ref, phone, email, claim_type, items, amount_paise, status, claim_date::text as claim_date, source, case_id from claims order by claim_date, id`);
  return rows.map(r => ({
    orderRef: r.order_ref, phone: r.phone, email: r.email, claimType: r.claim_type, items: r.items as ItemQty[], amount: Number(r.amount_paise),
    status: r.status, date: String(r.claim_date).slice(0, 10), source: r.source, caseId: r.case_id ?? undefined,
  }));
}

/** Replace the ledger entry that belongs to a case (or remove it with null). */
export async function setCaseClaim(caseId: string, claim: PastClaim | null) {
  const d = await db();
  await d.query(`delete from claims where case_id = $1`, [caseId]);
  if (!claim) return;
  await d.query(
    `insert into claims (order_ref, phone, email, claim_type, items, amount_paise, status, claim_date, source, case_id)
     values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'console',$9)`,
    [claim.orderRef, claim.phone || "", claim.email || "", claim.claimType, json(claim.items), claim.amount, claim.status, claim.date, caseId],
  );
}

export async function updateCaseClaim(caseId: string, patch: { amount?: Paisa; status?: string }) {
  await (await db()).query(
    `update claims set amount_paise = coalesce($2, amount_paise), status = coalesce($3, status) where case_id = $1`,
    [caseId, patch.amount ?? null, patch.status ?? null],
  );
}

export async function insertHistoryClaims(claims: PastClaim[]) {
  const d = await db();
  for (const c of claims) {
    await d.query(
      `insert into claims (order_ref, phone, email, claim_type, items, amount_paise, status, claim_date, source)
       values ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,'history') on conflict do nothing`,
      [c.orderRef, c.phone, c.email, c.claimType, json(c.items), c.amount, c.status, c.date],
    );
  }
}

// ---------------------------------------------------------------- webhook events, shipments, pickups

/**
 * Claim a webhook event for processing. Atomic: of several concurrent deliveries of the same event_id,
 * exactly one gets true. Release it if processing fails, so the courier's retry is processed.
 */
export async function claimEvent(evt: { event_id: string; type: string }): Promise<boolean> {
  const rows = await (await db()).query(`insert into webhook_events (event_id, type, payload) values ($1,$2,$3::jsonb) on conflict do nothing returning event_id`, [evt.event_id, evt.type, json(evt)]);
  return rows.length > 0;
}
export async function releaseEvent(eventId: string) {
  await (await db()).query(`delete from webhook_events where event_id = $1`, [eventId]);
}
export async function recordEvent(evt: { event_id: string; type: string }) {
  await (await db()).query(`insert into webhook_events (event_id, type, payload) values ($1,$2,$3::jsonb) on conflict do nothing`, [evt.event_id, evt.type, json(evt)]);
}
export async function countEvents(): Promise<number> {
  const [r] = await (await db()).query(`select count(*)::int as n from webhook_events`);
  return Number(r.n);
}

export async function upsertShipment(awb: string, status: string, orderRef?: string) {
  await (await db()).query(
    `insert into shipments (awb, order_ref, status) values ($1,$2,$3)
     on conflict (awb) do update set status = excluded.status, order_ref = coalesce(excluded.order_ref, shipments.order_ref), updated_at = now()`,
    [awb, orderRef ?? null, status],
  );
}

export async function getPickup(id: string): Promise<{ pickupId: string; caseId?: string; status: string } | null> {
  const [r] = await (await db()).query(`select pickup_id, case_id, status from pickups where pickup_id = $1`, [id]);
  return r ? { pickupId: r.pickup_id, caseId: r.case_id ?? undefined, status: r.status } : null;
}
export async function upsertPickup(p: { pickupId: string; status: string; caseId?: string; awb?: string; orderRef?: string }) {
  await (await db()).query(
    `insert into pickups (pickup_id, case_id, awb, order_ref, status) values ($1,$2,$3,$4,$5)
     on conflict (pickup_id) do update set status = excluded.status, case_id = coalesce(excluded.case_id, pickups.case_id),
       awb = coalesce(excluded.awb, pickups.awb), order_ref = coalesce(excluded.order_ref, pickups.order_ref), updated_at = now()`,
    [p.pickupId, p.caseId ?? null, p.awb ?? null, p.orderRef ?? null, p.status],
  );
}

// ---------------------------------------------------------------- Shopify ids

export type RefKind = "order" | "variant" | "location";
export async function getRef(kind: RefKind, key: string): Promise<string | null> {
  const [r] = await (await db()).query(`select gid from shopify_refs where kind = $1 and key = $2`, [kind, key]);
  return r?.gid ?? null;
}
export async function setRef(kind: RefKind, key: string, gid: string) {
  await (await db()).query(
    `insert into shopify_refs (kind, key, gid) values ($1,$2,$3) on conflict (kind, key) do update set gid = excluded.gid, updated_at = now()`,
    [kind, key, gid],
  );
}
export async function countRefs(kind: RefKind): Promise<number> {
  const [r] = await (await db()).query(`select count(*)::int as n from shopify_refs where kind = $1`, [kind]);
  return Number(r.n);
}

// ---------------------------------------------------------------- locks

/** Exclusive lock on a key across all app instances (Postgres advisory lock in production). Not reentrant. */
export async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  return (await db()).lock(key, fn);
}

export async function listRefs(kind: RefKind): Promise<Record<string, string>> {
  const rows = await (await db()).query(`select key, gid from shopify_refs where kind = $1`, [kind]);
  return Object.fromEntries(rows.map(r => [r.key, r.gid]));
}
