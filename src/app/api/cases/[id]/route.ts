import { CaseError, getCase, leadDecision, markTransferred, retryActions, submitBankDetails, updateRequest } from "@/lib/cases";
import { handle, publicCase, readJson, requireLead, roleOf } from "@/lib/http";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  return handle(async () => {
    const c = await getCase((await params).id);
    if (!c) throw new CaseError("Case not found", 404);
    return { case: publicCase(c) };
  });
}

/** Follow-up actions on a case: { action: "photo" | "verify_identity" | "retry" | "lead_approve" | "lead_reject" | "bank_details" | "utr", ... } */
export async function POST(req: Request, { params }: Ctx) {
  return handle(async () => {
    const id = (await params).id;
    const b = await readJson(req);
    let c;
    switch (b.action) {
      case "photo": c = await updateRequest(id, { photoProvided: true }); break;
      case "verify_identity": c = await updateRequest(id, { identityVerified: true }); break;
      case "retry": c = await retryActions(id); break;
      case "lead_approve": c = await leadDecision(id, requireLead(req).user, "approved", b.note); break;
      case "lead_reject": c = await leadDecision(id, requireLead(req).user, "rejected", b.note); break;
      case "bank_details": c = await submitBankDetails(id, b.bank || {}); break;
      case "utr": c = await markTransferred(id, b.utr, requireLead(req).user); break;
      default: throw new CaseError(`Unknown action ${b.action}`);
    }
    return { case: publicCase(c), by: roleOf(req).user };
  });
}
