import { allClaims, listCases, loadLive } from "@/lib/cases";
import { handle, publicCase } from "@/lib/http";
import { normEmail, normPhone } from "@/lib/policy";

export const dynamic = "force-dynamic";

/** Order from the store + live courier tracking + this customer's claim history, for the agent screen. */
export async function GET(_req: Request, { params }: { params: Promise<{ ref: string }> }) {
  return handle(async () => {
    const ref = decodeURIComponent((await params).ref).trim();
    const live = await loadLive(ref);
    if (!live.order) return { found: false, ref };
    const o = live.order;
    const claims = (await allClaims()).filter(c => c.orderRef === ref || normPhone(c.phone) === normPhone(o.customer.phone) || normEmail(c.email) === normEmail(o.customer.email));
    return { found: true, order: o, shipment: live.shipment, shipmentError: live.shipmentError, shipmentNotFound: live.shipmentNotFound,
      claims, cases: (await listCases({ orderRef: ref })).map(publicCase) };
  });
}
