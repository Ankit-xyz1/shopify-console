import "./env";
import { registerWebhook } from "../src/lib/courier";

const url = `${(process.env.APP_BASE_URL || "http://localhost:3000").replace(/\/$/, "")}/api/webhooks/courier`;
registerWebhook(url, process.env.COURIER_WEBHOOK_SECRET || "")
  .then(r => console.log("Courier webhook registered:", r))
  .catch(e => { console.error("Failed:", e.message); process.exit(1); });
