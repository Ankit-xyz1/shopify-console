import { CaseError } from "./cases";
import type { CaseRecord } from "./db";

export const authEnabled = () => !!(process.env.AGENT_PASSWORD || process.env.LEAD_PASSWORD);

/** Role is set by src/proxy.ts after Basic auth; any client-sent value is overwritten there. */
export function roleOf(req: Request): { role: "agent" | "lead"; user: string } {
  if (!authEnabled()) return { role: "lead", user: "local-dev" };
  const role = req.headers.get("x-console-role") === "lead" ? "lead" : "agent";
  return { role, user: role };
}

export function requireLead(req: Request) {
  const r = roleOf(req);
  if (r.role !== "lead") throw new CaseError("Team lead login required", 403);
  return r;
}

export async function handle(fn: () => Promise<unknown>): Promise<Response> {
  try {
    const out = await fn();
    return Response.json(out, { headers: { "Cache-Control": "no-store" } });
  } catch (e: any) {
    const status = e instanceof CaseError ? e.status : 500;
    if (status >= 500) console.error(e);
    return Response.json({ error: e?.message || "Internal error" }, { status });
  }
}

/** Never send full bank account numbers to the browser. */
export function publicCase(c: CaseRecord | null) {
  if (!c) return c;
  if (!c.cod?.bank) return c;
  return { ...c, cod: { ...c.cod, bank: { ...c.cod.bank, accountNumber: `XXXX${c.cod.bank.accountNumber.slice(-4)}` } } };
}

export async function readJson(req: Request): Promise<any> {
  try { return await req.json(); } catch { throw new CaseError("Body must be JSON"); }
}
