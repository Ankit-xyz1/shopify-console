import * as courier from "@/lib/courier";
import { CaseError, resyncWaiting } from "@/lib/cases";
import { handle, requireLead } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Team-lead operations: register-webhook | sync | tick (moves the mock courier one step, for testing). */
export async function POST(req: Request, { params }: { params: Promise<{ op: string }> }) {
  return handle(async () => {
    requireLead(req);
    const op = (await params).op;
    if (op === "register-webhook") {
      const url = `${(process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/$/, "")}/api/webhooks/courier`;
      return courier.registerWebhook(url, process.env.COURIER_WEBHOOK_SECRET || "");
    }
    if (op === "sync") return { rechecked: await resyncWaiting() };
    if (op === "tick") return courier.simulateTick();
    throw new CaseError("Unknown operation", 404);
  });
}
