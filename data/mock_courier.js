#!/usr/bin/env node
/*
 Mock courier API for Project 04. No dependencies. Node 18+.

   node mock_courier.js            # listens on http://localhost:4010
   PORT=5000 node mock_courier.js

 Authentication: every request needs the header  X-Api-Key: test_courier_key_123

 Endpoints
   GET  /v1/shipments/:awb                 current status + full scan history
   POST /v1/reverse-pickups                body {awb, order_ref, items:[{sku, quantity}], reason}
                                           -> 201 {pickup_id, status:"scheduled", expected_pickup_date}
   GET  /v1/reverse-pickups/:pickup_id
   POST /v1/shipments/:awb/reattempt       request a re-delivery for a failed (ndr) shipment
   POST /v1/webhooks                       body {url, secret} - register ONE endpoint for status updates
   POST /v1/simulate/tick                  move every moving shipment and pickup one step forward
                                           (sends webhooks). Use this to test your webhook handling.

 Webhooks
   POST <your url>  JSON {event_id, type:"shipment.status_changed"|"pickup.status_changed", awb|pickup_id,
                          order_ref, status, at}
   Header X-Courier-Signature: hex HMAC-SHA256(secret, raw body)
   Non-2xx responses are retried up to 3 times (1s, 2s, 4s).

 Realism
   - Rate limit: 60 requests per minute per API key. Over the limit -> 429 with Retry-After.
   - About 5% of requests fail with 503. Retry them.
   - Unknown AWB -> 404. Bad input -> 400 with an error message.
*/
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const PORT = Number(process.env.PORT || 4010);
// Listens on this machine only. Set HOST=0.0.0.0 only if you understand it becomes reachable from your network.
const HOST = process.env.HOST || '127.0.0.1';
const API_KEY = "test_courier_key_123";
const ships = new Map(JSON.parse(fs.readFileSync(path.join(__dirname, "courier_shipments.json"), "utf8")).map(s => [s.awb, s]));
const pickups = new Map();
let webhook = null;
const hits = [];
let seq = 0;

const nowIso = () => new Date().toISOString();
function json(res, code, body, headers = {}) {
  res.writeHead(code, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}
function readBody(req) {
  return new Promise(resolve => {
    let d = "";
    req.on("data", c => (d += c));
    req.on("end", () => { try { resolve(d ? JSON.parse(d) : {}); } catch { resolve(null); } });
  });
}
async function deliver(evt, attempt = 0) {
  if (!webhook) return;
  const body = JSON.stringify(evt);
  const sig = crypto.createHmac("sha256", webhook.secret).update(body).digest("hex");
  try {
    const r = await fetch(webhook.url, { method: "POST", body, headers: { "Content-Type": "application/json", "X-Courier-Signature": sig } });
    if (r.ok) return;
    throw new Error(String(r.status));
  } catch (e) {
    if (attempt < 3) setTimeout(() => deliver(evt, attempt + 1), 1000 * 2 ** attempt);
  }
}
function emit(type, fields) {
  const evt = { event_id: `cevt_${Date.now()}_${++seq}`, type, ...fields, at: nowIso() };
  deliver(evt);
  if (Math.random() < 0.05) setTimeout(() => deliver(evt), 1500); // occasional duplicate delivery
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  if (req.headers["x-api-key"] !== API_KEY) return json(res, 401, { error: "missing or invalid X-Api-Key" });
  const t = Date.now();
  while (hits.length && t - hits[0] > 60000) hits.shift();
  if (hits.length >= 60) return json(res, 429, { error: "rate limit exceeded" }, { "Retry-After": "10" });
  hits.push(t);
  if (Math.random() < 0.05 && !url.pathname.startsWith("/v1/simulate")) return json(res, 503, { error: "temporarily unavailable, retry" });

  const parts = url.pathname.split("/").filter(Boolean);
  try {
    if (req.method === "GET" && parts[1] === "shipments" && parts.length === 3) {
      const s = ships.get(parts[2]);
      if (!s) return json(res, 404, { error: "shipment not found" });
      return json(res, 200, { awb: s.awb, order_ref: s.order_ref, courier: s.courier, status: s.current_status, history: s.history });
    }
    if (req.method === "POST" && parts[1] === "shipments" && parts[3] === "reattempt") {
      const s = ships.get(parts[2]);
      if (!s) return json(res, 404, { error: "shipment not found" });
      if (s.current_status !== "ndr") return json(res, 409, { error: `reattempt only allowed in ndr status, current: ${s.current_status}` });
      s.next_statuses = ["out_for_delivery", "delivered"];
      return json(res, 202, { awb: s.awb, status: "reattempt_requested" });
    }
    if (req.method === "POST" && url.pathname === "/v1/reverse-pickups") {
      const b = await readBody(req);
      if (!b || !b.awb || !Array.isArray(b.items) || !b.items.length) return json(res, 400, { error: "awb and non-empty items are required" });
      const s = ships.get(b.awb);
      if (!s) return json(res, 404, { error: "shipment not found" });
      if (s.current_status !== "delivered") return json(res, 409, { error: "reverse pickup needs a delivered shipment" });
      const dup = [...pickups.values()].find(p => p.awb === b.awb && p.status !== "cancelled");
      if (dup) return json(res, 409, { error: "a pickup already exists for this awb", pickup_id: dup.pickup_id });
      const id = "RP" + crypto.randomBytes(4).toString("hex").toUpperCase();
      const p = { pickup_id: id, awb: b.awb, order_ref: s.order_ref, items: b.items, reason: b.reason || "", status: "scheduled",
                  expected_pickup_date: new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), next: ["picked_up", "returned_to_warehouse"] };
      pickups.set(id, p);
      return json(res, 201, { pickup_id: id, status: p.status, expected_pickup_date: p.expected_pickup_date });
    }
    if (req.method === "GET" && parts[1] === "reverse-pickups" && parts[2]) {
      const p = pickups.get(parts[2]);
      return p ? json(res, 200, p) : json(res, 404, { error: "pickup not found" });
    }
    if (req.method === "POST" && url.pathname === "/v1/webhooks") {
      const b = await readBody(req);
      if (!b || !/^https?:\/\//.test(b.url || "") || !b.secret) return json(res, 400, { error: "url (http/https) and secret are required" });
      webhook = { url: b.url, secret: b.secret };
      return json(res, 200, { registered: b.url });
    }
    if (req.method === "POST" && url.pathname === "/v1/simulate/tick") {
      let moved = 0;
      for (const s of ships.values()) {
        if (!s.next_statuses || !s.next_statuses.length) continue;
        const st = s.next_statuses.shift();
        s.current_status = st;
        s.history.push({ status: st, at: nowIso() });
        emit("shipment.status_changed", { awb: s.awb, order_ref: s.order_ref, status: st });
        moved++;
      }
      for (const p of pickups.values()) {
        if (!p.next.length) continue;
        p.status = p.next.shift();
        emit("pickup.status_changed", { pickup_id: p.pickup_id, awb: p.awb, order_ref: p.order_ref, status: p.status });
        moved++;
      }
      return json(res, 200, { moved, webhook_registered: Boolean(webhook) });
    }
    return json(res, 404, { error: "no such endpoint" });
  } catch (e) {
    return json(res, 500, { error: "internal error" });
  }
});
server.listen(PORT, HOST, () => console.log(`Mock courier API on http://${HOST}:${PORT}  (X-Api-Key: ${API_KEY})`));
