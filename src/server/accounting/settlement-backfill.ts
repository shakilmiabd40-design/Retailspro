import "server-only";
import type { PoolClient } from "pg";
import type { SettlementData } from "@/lib/settlements/types";
import { payoutAccountCode, payoutSourceId } from "@/lib/settlements/accounting";
import { postAccountingChanges } from "./auto-post";

async function loadPayouts(client: PoolClient) {
  const { rows } = await client.query<{ data: SettlementData }>("select data from app_documents where key = 'settlements'");
  const payouts = Array.isArray(rows[0]?.data?.payouts) ? rows[0].data.payouts : [];
  const { rows: booked } = await client.query<{ sid: string }>("select data->>'sourceId' as sid from app_records where collection='journal_entries' and data->>'sourceId' like 'payout:%'");
  const bookedIds = new Set(booked.map((r) => r.sid));
  return payouts.filter((p) => p.amount > 0 && !bookedIds.has(payoutSourceId(p)));
}

/** How many saved courier payouts are not in the accounts yet. */
export async function settlementBackfillStatus(client: PoolClient): Promise<{ ready: boolean; pending: number; amount: number }> {
  const { rows: marker } = await client.query<{ data: { convertedAt?: string } }>("select data from app_documents where key = 'accounting_history_conversion'");
  if (!marker[0]?.data?.convertedAt) return { ready: false, pending: 0, amount: 0 };
  const pending = await loadPayouts(client);
  return { ready: true, pending: pending.length, amount: Math.round(pending.reduce((s, p) => s + p.amount, 0) * 100) / 100 };
}

/**
 * Books every payout that has no journal yet, dated on the day the courier paid. Safe to run again: a payout that
 * is already booked is skipped. A payout inside a locked accounting period is left out and reported.
 */
export async function backfillSettlements(client: PoolClient, actor: string, accountCode: string): Promise<{ posted: number; amount: number; skipped: { payoutNumber: string; reason: string }[] }> {
  const code = payoutAccountCode(accountCode);
  const pending = await loadPayouts(client);
  const skipped: { payoutNumber: string; reason: string }[] = [];
  let posted = 0;
  let amount = 0;
  // Oldest first, so the account's running balance reads naturally.
  for (const payout of [...pending].sort((a, b) => a.paidDate.localeCompare(b.paidDate))) {
    try {
      await postAccountingChanges(client, { settlements: { before: { counter: 0, overrides: {}, payouts: [] }, after: { counter: 0, overrides: {}, payouts: [{ ...payout, accountCode: payout.accountCode ?? code }] } } }, actor);
      posted++;
      amount += payout.amount;
    } catch (err) {
      skipped.push({ payoutNumber: payout.payoutNumber, reason: err instanceof Error ? err.message : "Could not be booked." });
    }
  }
  return { posted, amount: Math.round(amount * 100) / 100, skipped };
}
