"use client";

import { useEffect, useState } from "react";
import { X, Truck, PackageCheck, PackageX, RotateCcw, RefreshCw } from "lucide-react";
import clsx from "clsx";
import { useOrders } from "@/lib/orders/store";
import { useToast } from "@/components/toast";
import { useSettings } from "@/lib/settings/store";
import { api } from "@/lib/persist/api";
import { actualCourierCost, expectedCod } from "@/lib/orders/utils";
import { formatTaka } from "@/lib/products/utils";
import type { Order, SettlementStatus } from "@/lib/orders/types";

type Outcome = "delivered" | "partial" | "refuse";

const inputStyle = { borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" };
const inputClass = "focus-ring w-full rounded-xl border px-3 py-2 text-[13px]";

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium" style={{ color: "var(--text-muted)" }}>
        {label}
      </span>
      {children}
      {hint && (
        <span className="mt-1 block text-[11px]" style={{ color: "var(--text-faint)" }}>
          {hint}
        </span>
      )}
    </label>
  );
}

export function UpdateStatusModal({
  order,
  open,
  onClose,
}: {
  order: Order | null;
  open: boolean;
  onClose: () => void;
}) {
  const { markConfirmed, markProcessing, dispatchOrder, recordSteadfastBooking, markDelivered, markPartialDelivered, markRefuseReturn } = useOrders();
  const showToast = useToast();

  const { settings } = useSettings();
  const couriers = settings.courier.couriers.filter((c) => c.status === "active");
  const [company, setCompany] = useState("");
  const [trackingId, setTrackingId] = useState("");
  const [dispatchDate, setDispatchDate] = useState("");
  const [forwardCost, setForwardCost] = useState(0);
  const [sending, setSending] = useState(false);
  const [checking, setChecking] = useState(false);
  const [syncing, setSyncing] = useState(false);

  // Steadfast integration: Settings → Courier & Settlement → Steadfast API.
  const steadfastEnabled = settings.courier.steadfast?.enabled ?? false;
  // Matches the built-in Steadfast courier even if its display name was edited.
  const isSteadfastCompany = (name: string) => {
    const n = name.trim().toLowerCase();
    return !!n && couriers.some((c) => (c.id === "cr-steadfast" || c.name.trim().toLowerCase() === "steadfast") && c.name.trim().toLowerCase() === n);
  };

  const [outcome, setOutcome] = useState<Outcome>("delivered");
  const [customerPaid, setCustomerPaid] = useState(0);
  // The delivery charge the courier actually fixes after it has the parcel — editable at every outcome.
  const [forwardCharge, setForwardCharge] = useState(0);
  const [deliveryDate, setDeliveryDate] = useState("");
  const [settlementStatus, setSettlementStatus] = useState<SettlementStatus>("pending");
  const [returnCost, setReturnCost] = useState(0);
  const [otherCost, setOtherCost] = useState(0);
  const [reason, setReason] = useState("");
  const [itemsKept, setItemsKept] = useState<Record<string, number>>({});

  useEffect(() => {
    if (!open || !order) return;
    const today = new Date().toISOString().slice(0, 10);
    setCompany(order.courier.company || "");
    setTrackingId(order.courier.trackingId || "");
    setDispatchDate(today);
    // The customer's delivery charge is counted as the courier charge by default —
    // staff can still edit it here if the courier actually billed a different amount.
    setForwardCost(order.courier.forwardCost || order.deliveryCharge || 0);
    setOutcome("delivered");
    // Keep an advance/partial payment already recorded on the order instead of overwriting it.
    const recordedPaid = order.delivery?.customerPaid ?? 0;
    setCustomerPaid(recordedPaid > 0 ? recordedPaid : expectedCod(order));
    setForwardCharge(order.courier.forwardCost || 0);
    setDeliveryDate(today);
    // New deliveries default to Pending: the courier pays out later, so the order is not settled
    // until a payout is recorded (or someone settles it on purpose).
    setSettlementStatus("pending");
    setReturnCost(0);
    setOtherCost(0);
    setReason("");
    setItemsKept(Object.fromEntries(order.items.map((item) => [item.id, 0])));
  }, [open, order]);

  if (!open || !order) return null;

  function selectOutcome(next: Outcome) {
    setOutcome(next);
    if (!order) return;
    if (next === "delivered") {
      const recordedPaid = order.delivery?.customerPaid ?? 0;
      setCustomerPaid(recordedPaid > 0 ? recordedPaid : expectedCod(order));
    } else if (next === "partial") {
      // For partial delivery, use the amount collected by courier if available
      const collected = (order as any).delivery?.customerPaid ?? (order as any).delivery?.collectedAmount ?? (order as any).collectedAmount;
      if (typeof collected === "number" && collected > 0) {
        setCustomerPaid(collected);
      } else if (typeof order.courier?.forwardCost === "number" && order.courier.forwardCost > 0) {
        setCustomerPaid(order.courier.forwardCost);
      } else {
        setCustomerPaid(0);
      }
      setItemsKept(Object.fromEntries(order.items.map((item) => [item.id, 0])));
    }
    // "refuse" doesn't use customerPaid — it's forced to 0 on confirm.
  }

  function handleMarkConfirmed() {
    if (!order || sending) return;
    markConfirmed(order.id);
    showToast(`Order #${order.orderNumber} confirmed`);
    onClose();
  }

  async function handleMarkProcessing() {
    if (!order || sending) return;

    let tracking = order.courier?.trackingId || "";
    let companyName = order.courier?.company || "Steadfast";

    markProcessing(order.id, undefined);
    showToast(`Order #${order.orderNumber} moved to Processing`);
    onClose();
  }

  async function handleDispatch() {
    if (!order || sending) return;
    const trimmedCompany = company.trim();
    let tracking = trackingId.trim();

    // No tracking ID typed yet + Steadfast is the chosen courier → place the parcel through the API
    // and use the returned consignment id as the tracking ID (that's what Steadfast's status calls need).
    if (steadfastEnabled && !tracking && isSteadfastCompany(trimmedCompany)) {
      setSending(true);
      try {
        const res = await api<{ consignmentId: number; trackingCode: string }>("POST", "/api/courier/steadfast", {
          invoice: order.orderNumber,
          recipientName: order.customerName,
          phone: order.phone,
          address: [order.address, order.area, order.district].filter(Boolean).join(", "),
          codAmount: expectedCod(order),
          description: order.items.map((i) => `${i.qty}x ${i.productName} (${[i.color, i.size].filter(Boolean).join("/")})`).join(", "),
        });
        tracking = String(res.consignmentId);
        showToast(`Steadfast consignment created — tracking ${res.trackingCode || res.consignmentId}`, "success");
      } catch (err) {
        showToast(`Steadfast: ${err instanceof Error ? err.message : "couldn't create the consignment"}`, "error");
        setSending(false);
        return; // don't mark the order In Transit without a real consignment
      }
      setSending(false);
    }

    if (steadfastEnabled && isSteadfastCompany(trimmedCompany) && tracking) {
      let charge = forwardCost;
      try {
        const res = await api<any>("GET", `/api/courier/steadfast?id=${encodeURIComponent(tracking)}`);
        const c = Number(res?.delivery_charge ?? res?.charge ?? res?.consignment?.delivery_charge ?? res?.consignment?.charge ?? NaN);
        if (Number.isFinite(c) && c > 0) charge = c;
      } catch {}
      recordSteadfastBooking(order.id, tracking, trimmedCompany);
      if (charge > 0) {
        dispatchOrder(order.id, { company: trimmedCompany, trackingId: tracking, dispatchDate, forwardCost: charge });
      }
      showToast(`Steadfast consignment linked to order #${order.orderNumber}; waiting for courier acceptance${charge > 0 ? ` (Delivery charge: ৳${charge})` : ""}`);
    } else {
      dispatchOrder(order.id, { company: trimmedCompany, trackingId: tracking, dispatchDate, forwardCost });
      showToast(`Order #${order.orderNumber} marked In Transit`);
    }
    onClose();
  }

  /** Asks Steadfast for the consignment's live status and pre-selects the matching outcome. */
  async function handleCheckSteadfast() {
    if (!order?.courier.trackingId || checking) return;
    setChecking(true);
    try {
      const res = await api<any>("GET", `/api/courier/steadfast?id=${encodeURIComponent(order.courier.trackingId)}`);
      console.log("Steadfast API Response:", res);
      if (!res?.status) {
        showToast("Steadfast didn't report a status for this consignment.", "error");
      } else {
        const s = String(res.status).toLowerCase();
        showToast(`Steadfast says: ${res.status}`);
        // Log all possible charge fields to find the right one
        const charge = Number(res.delivery_charge ?? res.charge ?? res.consignment?.delivery_charge ?? res.consignment?.charge ?? NaN);
        // A missing/zero charge means Steadfast hasn't fixed it yet — keep the recorded forward cost.
        if (Number.isFinite(charge) && charge > 0) setForwardCharge(charge);
        const collected = Number(
          res.cod_amount ??
            res.codAmount ??
            res.collected_amount ??
            res.collectedAmount ??
            res.paid_amount ??
            res.paidAmount ??
            res.customer_paid ??
            res.customerPaid ??
            res.consignment?.cod_amount ??
            res.consignment?.codAmount ??
            res.consignment?.collected_amount ??
            res.consignment?.collectedAmount ??
            res.consignment?.paid_amount ??
            res.consignment?.paidAmount ??
            NaN
        );
        if (s.includes("partial")) {
          // Reuse the Partial tab's defaults (recorded collection → forward cost → 0), then use the
          // amount Steadfast reported when it sent one. Unknown still leaves a safe starting value.
          selectOutcome("partial");
          if (Number.isFinite(collected) && collected >= 0) {
            setCustomerPaid(collected);
          }
        } else if (s.includes("deliver")) {
          setOutcome("delivered");
          if (Number.isFinite(collected) && collected >= 0) {
            setCustomerPaid(collected);
          } else {
            setCustomerPaid(expectedCod(order));
          }
        } else if (s.includes("cancel") || s.includes("return")) {
          setOutcome("refuse");
        }
      }
    } catch (err) {
      showToast(`Steadfast: ${err instanceof Error ? err.message : "status check failed"}`, "error");
    }
    setChecking(false);
  }

  /**
   * Pulls the live status from Steadfast and applies it on the server (status, courier charge,
   * COD). Used when the webhook never reached us — e.g. the Auth Token in the Steadfast panel
   * doesn't match STEADFAST_TOKEN.
   */
  async function handleSyncSteadfast() {
    if (!order || syncing) return;
    setSyncing(true);
    try {
      const res = await api<{ status: string; changed: boolean; orderStatus: string }>("POST", "/api/courier/steadfast/sync", {
        orderId: order.id,
      });
      const label = String(res.orderStatus ?? "").replace(/_/g, " ");
      showToast(
        res.changed ? `Steadfast: ${res.status} — order updated to ${label}` : `Steadfast: ${res.status} — order already up to date`,
        "success"
      );
      onClose();
    } catch (err) {
      showToast(`Steadfast: ${err instanceof Error ? err.message : "sync failed"}`, "error");
    }
    setSyncing(false);
  }

  function handleConfirmOutcome() {
    if (!order) return;
    if (outcome === "delivered") {
      markDelivered(order.id, { customerPaid, deliveryDate, settlementStatus, forwardCost: forwardCharge });
      showToast(`Order #${order.orderNumber} marked Delivered`);
    } else if (outcome === "partial") {
      const keptCount = order.items.reduce((sum, item) => sum + (itemsKept[item.id] ?? 0), 0);
      const totalCount = order.items.reduce((sum, item) => sum + item.qty, 0);
      if (keptCount <= 0 || keptCount >= totalCount) {
        showToast("Enter the quantity the customer kept. A partial delivery must also have items returning.", "error");
        return;
      }
      markPartialDelivered(order.id, { customerPaid, itemsKept: order.items.map((item) => ({ itemId: item.id, qty: itemsKept[item.id] ?? 0 })), forwardCost: forwardCharge, returnCost, otherCost, reason });
      showToast(`Order #${order.orderNumber} marked Partial Delivered`);
    } else {
      markRefuseReturn(order.id, { forwardCost: forwardCharge, returnCost, otherCost });
      showToast(`Order #${order.orderNumber} marked Refuse Return`);
    }
    onClose();
  }

  const previewCourierCost = actualCourierCost({ ...order, courier: { ...order.courier, forwardCost: forwardCharge, returnCost, otherCost } });
  const previewNet = customerPaid - previewCourierCost;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.5)" }}>
      <div className="card flex max-h-[85vh] w-full max-w-lg flex-col overflow-y-auto p-5">
        <div className="mb-4 flex items-start justify-between">
          <div>
            <p className="text-[15px] font-semibold" style={{ color: "var(--text)" }}>
              Update Status
            </p>
            <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Order #{order.orderNumber}
            </p>
          </div>
          <button onClick={onClose} className="focus-ring rounded-md p-1" style={{ color: "var(--text-faint)" }}>
            <X size={18} />
          </button>
        </div>

        {steadfastEnabled && !!order.courier.trackingId && !["delivered", "partial_delivered", "refuse_return", "cancelled"].includes(order.status) && (
          <div className="mb-4 space-y-2">
            <button
              onClick={handleSyncSteadfast}
              disabled={syncing}
              className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl border py-2 text-[12.5px] font-medium disabled:opacity-60"
              style={{ borderColor: "var(--border)", color: "var(--text-muted)", background: "var(--surface-2)" }}
            >
              <RefreshCw size={14} className={syncing ? "animate-spin" : ""} />
              {syncing ? "Syncing with Steadfast…" : "Sync status from Steadfast"}
            </button>
            {order.courier.status && (
              <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
                Steadfast last reported: <b>{order.courier.status.replace(/_/g, " ")}</b>
              </p>
            )}
          </div>
        )}

        {order.status === "pending" && (
          <div className="space-y-4">
            <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
              Confirm this order once you have checked it with the customer. It stays cancellable while Confirmed.
            </p>
            <button
              onClick={handleMarkConfirmed}
              disabled={sending}
              className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold text-white disabled:opacity-50"
              style={{ background: "var(--brand)" }}
            >
              Confirm Order
            </button>
          </div>
        )}

        {order.status === "confirmed" && (
          <div className="space-y-4">
            <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
              Move this order into preparation. It stays cancellable while Processing.
            </p>
            <button
              onClick={handleMarkProcessing}
              disabled={sending}
              className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold text-white disabled:opacity-50"
              style={{ background: "var(--brand)" }}
            >
              Mark as Processing
            </button>
          </div>
        )}

        {order.status === "processing" && (
          <div className="space-y-4">
            <p className="flex items-center gap-1.5 text-[13px] font-medium" style={{ color: "var(--text)" }}>
              <Truck size={15} style={{ color: "var(--brand)" }} />
              Hand off to courier
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label="Courier Company (optional)">
                <input
                  value={company}
                  list="courier-companies"
                  onChange={(e) => {
                    const v = e.target.value;
                    setCompany(v);
                    // Pre-fill the courier's default forward cost from Settings → Courier when nothing was typed yet.
                    const hit = couriers.find((c) => c.name.toLowerCase() === v.toLowerCase());
                    if (hit && forwardCost === 0) setForwardCost(hit.defaultForwardCost);
                  }}
                  placeholder="Choose or type a courier"
                  className={inputClass}
                  style={inputStyle}
                />
                <datalist id="courier-companies">
                  {couriers.map((c) => (
                    <option key={c.id} value={c.name} />
                  ))}
                </datalist>
              </Field>
              <Field label="Tracking ID (optional)">
                <input value={trackingId} onChange={(e) => setTrackingId(e.target.value)} placeholder="e.g. STF-88213" className={inputClass} style={inputStyle} />
              </Field>
              <Field label="Dispatch Date">
                <input type="date" value={dispatchDate} onChange={(e) => setDispatchDate(e.target.value)} className={inputClass} style={inputStyle} />
              </Field>
              <Field label="Forward Courier Cost (৳)" hint="Just an estimate — the courier fixes the real charge after it receives the parcel, and you can correct this when marking the delivery outcome (or later via Adjust Charges).">
                <input type="number" min={0} value={forwardCost} onChange={(e) => setForwardCost(Number(e.target.value))} className={inputClass} style={inputStyle} />
              </Field>
            </div>
            <button
              onClick={handleDispatch}
              disabled={sending}
              className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold text-white disabled:opacity-60"
              style={{ background: "var(--brand)" }}
            >
              {sending ? "Sending to Steadfast…" : "Mark as In Transit"}
            </button>
            {steadfastEnabled && !trackingId.trim() && isSteadfastCompany(company) && (
              <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
                This order will be placed with Steadfast through the API when you press the button (COD ৳{expectedCod(order)}).
              </p>
            )}
            <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
              Cancelling won&apos;t be possible once this order is In Transit.
            </p>
          </div>
        )}

        {order.status === "in_transit" && (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2">
              <OutcomeTab active={outcome === "delivered"} onClick={() => selectOutcome("delivered")} icon={PackageCheck} label="Delivered" color="var(--green)" />
              <OutcomeTab active={outcome === "partial"} onClick={() => selectOutcome("partial")} icon={RotateCcw} label="Partial" color="#b45309" />
              <OutcomeTab active={outcome === "refuse"} onClick={() => selectOutcome("refuse")} icon={PackageX} label="Refuse" color="var(--red)" />
            </div>

            {steadfastEnabled && order.courier.trackingId && isSteadfastCompany(order.courier.company) && (
              <button
                onClick={handleCheckSteadfast}
                disabled={checking}
                className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl border py-2 text-[12.5px] font-medium disabled:opacity-60"
                style={{ borderColor: "var(--border)", color: "var(--text-muted)", background: "var(--surface-2)" }}
              >
                <RefreshCw size={14} className={checking ? "animate-spin" : ""} />
                {checking ? "Checking Steadfast…" : "Check Steadfast status"}
              </button>
            )}

            {outcome === "delivered" && (
              <div className="space-y-3">
                <Field label="Courier Delivery Charge (৳)" hint="The fee the courier actually charges for the forward trip — fill it in once the courier confirms (it may differ from what was estimated at dispatch).">
                  <input type="number" min={0} value={forwardCharge} onChange={(e) => setForwardCharge(Number(e.target.value))} className={inputClass} style={inputStyle} />
                </Field>
                <Field label="Customer Paid / Collected Amount (৳)">
                  <input type="number" min={0} value={customerPaid} onChange={(e) => setCustomerPaid(Number(e.target.value))} className={inputClass} style={inputStyle} />
                </Field>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Delivery Date">
                    <input type="date" value={deliveryDate} onChange={(e) => setDeliveryDate(e.target.value)} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Settlement Status">
                    <select value={settlementStatus} onChange={(e) => setSettlementStatus(e.target.value as SettlementStatus)} className={inputClass} style={inputStyle}>
                      <option value="settled">Settled</option>
                      <option value="pending">Pending</option>
                    </select>
                  </Field>
                </div>
                <div className="rounded-xl border p-3 text-[12.5px]" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>
                  <div className="flex justify-between">
                    <span style={{ color: "var(--text-muted)" }}>Expected Settlement</span>
                    <span style={{ color: "var(--text)", fontWeight: 600 }}>
                      {formatTaka(
                        Math.max(
                          0,
                          customerPaid -
                            forwardCharge -
                            (customerPaid * ((settings.courier.codChargePct || 0) + (settings.courier.riskManagementPct || 0))) / 100
                        ),
                        2
                      )}
                    </span>
                  </div>
                  {((settings.courier.codChargePct || 0) + (settings.courier.riskManagementPct || 0)) > 0 && (
                    <p className="mt-1 text-[11px]" style={{ color: "var(--text-faint)" }}>
                      Includes {settings.courier.codChargePct || 0}% COD &amp; {settings.courier.riskManagementPct || 0}% Risk fee deductions.
                    </p>
                  )}
                </div>
              </div>
            )}

            {outcome === "partial" && (
              <div className="space-y-3">
                <div className="rounded-xl border p-3" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>
                  <p className="mb-2 text-[12px] font-semibold" style={{ color: "var(--text)" }}>Items customer kept</p>
                  <div className="space-y-2">{order.items.map((item) => <label key={item.id} className="flex items-center justify-between gap-3 text-[12px]" style={{ color: "var(--text-muted)" }}><span>{item.productName} · {item.color} / {item.size} <span style={{ color: "var(--text-faint)" }}>({item.qty} sent)</span></span><span className="flex items-center gap-2">Kept<input type="number" min={0} max={item.qty} step={1} value={itemsKept[item.id] ?? 0} onChange={(e) => setItemsKept((prev) => ({ ...prev, [item.id]: Math.min(item.qty, Math.max(0, Number(e.target.value))) }))} className="w-16 rounded-lg border px-2 py-1.5 text-center" style={inputStyle} /></span></label>)}</div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Courier Delivery Charge (৳)" hint="The fee the courier actually charges for the forward trip.">
                    <input type="number" min={0} value={forwardCharge} onChange={(e) => setForwardCharge(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Customer Paid Amount (৳)">
                    <input type="number" min={0} value={customerPaid} onChange={(e) => setCustomerPaid(Number(e.target.value))} className={inputClass} style={inputStyle} />
                    <span className="mt-1 block text-[11px]" style={{ color: "var(--text-faint)" }}>
                      Defaults to the forward courier cost (৳{order.courier.forwardCost}) — edit to what the customer actually paid.
                    </span>
                  </Field>
                  <Field label="Return Courier Cost (৳)">
                    <input type="number" min={0} value={returnCost} onChange={(e) => setReturnCost(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Other Courier Cost (৳)">
                    <input type="number" min={0} value={otherCost} onChange={(e) => setOtherCost(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Reason">
                    <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. one item damaged" className={inputClass} style={inputStyle} />
                  </Field>
                </div>
                <div className="rounded-xl border p-3 text-[12.5px]" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>
                  <div className="flex justify-between">
                    <span style={{ color: "var(--text-muted)" }}>Actual Courier Cost</span>
                    <span style={{ color: "var(--text)" }}>{formatTaka(previewCourierCost, 2)}</span>
                  </div>
                  <div className="mt-1 flex justify-between font-medium">
                    <span style={{ color: "var(--text-muted)" }}>Courier Net</span>
                    <span style={{ color: previewNet >= 0 ? "var(--green)" : "var(--red)" }}>
                      {previewNet >= 0 ? "Profit " : "Loss "}
                      {formatTaka(Math.abs(previewNet), 2)}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {outcome === "refuse" && (
              <div className="space-y-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <Field label="Courier Delivery Charge (৳)" hint="The fee the courier actually charges for the forward trip.">
                    <input type="number" min={0} value={forwardCharge} onChange={(e) => setForwardCharge(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Return Courier Cost (৳)">
                    <input type="number" min={0} value={returnCost} onChange={(e) => setReturnCost(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                  <Field label="Other Courier Cost (৳)">
                    <input type="number" min={0} value={otherCost} onChange={(e) => setOtherCost(Number(e.target.value))} className={inputClass} style={inputStyle} />
                  </Field>
                </div>
                <p className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                  Customer Paid is forced to ৳0 for Refuse Return.
                </p>
                <div className="rounded-xl border p-3 text-[12.5px]" style={{ borderColor: "var(--border)", background: "var(--surface-2)" }}>
                  <div className="flex justify-between font-medium">
                    <span style={{ color: "var(--text-muted)" }}>Courier Loss</span>
                    <span style={{ color: "var(--red)" }}>{formatTaka(forwardCharge + returnCost + otherCost, 2)}</span>
                  </div>
                </div>
              </div>
            )}

            <button
              onClick={handleConfirmOutcome}
              className="focus-ring flex w-full items-center justify-center gap-2 rounded-xl py-2.5 text-[13px] font-semibold text-white"
              style={{ background: "var(--brand)" }}
            >
              Confirm {outcome === "delivered" ? "Delivered" : outcome === "partial" ? "Partial Delivered" : "Refuse Return"}
            </button>
          </div>
        )}

        {(order.status === "delivered" || order.status === "partial_delivered" || order.status === "refuse_return" || order.status === "cancelled") && (
          <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
            This order has reached a final status ({order.status.replace("_", " ")}) and can&apos;t be moved further.
          </p>
        )}
      </div>
    </div>
  );
}

function OutcomeTab({
  active,
  onClick,
  icon: Icon,
  label,
  color,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ComponentType<{ size?: number }>;
  label: string;
  color: string;
}) {
  return (
    <button
      onClick={onClick}
      className={clsx("focus-ring flex flex-col items-center gap-1.5 rounded-xl border py-2.5 text-[12px] font-medium transition-colors")}
      style={{
        borderColor: active ? color : "var(--border)",
        background: active ? "var(--surface-2)" : "var(--surface)",
        color: active ? color : "var(--text-muted)",
      }}
    >
      <Icon size={16} />
      {label}
    </button>
  );
}
