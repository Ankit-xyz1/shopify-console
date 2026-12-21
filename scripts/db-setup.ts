/**
 * Prepares the database (Supabase when DATABASE_URL is set, otherwise the embedded local Postgres):
 *   1. applies db/schema.sql (safe to repeat)
 *   2. loads data/claims_history.csv into the claims table
 *   3. copies state from the old JSON store, if present: var/db.json (cases, claims, webhook events,
 *      pickups) and var/shopify_map.json (Shopify ids for orders and variants). Existing rows are kept.
 *
 *   npm run db:setup
 *   npm run db:setup -- --no-migrate     # skip step 3
 */
import "./env";
import fs from "node:fs";
import path from "node:path";
import {
  countRefs, getCase, insertHistoryClaims, listCases, recordEvent, saveCase, setCaseClaim, setRef, upsertPickup, upsertShipment, type CaseRecord,
} from "../src/lib/db";
import { historyClaims } from "../src/lib/seed";
import { db } from "../src/lib/sql";
import type { PastClaim } from "../src/lib/types";

async function main() {
  const d = await db();
  console.log(`Database: ${d.kind === "postgres" ? "Postgres (DATABASE_URL)" : `embedded local Postgres (${process.env.PGLITE_DIR || "var/pgdata"})`}`);

  if (d.kind === "postgres") {
    await d.query(fs.readFileSync(path.join(process.cwd(), "db", "schema.sql"), "utf8"));
    console.log("Schema applied.");
  }

  const history = historyClaims();
  await insertHistoryClaims(history);
  console.log(`Claims history: ${history.length} rows loaded (duplicates skipped).`);

  if (!process.argv.includes("--no-migrate")) await migrateJson();

  const cases = await listCases();
  console.log(`Done. ${cases.length} cases, ${await countRefs("order")} Shopify orders, ${await countRefs("variant")} variants known.`);
  process.exit(0);
}

async function migrateJson() {
  const dbFile = path.join(process.cwd(), "var", "db.json");
  const mapFile = path.join(process.cwd(), "var", "shopify_map.json");

  if (fs.existsSync(mapFile)) {
    const m = JSON.parse(fs.readFileSync(mapFile, "utf8"));
    for (const [k, v] of Object.entries<string>(m.orders || {})) await setRef("order", k, v);
    for (const [k, v] of Object.entries<string>(m.variants || {})) await setRef("variant", k, v);
    if (m.locationId) await setRef("location", "fulfillment", m.locationId);
    console.log(`Shopify ids copied: ${Object.keys(m.orders || {}).length} orders, ${Object.keys(m.variants || {}).length} variants.`);
  }

  if (!fs.existsSync(dbFile)) return;
  const old = JSON.parse(fs.readFileSync(dbFile, "utf8"));
  let copied = 0;
  for (const c of Object.values<CaseRecord>(old.cases || {})) {
    if (await getCase(c.id)) continue; // never overwrite a case that already lives in Postgres
    await saveCase({ ...c, executed: c.executed || [], timeline: c.timeline || [], checks: c.checks || [], planned: c.planned || [] });
    copied++;
  }
  for (const cl of (old.claims || []) as PastClaim[]) if (cl.caseId && (await getCase(cl.caseId))) await setCaseClaim(cl.caseId, cl);
  for (const [id] of Object.entries(old.webhookEvents || {})) await recordEvent({ event_id: id, type: "migrated" });
  for (const [awb, s] of Object.entries<any>(old.shipments || {})) await upsertShipment(awb, s.status, s.orderRef);
  for (const [id, p] of Object.entries<any>(old.pickups || {})) {
    await upsertPickup({ pickupId: id, status: p.status, caseId: p.caseId && (await getCase(p.caseId)) ? p.caseId : undefined, awb: p.awb, orderRef: p.orderRef });
  }
  console.log(`Copied from var/db.json: ${copied} cases, ${(old.claims || []).length} console claims, ${Object.keys(old.webhookEvents || {}).length} webhook events.`);
}

main().catch(e => { console.error(e); process.exit(1); });
