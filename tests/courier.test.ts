import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// A fake courier that misbehaves on purpose: 503s, 429 with Retry-After, 404s.
let server: http.Server;
const script: Record<string, number[]> = {};
const hits: Record<string, number> = {};

before(async () => {
  server = http.createServer((req, res) => {
    const key = `${req.method} ${req.url}`;
    hits[key] = (hits[key] || 0) + 1;
    if (req.headers["x-api-key"] !== "k") { res.writeHead(401); return res.end("{}"); }
    const code = (script[key] || [])[hits[key] - 1] ?? 200;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (code === 429) headers["Retry-After"] = "1";
    res.writeHead(code, headers);
    if (code === 200) return res.end(JSON.stringify({ awb: "A1", order_ref: "CX-1", courier: "X", status: "delivered", history: [{ status: "delivered", at: "2026-12-18" }] }));
    if (code === 409) return res.end(JSON.stringify({ error: "a pickup already exists for this awb", pickup_id: "RP1" }));
    res.end(JSON.stringify({ error: String(code) }));
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  process.env.COURIER_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.COURIER_API_KEY = "k";
  process.env.COURIER_MAX_ATTEMPTS = "5";
});
after(() => server.close());

test("retries 503s and succeeds", async () => {
  const { getShipment } = await import("../src/lib/courier");
  script["GET /v1/shipments/A1"] = [503, 503, 200];
  const s = await getShipment("A1");
  assert.equal(s?.status, "delivered");
  assert.equal(hits["GET /v1/shipments/A1"], 3);
});

test("waits for Retry-After on 429, then succeeds", async () => {
  const { getShipment } = await import("../src/lib/courier");
  script["GET /v1/shipments/A2"] = [429, 200];
  const t = Date.now();
  await getShipment("A2");
  assert.ok(Date.now() - t >= 900, "should wait about Retry-After seconds");
});

test("unknown AWB returns null (404 is not retried)", async () => {
  const { getShipment } = await import("../src/lib/courier");
  script["GET /v1/shipments/NOPE"] = [404];
  assert.equal(await getShipment("NOPE"), null);
  assert.equal(hits["GET /v1/shipments/NOPE"], 1);
});

test("gives up after max attempts with a retryable error", async () => {
  const { getShipment, CourierError } = await import("../src/lib/courier");
  script["GET /v1/shipments/DOWN"] = [503, 503, 503, 503, 503];
  await assert.rejects(getShipment("DOWN"), (e: unknown) => e instanceof CourierError && e.retryable);
});

test("duplicate reverse pickup (409 with pickup_id) is treated as already booked", async () => {
  const { createReversePickup } = await import("../src/lib/courier");
  script["POST /v1/reverse-pickups"] = [409];
  const r = await createReversePickup({ awb: "A1", order_ref: "CX-1", items: [{ sku: "S", quantity: 1 }], reason: "wrong" });
  assert.equal(r.pickup_id, "RP1");
  assert.equal(r.existing, true);
});
