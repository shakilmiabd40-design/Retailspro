import type { PoPayment, PoPaymentMethod, PurchaseOrder } from "./types";

/**
 * Where the money left from. The codes are the cash / bank / bKash accounts of the chart of accounts,
 * the same ones courier payouts use — a supplier payment is simply the outgoing mirror of a payout.
 */
export const PO_PAYMENT_METHOD_ACCOUNTS: Record<PoPaymentMethod, string> = {
  cash: "1010",
  bank: "1020",
  mobile_banking: "1030",
};

/** GRNI is the only supplier liability RetailsPro books when goods are received. */
export const SUPPLIER_LIABILITY_CODE = "2030";

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

export const paymentAccountCode = (method: PoPaymentMethod): string => PO_PAYMENT_METHOD_ACCOUNTS[method] ?? "1010";
export const paymentSourceId = (poId: string, paymentId: string) => `po-payment:${poId}:${paymentId}`;
export const paymentJournalId = (paymentId: string) => `AUTO-PO-PAY-${paymentId}`;
export const paymentNarration = (po: Pick<PurchaseOrder, "poNumber">, payment: Pick<PoPayment, "reference">) =>
  `Supplier payment · ${po.poNumber}${payment.reference ? ` · ${payment.reference}` : ""}`;

/**
 * What changed in a PO's payment list: payments that are new (to be booked) and payments that were
 * deleted (to be reversed). Comparing the saved list with the incoming one keeps older payments untouched.
 */
export function paymentsToPost(
  before: Pick<PurchaseOrder, "payments"> | undefined,
  after: Pick<PurchaseOrder, "payments"> | undefined,
): { post: PoPayment[]; reverse: PoPayment[] } {
  const prev = new Map((Array.isArray(before?.payments) ? before.payments : []).map((payment) => [payment.id, payment]));
  const next = new Map((Array.isArray(after?.payments) ? after.payments : []).map((payment) => [payment.id, payment]));
  return {
    post: [...next.values()].filter((payment) => !prev.has(payment.id) && payment.amount > 0),
    reverse: [...prev.values()].filter((payment) => !next.has(payment.id)),
  };
}

/**
 * Paying a supplier clears the liability the receipt created (GRNI) and takes money out of the chosen
 * account. An advance paid before any goods arrive leaves a debit balance in GRNI until the receipt posts.
 */
export function supplierPaymentLines(payment: Pick<PoPayment, "amount" | "method">): { code: string; debit: number; credit: number }[] {
  const amount = round2(payment.amount);
  return [
    { code: SUPPLIER_LIABILITY_CODE, debit: amount, credit: 0 },
    { code: paymentAccountCode(payment.method), debit: 0, credit: amount },
  ];
}
