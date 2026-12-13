"use client";

import { useState } from "react";
import { usePurchaseOrders } from "@/lib/purchase-orders/store";
import { PO_PAYMENT_METHOD_LABELS, poDue, poGrandTotal, poPaid } from "@/lib/purchase-orders/utils";
import { formatTaka } from "@/lib/products/utils";
import { useToast } from "@/components/toast";
import { GhostButton, PrimaryButton, TextInput } from "@/components/settings/ui";
import type { PoPaymentMethod, PurchaseOrder } from "@/lib/purchase-orders/types";

const inputStyle = { borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" };
const inputClass = "focus-ring w-full rounded-xl border px-3 py-2 text-[13px]";
const METHODS: PoPaymentMethod[] = ["cash", "bank", "mobile_banking"];

/** Records one (possibly partial) supplier payment against a purchase order. */
export function RecordPaymentModal({ po, onClose }: { po: PurchaseOrder; onClose: () => void }) {
  const { addPayment } = usePurchaseOrders();
  const toast = useToast();

  const total = poGrandTotal(po);
  const paid = poPaid(po);
  const due = poDue(po);

  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [amount, setAmount] = useState(() => (due > 0 ? due.toFixed(2) : ""));
  const [method, setMethod] = useState<PoPaymentMethod>("cash");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");

  function submit() {
    const value = Number(amount);
    if (!(value > 0)) return toast("Enter a payment amount.", "error");
    if (value > due + 0.01) return toast(`Payment is more than the remaining due (${formatTaka(due, 2)}).`, "error");
    if (!date) return toast("Choose the payment date.", "error");

    addPayment(po.id, { date, amount: value, method, reference, note });
    toast(`Payment of ${formatTaka(value, 2)} recorded`);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4" style={{ background: "rgba(15,23,42,0.45)" }}>
      <div
        className="card max-h-[calc(100dvh-1.5rem)] w-full max-w-md space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-5"
        role="dialog"
        aria-label="Record supplier payment"
      >
        <div>
          <h2 className="text-[15px] font-semibold" style={{ color: "var(--text)" }}>Record supplier payment</h2>
          <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>PO #{po.poNumber}</p>
        </div>

        <div className="grid grid-cols-3 gap-2 rounded-xl p-3 text-[11px] sm:text-[12px]" style={{ background: "var(--surface-2)" }}>
          <div>
            <p style={{ color: "var(--text-faint)" }}>Total</p>
            <p className="font-semibold tabular-nums" style={{ color: "var(--text)" }}>{formatTaka(total, 2)}</p>
          </div>
          <div>
            <p style={{ color: "var(--text-faint)" }}>Paid</p>
            <p className="font-semibold tabular-nums" style={{ color: "var(--green)" }}>{formatTaka(paid, 2)}</p>
          </div>
          <div>
            <p style={{ color: "var(--text-faint)" }}>Due</p>
            <p className="font-semibold tabular-nums" style={{ color: due > 0.009 ? "var(--red)" : "var(--green)" }}>{formatTaka(due, 2)}</p>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <label className="block">
            <span className="mb-1 block text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Date</span>
            <input type="date" value={date} onChange={(e) => setDate(e.target.value)} className={inputClass} style={inputStyle} />
          </label>
          <label className="block">
            <span className="mb-1 block text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Amount</span>
            <input type="number" min={0} step="0.01" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" className={inputClass} style={inputStyle} />
          </label>
        </div>

        <label className="block">
          <span className="mb-1 block text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Paid from</span>
          <select value={method} onChange={(e) => setMethod(e.target.value as PoPaymentMethod)} className={inputClass} style={inputStyle}>
            {METHODS.map((key) => (
              <option key={key} value={key}>{PO_PAYMENT_METHOD_LABELS[key]}</option>
            ))}
          </select>
        </label>

        <label className="block">
          <span className="mb-1 block text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Reference</span>
          <TextInput value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Cheque / transaction id (optional)" />
        </label>

        <label className="block">
          <span className="mb-1 block text-[11.5px] font-medium" style={{ color: "var(--text-muted)" }}>Note</span>
          <TextInput value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional" />
        </label>

        {due <= 0.009 && (
          <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>This PO is already fully paid.</p>
        )}

        <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
          <GhostButton onClick={onClose} className="justify-center">Cancel</GhostButton>
          <PrimaryButton onClick={submit} className="justify-center">Record payment</PrimaryButton>
        </div>
      </div>
    </div>
  );
}
