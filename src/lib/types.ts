import type { Paisa } from "./money";

export type PaymentMethod = "prepaid" | "cod";
export type RequestType = "refund" | "replacement" | "missing" | "cancel" | "reattempt";
export type Decision = "approve" | "reject" | "hold" | "escalate";

export interface ItemQty {
  sku: string;
  quantity: number;
}

export interface OrderLine {
  sku: string;
  title: string;
  quantity: number;
  unitPrice: Paisa;
  /** Store-side line id (Shopify LineItem gid), when known. */
  storeLineId?: string;
  variantId?: string;
}

export interface Order {
  ref: string;
  createdAt: string;
  customer: { name: string; email: string; phone: string };
  lines: OrderLine[];
  discountCode: string;
  discount: Paisa;
  shipping: Paisa;
  total: Paisa;
  paymentMethod: PaymentMethod;
  awb: string;
  /** Store-side order id (Shopify gid) */
  storeId?: string;
  storeName?: string;
  cancelled?: boolean;
  /** Amount already refunded according to the store itself. */
  storeRefunded?: Paisa;
  /** Units of each SKU the store itself has already refunded (Shopify line item quantity - refundableQuantity). */
  storeRefundedUnits?: Record<string, number>;
  /** The sale transaction to refund against (prepaid / collected COD). */
  saleTransaction?: { id: string; gateway: string } | null;
  financialStatus?: string;
}

export interface ScanEvent {
  status: string;
  at: string;
}

export interface Shipment {
  awb: string;
  orderRef: string;
  courier: string;
  status: string;
  history: ScanEvent[];
}

/** A previous claim: from claims_history.csv or approved through this console. */
export interface PastClaim {
  orderRef: string;
  phone: string;
  email: string;
  claimType: string; // refund | replacement | missing | cancel | ...
  items: ItemQty[];
  amount: Paisa;
  status: string; // refunded | replaced | approved | awaiting_transfer ...
  date: string;
  source: "history" | "console";
  caseId?: string;
}

export interface CaseRequest {
  caseId?: string;
  orderRef: string;
  requestType: RequestType;
  items: ItemQty[];
  reason: string;
  customerPhone: string;
  customerEmail: string;
  claimDate: string;
  photoProvided: boolean;
  /** Set by an agent after verifying identity some other way (policy 1.1). */
  identityVerified?: boolean;
  notes?: string;
}

export type ActionType =
  | "create_replacement_order"
  | "refund_to_original_payment"
  | "record_cod_refund"
  | "book_reverse_pickup"
  | "cancel_order"
  | "request_reattempt";

export interface PlannedAction {
  type: ActionType;
  items?: ItemQty[];
  amount?: Paisa;
  /** part of `amount` that is shipping */
  shipping?: Paisa;
  /** refund every line and shipping in full (lost / RTO / cancel) */
  fullRefund?: boolean;
  restock?: boolean;
  note?: string;
}

export interface PolicyCheck {
  rule: string;
  label: string;
  ok: boolean | null; // null = not applicable / informational
  note?: string;
}

export interface RefundLineBreakdown {
  sku: string;
  title: string;
  orderedQty: number;
  unitPrice: Paisa;
  lineValue: Paisa;
  lineDiscount: Paisa;
  linePaid: Paisa;
  refundQty: number;
  refund: Paisa;
}

export interface RefundBreakdown {
  lines: RefundLineBreakdown[];
  shipping: Paisa;
  computed: Paisa;
  previouslyRefunded: Paisa;
  orderPaid: Paisa;
  remainingRefundable: Paisa;
  final: Paisa;
  capped: boolean;
}

export type WaitingOn = "photo" | "identity" | "rto_delivered" | "team_lead" | "courier" | "bank_details";

export interface PolicyResult {
  decision: Decision;
  claimType: string;
  waitingOn?: WaitingOn;
  actions: PlannedAction[];
  amount: Paisa;
  actionSummary: string;
  reason: string;
  checks: PolicyCheck[];
  breakdown?: RefundBreakdown;
  /** Items actually covered (may be fewer than requested, e.g. already-refunded units removed). */
  coveredItems?: ItemQty[];
}
