/**
 * Runs every request in data/test_cases.csv through the console and writes output/case_results.csv.
 *
 *   npm run cases                 # resolve through the real systems (store + courier); actions are executed
 *   npm run cases -- --dry-run    # decide only, execute nothing
 *   npm run cases -- --api http://localhost:3000   # go through the running app's HTTP API instead
 *
 * Cases are keyed by case_id, so running again never repeats a refund or replacement: the stored
 * outcome is returned instead.
 */
import "./env";
import fs from "node:fs";
import path from "node:path";
import { getShipment } from "../src/lib/courier";
import { csvAmount } from "../src/lib/money";
import { csvCell, testCases } from "../src/lib/seed";
import type { CaseRecord } from "../src/lib/db";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const apiIdx = args.indexOf("--api");
const API = apiIdx >= 0 ? args[apiIdx + 1].replace(/\/$/, "") : "";
const outIdx = args.indexOf("--out");

async function viaApi(tc: ReturnType<typeof testCases>[number]): Promise<CaseRecord> {
  const r = await fetch(`${API}/api/cases`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(tc) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error);
  return j.case;
}

async function main() {
  // fail early with a clear message if the courier is down, instead of 28 "hold: courier unavailable"
  try { await getShipment("000000000000"); } catch (e: any) {
    console.error(`Courier API not reachable at ${process.env.COURIER_BASE_URL}: ${e.message}\nStart it with: npm run courier`);
    process.exit(1);
  }
  const { submitCase } = await import("../src/lib/cases");
  const rows = ["case_id,decision,action,amount,reason"];
  for (const tc of testCases()) {
    const c = API ? await viaApi(tc) : await submitCase(tc, { execute: !DRY });
    // Report the answer to the request as it was made; later events (photo, webhook, lead) are in the console.
    const first = c.initial || c;
    const failed = c.executed.filter(e => e.status === "failed");
    const action = failed.length ? `${first.actionSummary} (FAILED: ${failed.map(f => f.error).join("; ")})` : first.actionSummary;
    rows.push([tc.caseId!, first.decision, action, csvAmount(first.amount), first.reason].map(csvCell).join(","));
    const done = c.executed.filter(e => e.status === "done").map(e => `${e.type}${e.result?.name ? ` ${e.result.name}` : e.result?.pickup_id ? ` ${e.result.pickup_id}` : ""}`);
    console.log(`${tc.caseId} ${first.decision.padEnd(8)} ${csvAmount(first.amount).padStart(8)}  ${first.actionSummary}${done.length ? `  [${done.join(", ")}]` : ""}${failed.length ? "  FAILED" : ""}`);
  }
  const out = outIdx >= 0 ? path.resolve(args[outIdx + 1]) : path.join(process.cwd(), "output", "case_results.csv");
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, rows.join("\n") + "\n");
  console.log(`\nWrote ${out}`);
  process.exit(0); // the database pool would otherwise keep the process alive
}

main().catch(e => { console.error(e); process.exit(1); });
