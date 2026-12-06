"use client";

import { useState } from "react";
import { X, Wallet } from "lucide-react";
import { useOrders } from "@/lib/orders/store";
import { useToast } from "@/components/toast";
import { customerPayment, expectedCod } from "@/lib/orders/utils";
import { formatTaka } from "@/lib/products/utils";
import type { Order } from "@/lib/orders/types";

/**
 * Quick, list-level payment entry. Writes the existing `delivery.customerPaid` field through the
 * normal store/sync path, so accounting, webhooks and reports behave exactly like the Order detail editor.
 */
export function RecordPaymentModal({
  order,
  open,
  onClose,
}: {
  order: Order | null;
  open: boolean;
  onClose: () => void;
}) {
  const { updateCustomerPaid } = useOrders();
  const showToast = useToast();
  // Initialised once per opened order; the parent remounts this modal via a key when the target changes.
  const [amount, setAmount] = useState<number>(() => (order ? customerPayment(order).paid : 0));

  if (!open || !order || order.status === "cancelled" || order.status === "refuse_return") return null;

  const payment = customerPayment(order);
  const due = Math.max(0, Math.round((payment.expected - amount) * 100) / 100);
  const label = amount <= 0 ? "Unpaid" : due <= 0 ? "Paid in full" : "Partially paid";

  function save() {
    if (!order) return;
    if (!Number.isFinite(amount) || amount < 0) {
      showToast("Enter a valid, non-negative amount.", "error");
      return;
    }
    const result = updateCustomerPaid(order.id, amount);
    if (!result.ok) {
      showToast(result.error, "error");
      return;
    }
    showToast(`Payment recorded for #${order.orderNumber}: ${formatTaka(amount, 2)}`);
    onClose();
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.5)" }}>
      <div className="card w-full max-w-md p-5">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <p className="flex items-center gap-2 text-[15px] font-semibold" style={{ color: "var(--text)" }}>
              <Wallet size={16} style={{ color: "var(--brand)" }} />
              Record Payment
            </p>
            <p className="mt-0.5 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Order #{order.orderNumber} · {order.customerName}
            </p>
          </div>
          <button onClick={onClose} className="focus-ring rounded-md p-1" style={{ color: "var(--text-faint)" }} aria-label="Close">
            <X size={18} />
          </button>
        </div>

        <div className="space-y-3">
          <label className="block">
            <span className="mb-1.5 block text-[12.5px] font-medium" style={{ color: "var(--text-muted)" }}>
              Amount received (৳)
            </span>
            <input
              autoFocus
              type="number"
              min={0}
              step="0.01"
              value={amount}
              onChange={(e) => setAmount(Number(e.target.value))}
              className="focus-ring w-full rounded-xl border px-3 py-2 text-[13px]"
              style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
            />
          </label>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => setAmount(expectedCod(order))}
              className="focus-ring rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              Full ({formatTaka(expectedCod(order), 2)})
            </button>
            <button
              onClick={() => setAmount(0)}
              className="focus-ring rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
              style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}
            >
              Clear
            </button>
          </div>

          <div className="grid grid-cols-3 gap-2 rounded-xl border p-3 text-[12px]" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>
            <div>
              <p style={{ color: "var(--text-faint)" }}>Expected COD</p>
              <p className="font-semibold" style={{ color: "var(--text)" }}>{formatTaka(payment.expected, 2)}</p>
            </div>
            <div>
              <p style={{ color: "var(--text-faint)" }}>Recording</p>
              <p className="font-semibold" style={{ color: "var(--green)" }}>{formatTaka(amount, 2)}</p>
            </div>
            <div>
              <p style={{ color: "var(--text-faint)" }}>Due after</p>
              <p className="font-semibold" style={{ color: due > 0 ? "var(--red)" : "var(--text)" }}>{formatTaka(due, 2)}</p>
            </div>
          </div>

          <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
            Status: <b style={{ color: amount <= 0 ? "var(--text-muted)" : due <= 0 ? "var(--green)" : "var(--brand-strong)" }}>{label}</b>.
            Reports and accounts keep their existing formulas.
          </p>
        </div>

        <div className="mt-5 flex justify-end gap-2">
          <button
            onClick={onClose}
            className="focus-ring rounded-xl border px-3.5 py-2 text-[13px] font-medium"
            style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}
          >
            Cancel
          </button>
          <button
            onClick={save}
            className="focus-ring rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white"
            style={{ background: "var(--brand)" }}
          >
            Save Payment
          </button>
        </div>
      </div>
    </div>
  );
}
