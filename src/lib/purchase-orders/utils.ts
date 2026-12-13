import type { POStatus, PoPayment, PoPaymentMethod, PurchaseOrder } from "./types";

export const PO_STATUS_LABELS: Record<POStatus, string> = {
  draft: "Draft",
  approved: "Approved",
  sent: "Sent to Supplier",
  partially_received: "Partially Received",
  received: "Received",
  cancelled: "Cancelled",
};

export const PO_PAYMENT_METHOD_LABELS: Record<PoPaymentMethod, string> = {
  cash: "Cash in Hand",
  bank: "Bank Transfer",
  mobile_banking: "bKash / Nagad",
};

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export function poSubtotal(po: PurchaseOrder): number {
  return po.items.reduce((sum, i) => sum + i.qtyOrdered * i.unitCost, 0);
}

export function poGrandTotal(po: PurchaseOrder): number {
  return poSubtotal(po) + po.shippingCost - po.discount;
}

/** Payments recorded on a PO; old records have no `payments` field. */
export function poPayments(po: PurchaseOrder): PoPayment[] {
  return Array.isArray(po.payments) ? po.payments : [];
}

/** Total already paid to the supplier for this PO. */
export function poPaid(po: PurchaseOrder): number {
  return round2(poPayments(po).reduce((sum, payment) => sum + (Number(payment.amount) || 0), 0));
}

/** What is still owed on this PO (never negative — overpayments show as 0 due). */
export function poDue(po: PurchaseOrder): number {
  return Math.max(0, round2(poGrandTotal(po) - poPaid(po)));
}

/** True when at least one payment is recorded and money is still owed. */
export function isPoPartlyPaid(po: PurchaseOrder): boolean {
  return poPaid(po) > 0 && poDue(po) > 0.009;
}

/** True when the recorded payments cover the grand total (allowing a ৳0.01 rounding slack). */
export function isPoFullyPaid(po: PurchaseOrder): boolean {
  return poPaid(po) > 0 && poDue(po) <= 0.009;
}

export function totalOrderedQty(po: PurchaseOrder): number {
  return po.items.reduce((sum, i) => sum + i.qtyOrdered, 0);
}

export function totalReceivedQty(po: PurchaseOrder): number {
  return po.items.reduce((sum, i) => sum + i.qtyReceived, 0);
}

export function isFullyReceived(po: PurchaseOrder): boolean {
  return po.items.length > 0 && po.items.every((i) => i.qtyReceived >= i.qtyOrdered);
}

export function hasAnyReceiving(po: PurchaseOrder): boolean {
  return po.receivings.length > 0;
}

/** Delete rule: a PO with any receiving history can only be cancelled, never deleted. */
export function canDeletePo(po: PurchaseOrder): boolean {
  return !hasAnyReceiving(po);
}

export function canEditPo(po: PurchaseOrder): boolean {
  return po.status === "draft" || po.status === "approved" || po.status === "sent";
}

export function canReceivePo(po: PurchaseOrder): boolean {
  return (po.status === "approved" || po.status === "sent" || po.status === "partially_received") && !isFullyReceived(po);
}

export function canCancelPo(po: PurchaseOrder): boolean {
  return po.status !== "received" && po.status !== "cancelled";
}

/** Payments are recorded once a PO is approved and while money is still due. */
export function canRecordPayment(po: PurchaseOrder): boolean {
  return po.status !== "draft" && po.status !== "cancelled" && poDue(po) > 0.009;
}
