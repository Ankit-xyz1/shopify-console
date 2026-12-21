import { recentCourierCalls } from "@/lib/courier";
import { countEvents } from "@/lib/db";
import { db } from "@/lib/sql";
import { authEnabled, handle, roleOf } from "@/lib/http";
import { policyToday } from "@/lib/seed";
import { shopifyAuthInfo, shopifyConfigured } from "@/lib/shopify";
import { getStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  return handle(async () => {
    let store = "not configured", storeKind: string | null = null, storeError: string | null = null;
    try { const s = getStore(); store = s.label; storeKind = s.kind; } catch (e: any) { storeError = e.message; }
    const domain = (process.env.SHOPIFY_STORE_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
    let database = { kind: "unknown", ok: false, error: null as string | null };
    let events = 0;
    try { const d = await db(); await d.query("select 1"); events = await countEvents(); database = { kind: d.kind, ok: true, error: null }; }
    catch (e: any) { database = { kind: process.env.DATABASE_URL ? "postgres" : "embedded", ok: false, error: e.message }; }
    return {
      store, storeKind, storeError,
      shopify: { configured: shopifyConfigured(), domain: domain || null, handle: domain.replace(/\.myshopify\.com$/, "") || null, auth: shopifyAuthInfo() },
      courier: { baseUrl: process.env.COURIER_BASE_URL || null, recentCalls: recentCourierCalls().slice(-12), webhookUrl: `${(process.env.APP_BASE_URL || "").replace(/\/$/, "")}/api/webhooks/courier` },
      webhookEventsProcessed: events,
      database,
      today: policyToday(),
      session: { ...roleOf(req), authEnabled: authEnabled() },
    };
  });
}
