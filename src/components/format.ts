import type { CaseRecord } from "@/lib/db";

const inrFmt = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });
const inrWhole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });

/** 259800 paisa -> "₹2,598.00" */
export const inr = (paisa: number) => inrFmt.format(paisa / 100);
/** whole rupees when there are no paise: "₹2,598" / "₹359.10" */
export const inrTight = (paisa: number) => (paisa % 100 === 0 ? inrWhole.format(paisa / 100) : inrFmt.format(paisa / 100));

export function when(iso: string) {
  const d = new Date(iso);
  return d.toLocaleString("en-IN", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false });
}
export function ago(iso: string) {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
}
export const day = (ymd: string) => new Date(`${ymd.slice(0, 10)}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" });

export const DECISION_WORD: Record<string, string> = { approve: "Approved", reject: "Rejected", hold: "On hold", escalate: "With team lead" };

export function statusLabel(c: Pick<CaseRecord, "status" | "waitingOn">): string {
  if (c.status === "waiting") {
    return ({ photo: "Waiting for photo", identity: "Identity check needed", rto_delivered: "Parcel returning", courier: "Courier unreachable" } as Record<string, string>)[c.waitingOn || ""] || "On hold";
  }
  return ({ resolved: "Resolved", rejected: "Closed", escalated: "Team lead review", action_failed: "Action failed", awaiting_transfer: "Bank transfer due", in_progress: "In progress" } as Record<string, string>)[c.status] || c.status;
}
export function statusDot(c: Pick<CaseRecord, "status">): string {
  return ({ resolved: "dot-ok", rejected: "", escalated: "dot-warn", action_failed: "dot-bad", awaiting_transfer: "dot-warn", in_progress: "dot-ok", waiting: "dot-warn" } as Record<string, string>)[c.status] || "";
}

export const REQUEST_LABEL: Record<string, string> = { refund: "Refund", replacement: "Replacement", missing: "Missing item", cancel: "Cancel order", reattempt: "Re-delivery" };
export const REASON_LABEL: Record<string, string> = {
  damaged: "Damaged", leaked: "Leaked", wrong_item: "Wrong item", not_received: "Never arrived", missing_item: "Item missing from parcel",
  changed_mind: "Changed mind", ordered_by_mistake: "Ordered by mistake", other: "Other", customer_available_now: "Customer is available now",
};
export const ACTION_LABEL: Record<string, string> = {
  create_replacement_order: "Free replacement order", refund_to_original_payment: "Refund to original payment", record_cod_refund: "COD refund by bank transfer",
  book_reverse_pickup: "Reverse pickup", cancel_order: "Order cancellation", request_reattempt: "Re-delivery request",
};
export const humanize = (s: string) => (s || "").replace(/_/g, " ").replace(/^./, c => c.toUpperCase());

/** Shopify admin URL for an order gid, when the store handle is known. */
export function adminOrderUrl(handle: string | null | undefined, gid: string | undefined) {
  const id = gid?.match(/Order\/(\d+)/)?.[1];
  return handle && id ? `https://admin.shopify.com/store/${handle}/orders/${id}` : null;
}
