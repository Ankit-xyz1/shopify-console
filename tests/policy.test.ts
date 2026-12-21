import { test } from "node:test";
import assert from "node:assert/strict";
import { allocate, csvAmount, toPaisa } from "../src/lib/money";
import { computeItemRefund, evaluate } from "../src/lib/policy";
import { historyClaims, seedOrders, seedShipments, testCases } from "../src/lib/seed";
import type { CaseRequest, PastClaim } from "../src/lib/types";

const orders = seedOrders();
const ships = seedShipments();
const claims = historyClaims();
const run = (tc: CaseRequest, extraClaims: PastClaim[] = []) => {
  const order = orders.find(o => o.ref === tc.orderRef) || null;
  const shipment = order ? ships.find(s => s.awb === order.awb) || null : null;
  return evaluate(tc, { today: "2026-12-20", order, shipment, claims: [...claims, ...extraClaims] });
};

// [decision, amount] worked out by hand from policy.md
const EXPECTED: Record<string, [string, string]> = {
  TC01: ["approve", "0"], TC02: ["hold", "0"], TC03: ["reject", "0"], TC04: ["approve", "479.20"],
  TC05: ["approve", "317.21"], TC06: ["approve", "359.10"], TC07: ["approve", "299.00"], TC08: ["escalate", "2598.00"],
  TC09: ["reject", "0"], TC10: ["reject", "0"], TC11: ["approve", "0"], TC12: ["escalate", "0"],
  TC13: ["escalate", "0"], TC14: ["reject", "0"], TC15: ["approve", "549.00"], TC16: ["reject", "0"],
  TC17: ["approve", "0"], TC18: ["approve", "898.20"], TC19: ["reject", "0"], TC20: ["hold", "599.00"],
  TC21: ["reject", "0"], TC22: ["approve", "0"], TC23: ["reject", "0"], TC24: ["approve", "878.40"],
  TC25: ["reject", "0"], TC26: ["hold", "0"], TC27: ["approve", "0"], TC28: ["approve", "499.00"],
};

for (const tc of testCases()) {
  test(`${tc.caseId} ${tc.orderRef} ${tc.requestType}/${tc.reason}`, () => {
    const r = run(tc);
    assert.deepEqual([r.decision, csvAmount(r.amount)], EXPECTED[tc.caseId!], r.reason);
    assert.ok(r.reason.length > 10 && r.actionSummary.length > 3);
  });
}

test("planned actions match the outcome", () => {
  const byId: Record<string, ReturnType<typeof run>> = Object.fromEntries(testCases().map(tc => [tc.caseId!, run(tc)]));
  assert.deepEqual(byId.TC04.actions.map(a => a.type), ["refund_to_original_payment", "book_reverse_pickup"]);
  assert.deepEqual(byId.TC22.actions.map(a => a.type), ["create_replacement_order", "book_reverse_pickup"]);
  assert.deepEqual(byId.TC07.actions.map(a => a.type), ["record_cod_refund"]);
  assert.deepEqual(byId.TC15.actions.map(a => a.type), ["cancel_order"]);
  assert.deepEqual(byId.TC27.actions.map(a => a.type), ["request_reattempt"]);
  assert.equal(byId.TC18.actions[0].fullRefund, true);
  assert.equal(byId.TC20.waitingOn, "rto_delivered");
  assert.equal(byId.TC02.waitingOn, "photo");
  assert.equal(byId.TC26.waitingOn, "identity");
});

test("money: paisa parsing and allocation always add up", () => {
  assert.equal(toPaisa("1237.6"), 123760);
  assert.equal(toPaisa(898.2), 89820);
  assert.equal(toPaisa("0.005"), 1);
  for (const [total, w] of [[10000, [74900, 34900]], [1, [1, 1, 1]], [99999, [3, 7, 11, 13]], [12470, [79800, 44900]]] as [number, number[]][]) {
    assert.equal(allocate(total, w).reduce((a, b) => a + b, 0), total);
  }
  assert.deepEqual(allocate(10000, [74900, 34900]), [6821, 3179]);
});

test("refunding every unit of a line one by one never exceeds the line total", () => {
  const order = { ...orders.find(o => o.ref === "CX-1076")! }; // 2 x shampoo with WELCOME10
  const first = computeItemRefund(order, [{ sku: "PIL-RM-SHP-200", quantity: 1 }], claims);
  const prior: PastClaim = { orderRef: "CX-1076", phone: "", email: "", claimType: "refund", items: [{ sku: "PIL-RM-SHP-200", quantity: 1 }], amount: first.final, status: "refunded", date: "2026-12-19", source: "console", caseId: "X" };
  const second = computeItemRefund(order, [{ sku: "PIL-RM-SHP-200", quantity: 1 }], [...claims, prior]);
  assert.equal(first.final + second.final, 79800 - 7980);
});

test("full order refunded item by item includes shipping only at the end", () => {
  const order = orders.find(o => o.ref === "CX-1096")!; // 1 item + Rs 49 shipping
  const b = computeItemRefund(order, [{ sku: "PIL-RM-SHP-200", quantity: 1 }], []);
  assert.equal(b.shipping, 4900);
  assert.equal(b.final, order.total);
});

test("over-refund is capped at what is still refundable (4.4)", () => {
  const tc = testCases().find(t => t.caseId === "TC24")!;
  const prior: PastClaim = { orderRef: "CX-1098", phone: "", email: "", claimType: "refund", items: [], amount: 50000, status: "refunded", date: "2026-12-19", source: "console", caseId: "OTHER" };
  const r = run(tc, [prior]);
  assert.equal(r.amount, 87840 - 50000);
  assert.equal(r.breakdown?.capped, true);
});

test("courier unavailable -> hold, never a guess", () => {
  const tc = testCases().find(t => t.caseId === "TC01")!;
  const order = orders.find(o => o.ref === tc.orderRef)!;
  const r = evaluate(tc, { today: "2026-12-20", order, shipment: null, shipmentError: "503", claims });
  assert.equal(r.decision, "hold");
  assert.equal(r.waitingOn, "courier");
});

test("lost shipment later reported: full refund from rto_delivered as well", () => {
  const tc = testCases().find(t => t.caseId === "TC20")!;
  const order = orders.find(o => o.ref === tc.orderRef)!;
  const s = ships.find(x => x.awb === order.awb)!;
  const r = evaluate(tc, { today: "2026-12-20", order, shipment: { ...s, status: "rto_delivered" }, claims });
  assert.equal(r.decision, "approve");
  assert.equal(csvAmount(r.amount), "599.00");
});

test("units the store already refunded can't be refunded again, even if the ledger forgot them", () => {
  const tc = testCases().find(t => t.caseId === "TC05")!; // CX-1075 face wash
  const order = { ...orders.find(o => o.ref === "CX-1075")!, storeRefunded: 31721, storeRefundedUnits: { "PIL-KJ-FW-100": 1 } };
  const shipment = ships.find(s => s.awb === order.awb)!;
  const r = evaluate(tc, { today: "2026-12-20", order, shipment, claims: [] }); // empty ledger: fresh database
  assert.equal(r.decision, "reject");
  assert.equal(r.amount, 0);
});
