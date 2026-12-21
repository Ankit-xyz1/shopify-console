import crypto from "node:crypto";
import { handleCourierEvent } from "@/lib/cases";

export const dynamic = "force-dynamic";

/**
 * Courier status webhooks. Authenticated by HMAC-SHA256 of the raw body (X-Courier-Signature),
 * not by console login. Duplicate deliveries are ignored by event_id. A non-2xx response makes the
 * courier retry, so we only return 200 once the event is fully processed.
 */
export async function POST(req: Request) {
  const secret = process.env.COURIER_WEBHOOK_SECRET || "";
  if (!secret) return Response.json({ error: "webhook secret not configured" }, { status: 500 });
  const raw = await req.text();
  const sig = (req.headers.get("x-courier-signature") || "").trim().toLowerCase();
  const expected = crypto.createHmac("sha256", secret).update(raw).digest("hex");
  const ok = sig.length === expected.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) return Response.json({ error: "invalid signature" }, { status: 401 });
  let evt;
  try { evt = JSON.parse(raw); } catch { return Response.json({ error: "invalid JSON" }, { status: 400 }); }
  try {
    const r = await handleCourierEvent(evt);
    return Response.json({ ok: true, ...r });
  } catch (e: any) {
    console.error("courier webhook failed", evt?.event_id, e);
    return Response.json({ error: e.message }, { status: 500 });
  }
}
