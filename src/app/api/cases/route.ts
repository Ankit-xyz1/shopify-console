import { listCases, submitCase } from "@/lib/cases";
import { handle, publicCase, readJson } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET() {
  return handle(async () => ({ cases: (await listCases()).map(publicCase) }));
}

export async function POST(req: Request) {
  return handle(async () => {
    const b = await readJson(req);
    const c = await submitCase({
      caseId: b.caseId || undefined,
      orderRef: String(b.orderRef || ""),
      requestType: b.requestType,
      items: Array.isArray(b.items) ? b.items : [],
      reason: String(b.reason || ""),
      customerPhone: String(b.customerPhone || ""),
      customerEmail: String(b.customerEmail || ""),
      claimDate: b.claimDate || undefined,
      photoProvided: !!b.photoProvided,
      notes: b.notes ? String(b.notes).slice(0, 1000) : undefined,
    } as any);
    return { case: publicCase(c) };
  });
}
