import type { CourierPayout, SettlementData } from "./types";

/** Where courier money can arrive. Codes are the cash / bank / bKash accounts of the chart of accounts. */
export const PAYOUT_ACCOUNTS = [
  { code: "1030", label: "Mobile Banking (bKash / Nagad)" },
  { code: "1020", label: "Bank Accounts" },
  { code: "1010", label: "Cash in Hand" },
] as const;
export const DEFAULT_PAYOUT_ACCOUNT = "1030";

export const payoutAccountCode = (code?: string): string => (PAYOUT_ACCOUNTS.some((a) => a.code === code) ? (code as string) : DEFAULT_PAYOUT_ACCOUNT);
export const payoutSourceId = (p: Pick<CourierPayout, "id">) => `payout:${p.id}`;
export const payoutJournalId = (p: Pick<CourierPayout, "payoutNumber">) => `AUTO-PAYOUT-${p.payoutNumber}`;
export const payoutNarration = (p: Pick<CourierPayout, "payoutNumber" | "courier" | "reference">) =>
  `Courier settlement ${p.payoutNumber} · ${p.courier}${p.reference ? ` · ${p.reference}` : ""}`;

/**
 * What changed in the payout list: payouts that are new (to be booked) and payouts that were deleted
 * (to be reversed). Comparing the saved list with the incoming one keeps old payouts untouched.
 */
export function payoutsToPost(before?: Pick<SettlementData, "payouts">, after?: Pick<SettlementData, "payouts">): { post: CourierPayout[]; reverse: CourierPayout[] } {
  const prev = new Map((Array.isArray(before?.payouts) ? before.payouts : []).map((p) => [p.id, p]));
  const next = new Map((Array.isArray(after?.payouts) ? after.payouts : []).map((p) => [p.id, p]));
  return {
    post: [...next.values()].filter((p) => !prev.has(p.id) && p.amount > 0),
    reverse: [...prev.values()].filter((p) => !next.has(p.id)),
  };
}

/**
 * Money the courier paid arrives in the chosen account and closes that much of what the courier owed
 * (Accounts Receivable). Profit is not touched: the sale was already counted when the order was delivered.
 */
export function payoutLines(p: Pick<CourierPayout, "amount" | "accountCode">): { code: string; debit: number; credit: number }[] {
  return [
    { code: payoutAccountCode(p.accountCode), debit: p.amount, credit: 0 },
    { code: "1100", debit: 0, credit: p.amount },
  ];
}
