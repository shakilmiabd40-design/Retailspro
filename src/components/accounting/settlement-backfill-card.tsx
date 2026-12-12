"use client";

import { useCallback, useEffect, useState } from "react";
import { Landmark } from "lucide-react";
import { useAuth } from "@/lib/auth/context";
import { api } from "@/lib/persist/api";
import { useToast } from "@/components/toast";
import { taka } from "@/lib/reports/format";
import { DEFAULT_PAYOUT_ACCOUNT, PAYOUT_ACCOUNTS } from "@/lib/settlements/accounting";

interface Status {
  ready: boolean;
  pending: number;
  amount: number;
}
interface Result {
  posted: number;
  amount: number;
  skipped: { payoutNumber: string; reason: string }[];
}

/** One-time: add the courier settlements recorded before auto-booking existed to the accounts. Super Admin only. */
export function SettlementBackfillCard() {
  const { user } = useAuth();
  const toast = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [accountCode, setAccountCode] = useState<string>(DEFAULT_PAYOUT_ACCOUNT);
  const [busy, setBusy] = useState(false);
  const [skipped, setSkipped] = useState<Result["skipped"]>([]);

  const refresh = useCallback(async () => {
    try {
      setStatus(await api<Status>("GET", "/api/accounting/settlement-backfill"));
    } catch {
      setStatus(null);
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    const timer = setTimeout(() => void refresh(), 0);
    return () => clearTimeout(timer);
  }, [user, refresh]);

  async function run() {
    setBusy(true);
    try {
      const result = await api<Result>("POST", "/api/accounting/settlement-backfill", { accountCode });
      setSkipped(result.skipped);
      toast(`Added ${result.posted} settlement${result.posted === 1 ? "" : "s"} (${taka(result.amount)}) to your accounts`);
      await refresh();
    } catch (e) {
      toast(e instanceof Error ? e.message : "Could not add the past settlements.", "error");
    } finally {
      setBusy(false);
    }
  }

  if (!status?.ready || (status.pending === 0 && skipped.length === 0)) return null;
  return (
    <section className="card space-y-3 p-4">
      <div className="flex items-start gap-3">
        <Landmark size={17} className="mt-0.5 shrink-0" style={{ color: "var(--brand)" }} />
        <div className="min-w-0 flex-1">
          <h2 className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>Add past courier settlements to your accounts</h2>
          <p className="mt-1 text-[12px]" style={{ color: "var(--text-muted)" }}>
            New settlements are added automatically. {status.pending} earlier settlement{status.pending === 1 ? "" : "s"} ({taka(status.amount)}) are not in your accounts yet. Each one is dated the day the courier paid. Profit does not change.
          </p>
        </div>
      </div>
      {status.pending > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <label className="text-[12px]" style={{ color: "var(--text-muted)" }}>
            Money was received in{" "}
            <select value={accountCode} onChange={(e) => setAccountCode(e.target.value)} className="focus-ring ml-1 rounded-lg border px-2 py-1.5 text-[12.5px]" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}>
              {PAYOUT_ACCOUNTS.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.label}
                </option>
              ))}
            </select>
          </label>
          <button onClick={() => void run()} disabled={busy} className="focus-ring rounded-xl px-3.5 py-2 text-[12.5px] font-semibold text-white disabled:opacity-50" style={{ background: "var(--brand)" }}>
            {busy ? "Adding…" : "Add to accounts"}
          </button>
        </div>
      )}
      {skipped.length > 0 && (
        <p className="rounded-lg px-3 py-2 text-[12px]" style={{ background: "var(--surface-2)", color: "var(--text-muted)" }}>
          Not added ({skipped.length}): {skipped.map((s) => `${s.payoutNumber} (${s.reason})`).join("; ")}
        </p>
      )}
    </section>
  );
}
