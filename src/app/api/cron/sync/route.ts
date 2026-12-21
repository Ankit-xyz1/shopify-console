import { resyncWaiting } from "@/lib/cases";

export const dynamic = "force-dynamic";

/**
 * Scheduled safety net (vercel.json cron): re-check cases waiting on the courier in case a webhook was missed.
 * Vercel sends `Authorization: Bearer $CRON_SECRET`; anything else is refused.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return Response.json({ error: "unauthorized" }, { status: 401 });
  try {
    return Response.json({ rechecked: await resyncWaiting() });
  } catch (e: any) {
    return Response.json({ error: e.message }, { status: 500 });
  }
}
