/**
 * Client for the courier API (data/mock_courier.js). Server-side only: the API key never leaves the server.
 *
 * Resilience:
 *  - client-side rate limiter (stays under the courier's 60 req/min)
 *  - 429: waits for Retry-After, then retries
 *  - 5xx / network errors / timeouts: exponential backoff with jitter
 *  - POSTs are safe to retry: reverse pickups are de-duplicated per AWB by the courier (409 + pickup_id
 *    is treated as success), and a reattempt request is naturally idempotent.
 */
import type { Shipment } from "./types";

export class CourierError extends Error {
  constructor(message: string, public status: number, public retryable: boolean, public body?: unknown) {
    super(message);
  }
}

const cfg = () => ({
  base: (process.env.COURIER_BASE_URL || "http://localhost:4010").replace(/\/$/, ""),
  key: process.env.COURIER_API_KEY || "",
  maxAttempts: Number(process.env.COURIER_MAX_ATTEMPTS || 5),
  timeoutMs: Number(process.env.COURIER_TIMEOUT_MS || 8000),
  maxRetryAfterMs: Number(process.env.COURIER_MAX_RETRY_AFTER_MS || 15000),
  perMinute: Number(process.env.COURIER_RATE_PER_MIN || 55),
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// sliding-window limiter shared across the process
const g = globalThis as unknown as { __courierHits?: number[] };
const hits = (g.__courierHits ||= []);
async function throttle() {
  const { perMinute } = cfg();
  for (;;) {
    const now = Date.now();
    while (hits.length && now - hits[0] > 60_000) hits.shift();
    if (hits.length < perMinute) { hits.push(now); return; }
    await sleep(60_000 - (now - hits[0]) + 50);
  }
}

export interface CourierCallLog { method: string; path: string; attempts: number; status: number }
const log: CourierCallLog[] = [];
export const recentCourierCalls = () => log.slice(-50);

async function call<T = any>(method: "GET" | "POST", path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const c = cfg();
  if (!c.key) throw new CourierError("COURIER_API_KEY is not configured", 0, false);
  let lastErr: CourierError | null = null;
  for (let attempt = 1; attempt <= c.maxAttempts; attempt++) {
    await throttle();
    let res: Response;
    try {
      res = await fetch(c.base + path, {
        method,
        headers: { "X-Api-Key": c.key, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(c.timeoutMs),
        cache: "no-store",
      });
    } catch (e: any) {
      lastErr = new CourierError(`Courier unreachable: ${e?.name === "TimeoutError" ? "timeout" : e?.message || e}`, 0, true);
      await sleep(backoff(attempt));
      continue;
    }
    const data = await res.json().catch(() => ({}));
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after") || 1) * 1000;
      lastErr = new CourierError("Courier rate limit hit", 429, true, data);
      if (attempt < c.maxAttempts) await sleep(Math.min(ra, c.maxRetryAfterMs));
      continue;
    }
    if (res.status >= 500) {
      lastErr = new CourierError(`Courier error ${res.status}: ${(data as any)?.error || ""}`, res.status, true, data);
      await sleep(backoff(attempt));
      continue;
    }
    log.push({ method, path, attempts: attempt, status: res.status });
    if (log.length > 200) log.shift();
    return { status: res.status, data: data as T };
  }
  log.push({ method, path, attempts: c.maxAttempts, status: lastErr?.status ?? 0 });
  throw lastErr ?? new CourierError("Courier request failed", 0, true);
}

const backoff = (attempt: number) => Math.min(4000, 250 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 200);

function toShipment(d: any): Shipment {
  return { awb: d.awb, orderRef: d.order_ref, courier: d.courier, status: d.status, history: d.history || [] };
}

/** Live status + scan history. Returns null when the courier does not know the AWB (404). */
export async function getShipment(awb: string): Promise<Shipment | null> {
  const { status, data } = await call("GET", `/v1/shipments/${encodeURIComponent(awb)}`);
  if (status === 404) return null;
  if (status !== 200) throw new CourierError((data as any)?.error || `Unexpected ${status}`, status, false, data);
  return toShipment(data);
}

export interface PickupResult { pickup_id: string; status: string; expected_pickup_date?: string; existing?: boolean }

export async function createReversePickup(input: { awb: string; order_ref: string; items: { sku: string; quantity: number }[]; reason: string }): Promise<PickupResult> {
  const { status, data } = await call<any>("POST", "/v1/reverse-pickups", input);
  if (status === 201) return data;
  if (status === 409 && data?.pickup_id) return { pickup_id: data.pickup_id, status: "scheduled", existing: true };
  throw new CourierError(data?.error || `Reverse pickup failed (${status})`, status, false, data);
}

export async function getPickup(id: string) {
  const { status, data } = await call<any>("GET", `/v1/reverse-pickups/${encodeURIComponent(id)}`);
  return status === 200 ? data : null;
}

export async function requestReattempt(awb: string): Promise<{ status: string }> {
  const { status, data } = await call<any>("POST", `/v1/shipments/${encodeURIComponent(awb)}/reattempt`);
  if (status === 202) return data;
  throw new CourierError(data?.error || `Reattempt failed (${status})`, status, false, data);
}

export async function registerWebhook(url: string, secret: string) {
  const { status, data } = await call<any>("POST", "/v1/webhooks", { url, secret });
  if (status !== 200) throw new CourierError(data?.error || `Webhook registration failed (${status})`, status, false, data);
  return data;
}

export async function simulateTick() {
  const { data } = await call<any>("POST", "/v1/simulate/tick");
  return data;
}
