/**
 * Runs once when the server starts (Node runtime only):
 *  - registers our webhook with the courier (the mock forgets it on restart, so it's re-registered every 5 min)
 *  - every 2 min, re-checks cases waiting on the courier, in case a webhook was missed
 * Disable with COURIER_AUTO_SYNC=0.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.COURIER_AUTO_SYNC === "0") return;
  const g = globalThis as unknown as { __syncStarted?: boolean };
  if (g.__syncStarted) return;
  g.__syncStarted = true;

  const { registerWebhook } = await import("./lib/courier");
  const { resyncWaiting } = await import("./lib/cases");
  const url = `${(process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/$/, "")}/api/webhooks/courier`;
  const reg = () => registerWebhook(url, process.env.COURIER_WEBHOOK_SECRET || "").catch(e => console.warn(`[courier] webhook registration failed: ${e.message}`));
  const sync = () => resyncWaiting().then(ids => ids.length && console.log(`[courier] re-checked ${ids.join(", ")}`)).catch(e => console.warn(`[courier] sync failed: ${e.message}`));

  setTimeout(reg, 2000);
  setInterval(reg, 5 * 60_000).unref?.();
  setInterval(sync, 2 * 60_000).unref?.();
}
