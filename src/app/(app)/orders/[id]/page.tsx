"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { ArrowLeft, RefreshCcw, Ban, Printer, PackageCheck, Pencil, Trash2, Image as ImageIcon } from "lucide-react";
import { useOrders } from "@/lib/orders/store";
import { useProducts } from "@/lib/products/store";
import { useToast } from "@/components/toast";
import { api } from "@/lib/persist/api";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { OrderStatusBadge } from "@/components/orders/status-badge";
import { OrderTimeline } from "@/components/orders/order-timeline";
import { CopyOrderInfoButton } from "@/components/orders/copy-order-info-button";
import { CancelOrderModal } from "@/components/orders/cancel-order-modal";
import { UpdateStatusModal } from "@/components/orders/update-status-modal";
import { formatTaka, productImageFor } from "@/lib/products/utils";
import {
  actualCourierCost,
  canCancelOrder,
  cancelReasonLabel,
  collectedAmount,
  courierLoss,
  courierProfit,
  customerPayment,
  expectedCod,
  formatOrderDate,
  isFinalStatus,
  ORDER_STATUS_LABELS,
  productSubtotal,
  totalDiscount,
} from "@/lib/orders/utils";

export default function OrderDetailsPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { getOrder, hydrated, markReturnReceived, updateCourierCharges, updateCustomerPaid, exchangeDeliveredOrder, deleteOrder } = useOrders();
  const { getProduct, products } = useProducts();
  const showToast = useToast();
  const order = getOrder(params.id);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [statusOpen, setStatusOpen] = useState(false);
  const [confirmReturn, setConfirmReturn] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  // Adjust Charges editor — the courier fixes its real delivery fee only after it has the parcel.
  const [chargesOpen, setChargesOpen] = useState(false);
  const [chargeForward, setChargeForward] = useState(0);
  const [chargeReturn, setChargeReturn] = useState(0);
  const [chargeOther, setChargeOther] = useState(0);
  const [paidOpen, setPaidOpen] = useState(false);
  const [customerPaid, setCustomerPaid] = useState(0);
  const [syncingCourier, setSyncingCourier] = useState(false);
  const [exchangeOpen, setExchangeOpen] = useState(false);
  const [exchangeReturnItem, setExchangeReturnItem] = useState("");
  const [exchangeReturnQty, setExchangeReturnQty] = useState(1);
  const [exchangeVariantId, setExchangeVariantId] = useState("");
  const [exchangeQty, setExchangeQty] = useState(1);

  if (!hydrated) {
    return <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>Loading…</p>;
  }

  if (!order) {
    return (
      <div className="card flex flex-col items-center gap-3 p-10 text-center">
        <p className="text-[15px] font-semibold" style={{ color: "var(--text)" }}>
          Order not found
        </p>
        <Link href="/orders" className="focus-ring mt-1 flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-[13px] font-medium text-white" style={{ background: "var(--brand)" }}>
          <ArrowLeft size={14} />
          Back to Orders
        </Link>
      </div>
    );
  }

  const payment = customerPayment(order);

  function handlePrintInvoice() {
    if (!order) return;
    router.push(`/orders/${order.id}/invoice`);
  }

  async function syncCourierCod() {
    if (!order || syncingCourier) return;
    setSyncingCourier(true);
    try {
      const result = await api<{ changed: boolean; customerPaid?: number; reportedCodAmount: number | null; status?: string }>("POST", "/api/courier/steadfast/sync", { orderId: order.id });
      if (result.reportedCodAmount === null) {
        // Steadfast's status lookup has no COD field, so there is nothing to compare — the webhook (or a rider note) is
        // what updates Customer Paid. Say that, and show what's recorded, instead of reporting a failure.
        showToast(
          `Steadfast's status lookup doesn't include COD, so it can't be re-checked here. Customer Paid stays at ${formatTaka(order.delivery.customerPaid, 2)} and updates automatically when Steadfast sends a COD change.`,
          "success"
        );
      } else if (result.changed) {
        showToast(`Steadfast COD synced: ${formatTaka(result.customerPaid ?? result.reportedCodAmount, 2)}`, "success");
      } else {
        showToast(`RetailsPro matches Steadfast: ${formatTaka(result.reportedCodAmount, 2)}`, "success");
      }
    } catch (error) {
      showToast(`Steadfast sync failed: ${error instanceof Error ? error.message : "please try again"}`, "error");
    } finally {
      setSyncingCourier(false);
    }
  }

  const cost = actualCourierCost(order);
  const profit = courierProfit(order);
  const loss = courierLoss(order);
  const showReturnReceivedButton =
    (order.status === "partial_delivered" || order.status === "refuse_return") &&
    order.returnInfo.returnRequired &&
    !order.returnInfo.returnReceived;

  return (
    <>
      <button onClick={() => router.back()} className="focus-ring flex items-center gap-1.5 text-[12.5px] font-medium" style={{ color: "var(--text-muted)" }}>
        <ArrowLeft size={14} />
        Back
      </button>

      {/* Header */}
      <div className="card flex flex-wrap items-start justify-between gap-4 p-5">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[19px] font-semibold" style={{ color: "var(--text)" }}>
              #{order.orderNumber}
            </h1>
            <OrderStatusBadge status={order.status} />
            {order.posInvoiceId && (
              <Link href={`/pos/sales/${order.posInvoiceId}`} className="rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold" style={{ background: "var(--brand-soft)", color: "var(--brand-strong)" }}>
                POS · {order.posInvoiceNumber}
              </Link>
            )}
          </div>
          <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
            Created {formatOrderDate(order.createdAt)}
          </p>
          {order.exchange && (
            <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Exchange for delivered order{" "}
              <Link href={`/orders/${order.exchange.originalOrderId}`} className="font-semibold hover:underline" style={{ color: "var(--brand)" }}>#{order.exchange.originalOrderNumber}</Link>
              {" "}· credit {formatTaka(order.exchange.credit, 2)}
            </p>
          )}
          {!!order.exchangedTo?.length && (
            <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Exchanged with{" "}
              {order.exchangedTo.map((x, i) => (
                <span key={x.orderId}>
                  {i > 0 && ", "}
                  <Link href={`/orders/${x.orderId}`} className="font-semibold hover:underline" style={{ color: "var(--brand)" }}>#{x.orderNumber}</Link>
                </span>
              ))}
              {order.exchangeMoved ? ` · ${formatTaka(order.exchangeMoved, 2)} product value moved to the exchange order (this order keeps its delivery charge)` : ""}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {!isFinalStatus(order.status) && (
            <button
              onClick={() => setStatusOpen(true)}
              className="focus-ring flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white"
              style={{ background: "var(--brand)" }}
            >
              <RefreshCcw size={14} />
              Update Status
            </button>
          )}
          {canCancelOrder(order.status) && (
            <button
              onClick={() => setCancelOpen(true)}
              className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium"
              style={{ borderColor: "var(--border)", color: "var(--red)" }}
            >
              <Ban size={14} />
              Cancel Order
            </button>
          )}
          {order.status === "delivered" && (
            <button onClick={() => setExchangeOpen((open) => !open)} className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium" style={{ borderColor: "var(--border)", color: "var(--text)" }}>
              <RefreshCcw size={14} /> Exchange Items
            </button>
          )}
          {order.status === "delivered" && !order.exchange && (
            <Link
              href={`/orders/new?exchangeOf=${order.id}`}
              className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              <RefreshCcw size={14} />
              Create Exchange Order
            </Link>
          )}
          <Link
            href={`/orders/${order.id}/edit`}
            className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium"
            style={{ borderColor: "var(--border)", color: "var(--text)" }}
          >
            <Pencil size={14} />
            Edit Order
          </Link>
          <CopyOrderInfoButton order={order} />
          <button
            onClick={handlePrintInvoice}
            className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium"
            style={{ borderColor: "var(--border)", color: "var(--text)" }}
          >
            <Printer size={14} />
            Print Invoice
          </button>
          <button
            onClick={() => setConfirmDelete(true)}
            className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-medium"
            style={{ borderColor: "var(--border)", color: "var(--red)" }}
          >
            <Trash2 size={14} />
            Delete
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-[1fr_360px]">
        <div className="space-y-5">
          {exchangeOpen && order.status === "delivered" && <section className="card p-5">
            <p className="mb-1 text-[14px] font-semibold" style={{ color: "var(--text)" }}>Exchange delivered items</p>
            <p className="mb-4 text-[12px]" style={{ color: "var(--text-muted)" }}>Returned pairs go back into stock. Replacement pairs are deducted. Price difference is recorded as collected or refunded.</p>
            <div className="space-y-3">
              <label className="block text-[12px]" style={{ color: "var(--text-muted)" }}>Item returned
                <select value={exchangeReturnItem} onChange={(e) => { setExchangeReturnItem(e.target.value); setExchangeReturnQty(1); }} className="mt-1 w-full rounded-lg border px-3 py-2" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}>
                  <option value="">Choose delivered item</option>
                  {order.items.map((item) => { const already = (order.exchanges ?? []).flatMap((x) => x.returned).filter((x) => x.itemId === item.id).reduce((n, x) => n + x.qty, 0); const left = item.qty - already; return left > 0 ? <option key={item.id} value={item.id}>{item.productName} · {item.color}/{item.size} · {left} available to exchange</option> : null; })}
                </select>
              </label>
              <label className="block text-[12px]" style={{ color: "var(--text-muted)" }}>Quantity returned
                <input type="number" min={1} max={Math.max(1, (order.items.find((i) => i.id === exchangeReturnItem)?.qty ?? 1) - (order.exchanges ?? []).flatMap((x) => x.returned).filter((x) => x.itemId === exchangeReturnItem).reduce((n, x) => n + x.qty, 0))} value={exchangeReturnQty} onChange={(e) => setExchangeReturnQty(Number(e.target.value))} className="mt-1 w-full rounded-lg border px-3 py-2" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }} />
              </label>
              <label className="block text-[12px]" style={{ color: "var(--text-muted)" }}>Replacement product / variant
                <select value={exchangeVariantId} onChange={(e) => { setExchangeVariantId(e.target.value); setExchangeQty(1); }} className="mt-1 w-full rounded-lg border px-3 py-2" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}>
                  <option value="">Choose replacement</option>
                  {products.filter((p) => p.status === "active").flatMap((p) => p.variants.filter((v) => v.status === "active").map((v) => <option key={v.id} value={v.id}>{p.name} · {v.color}/{v.size} · stock {v.stock - (v.reserved ?? 0)} · ৳{p.discountPrice ?? v.price}</option>))}
                </select>
              </label>
              <label className="block text-[12px]" style={{ color: "var(--text-muted)" }}>Replacement quantity
                <input type="number" min={1} value={exchangeQty} onChange={(e) => setExchangeQty(Number(e.target.value))} className="mt-1 w-full rounded-lg border px-3 py-2" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }} />
              </label>
              {(() => { const original = order.items.find((i) => i.id === exchangeReturnItem); const variant = products.flatMap((p) => p.variants.map((v) => ({ p, v }))).find(({ v }) => v.id === exchangeVariantId); const returnedValue = original ? (original.price - original.discount / original.qty) * exchangeReturnQty : 0; const givenValue = variant ? (variant.p.discountPrice ?? variant.v.price) * exchangeQty : 0; const delta = givenValue - returnedValue; return <p className="rounded-lg p-3 text-[12px]" style={{ background: "var(--surface-2)", color: "var(--text)" }}>Difference: {delta >= 0 ? `Collect ৳${delta.toLocaleString()}` : `Refund ৳${Math.abs(delta).toLocaleString()}`}</p>; })()}
              <div className="flex gap-2">
                <button onClick={() => { const original = order.items.find((i) => i.id === exchangeReturnItem); const match = products.flatMap((p) => p.variants.map((v) => ({ p, v }))).find(({ v }) => v.id === exchangeVariantId); if (!original || !match) { showToast("Choose the returned item and replacement product.", "error"); return; } const result = exchangeDeliveredOrder(order.id, [{ itemId: original.id, qty: exchangeReturnQty }], [{ productId: match.p.id, productName: match.p.name, variantId: match.v.id, color: match.v.color, size: match.v.size, sku: match.v.sku, price: match.p.discountPrice ?? match.v.price, qty: exchangeQty, discount: 0 }]); if (!result.ok) showToast(result.error, "error"); else { showToast("Exchange recorded; stock updated."); setExchangeOpen(false); setExchangeReturnItem(""); setExchangeVariantId(""); } }} className="focus-ring rounded-lg px-3 py-2 text-[12px] font-semibold text-white" style={{ background: "var(--brand)" }}>Save Exchange</button>
                <button onClick={() => setExchangeOpen(false)} className="focus-ring rounded-lg border px-3 py-2 text-[12px]" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>Close</button>
              </div>
            </div>
          </section>}
          {!!order.exchanges?.length && <section className="card p-5"><p className="mb-3 text-[14px] font-semibold" style={{ color: "var(--text)" }}>Exchange History</p><div className="space-y-3">{order.exchanges.map((exchange) => <div key={exchange.id} className="border-b pb-3 last:border-0" style={{ borderColor: "var(--border)" }}><p className="text-[12px]" style={{ color: "var(--text-muted)" }}>{formatOrderDate(exchange.at)} · {exchange.by}</p><p className="mt-1 text-[12.5px]" style={{ color: "var(--text)" }}>Returned {exchange.returned.map((r) => { const i = order.items.find((x) => x.id === r.itemId); return `${r.qty} × ${i?.productName ?? "item"}`; }).join(", ")}</p><p className="text-[12.5px]" style={{ color: "var(--text)" }}>Given {exchange.given.map((i) => `${i.qty} × ${i.productName} (${i.color}/${i.size})`).join(", ")}</p><p className="mt-1 text-[12px] font-medium" style={{ color: "var(--brand)" }}>{exchange.cashDifference >= 0 ? `Collected ৳${exchange.cashDifference.toLocaleString()}` : `Refunded ৳${Math.abs(exchange.cashDifference).toLocaleString()}`}</p></div>)}</div></section>}
          {/* Customer Information */}
          <section className="card p-5">
            <p className="mb-3 text-[14px] font-semibold" style={{ color: "var(--text)" }}>
              Customer Information
            </p>
            <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
              <Info label="Name" value={order.customerName} />
              <Info label="Phone" value={order.phone} />
              {order.altPhone && <Info label="Alternative Phone" value={order.altPhone} />}
              {order.district && <Info label="District" value={order.district} />}
              {order.area && <Info label="Area" value={order.area} />}
              <Info label="Address" value={order.address} full />
              {order.notes && <Info label="Notes" value={order.notes} full />}
            </div>
          </section>

          {/* Order Items */}
          <section className="card p-5">
            <p className="mb-3 text-[14px] font-semibold" style={{ color: "var(--text)" }}>
              Order Items
            </p>
            <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "var(--border)" }}>
              <table className="w-full min-w-[520px] border-collapse text-left text-[12.5px]">
                <thead>
                  <tr style={{ background: "var(--surface-2)", color: "var(--text-faint)" }}>
                    <th className="px-3 py-2 font-medium">Product</th>
                    <th className="px-3 py-2 font-medium">Size / Color</th>
                    <th className="px-3 py-2 font-medium">Qty</th>
                    <th className="px-3 py-2 font-medium">Price</th>
                    <th className="px-3 py-2 font-medium">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {order.items.map((i) => {
                    const product = getProduct(i.productId);
                    const image = product ? productImageFor(product, i.color) : undefined;
                    return (
                      <tr key={i.id} className="border-t" style={{ borderColor: "var(--border-soft)" }}>
                        <td className="px-3 py-2">
                          <div className="flex items-center gap-2.5">
                            <span className="relative flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-lg" style={{ background: "var(--surface-2)" }}>
                              <ImageIcon size={14} style={{ color: "var(--text-faint)" }} />
                              {image && (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={image} alt="" className="absolute inset-0 h-full w-full object-cover" onError={(e) => ((e.currentTarget as HTMLImageElement).style.display = "none")} />
                              )}
                            </span>
                            <span className="font-medium" style={{ color: "var(--text)" }}>
                              {i.productName}
                            </span>
                          </div>
                        </td>
                        <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                          {i.color} / {i.size}
                        </td>
                        <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                          {i.qty}
                        </td>
                        <td className="px-3 py-2" style={{ color: "var(--text-muted)" }}>
                          {formatTaka(i.price, 2)}
                        </td>
                        <td className="px-3 py-2 font-medium" style={{ color: "var(--text)" }}>
                          {formatTaka(i.price * i.qty - i.discount, 2)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Courier Information */}
          <section className="card p-5">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>
                Courier Information
              </p>
              {order.courier.company && order.status !== "cancelled" && !chargesOpen && (
                <button
                  onClick={() => {
                    setChargeForward(order.courier.forwardCost);
                    setChargeReturn(order.courier.returnCost);
                    setChargeOther(order.courier.otherCost);
                    setChargesOpen(true);
                  }}
                  className="focus-ring flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
                  style={{ borderColor: "var(--border)", color: "var(--text)" }}
                >
                  Adjust Charges
                </button>
              )}
            </div>
            {chargesOpen ? (
              <div className="space-y-3">
                <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                  The courier usually confirms its real delivery charge only after receiving the parcel. Fix the amounts here — courier cost, profit / loss and every report update immediately.
                </p>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <ChargeField label="Courier Delivery Charge (৳)" value={chargeForward} onChange={setChargeForward} />
                  <ChargeField label="Return Cost (৳)" value={chargeReturn} onChange={setChargeReturn} />
                  <ChargeField label="Other Cost (৳)" value={chargeOther} onChange={setChargeOther} />
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      const r = updateCourierCharges(order.id, { forwardCost: chargeForward, returnCost: chargeReturn, otherCost: chargeOther });
                      if (!r.ok) showToast(r.error, "error");
                      else showToast("Courier charges updated");
                      setChargesOpen(false);
                    }}
                    className="focus-ring rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white"
                    style={{ background: "var(--brand)" }}
                  >
                    Save Charges
                  </button>
                  <button onClick={() => setChargesOpen(false)} className="focus-ring rounded-xl border px-3.5 py-2 text-[13px] font-medium" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
                    Cancel
                  </button>
                </div>
              </div>
            ) : order.courier.company ? (
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
                <Info label="Courier Company" value={order.courier.company} />
                <Info label="Tracking ID" value={order.courier.trackingId} />
                {order.courier.dispatchDate && <Info label="Dispatch Date" value={new Date(order.courier.dispatchDate).toLocaleDateString()} />}
                <Info label="Forward Cost" value={formatTaka(order.courier.forwardCost, 2)} />
                <Info label="Return Cost" value={formatTaka(order.courier.returnCost, 2)} />
                <Info label="Other Cost" value={formatTaka(order.courier.otherCost, 2)} />
                <Info label="Total Courier Cost" value={formatTaka(cost, 2)} />
              </div>
            ) : (
              <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                Not dispatched yet.
              </p>
            )}
          </section>

          {/* Customer Payment */}
          {order.status !== "cancelled" && order.status !== "refuse_return" && (
            <section className="card p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>Customer Payment</p>
                  <span
                    className="rounded-full px-2 py-0.5 text-[11px] font-semibold"
                    style={{
                      background: payment.state === "paid" ? "var(--green-soft)" : payment.state === "partial" ? "var(--brand-soft)" : "var(--surface-2)",
                      color: payment.state === "paid" ? "var(--green)" : payment.state === "partial" ? "var(--brand-strong)" : "var(--text-muted)",
                    }}
                  >
                    {payment.state === "paid" ? "Paid in full" : payment.state === "partial" ? "Partially paid" : "Unpaid"}
                  </span>
                </div>
                {!paidOpen && (
                  <button
                    onClick={() => { setCustomerPaid(payment.paid); setPaidOpen(true); }}
                    className="focus-ring rounded-lg border px-3 py-1.5 text-[12.5px] font-medium"
                    style={{ borderColor: "var(--border)", color: "var(--text)" }}
                  >
                    Record payment
                  </button>
                )}
              </div>
              {paidOpen && (
                <div className="mb-4 flex flex-wrap items-end gap-2">
                  <label className="flex flex-col gap-1 text-[12px]" style={{ color: "var(--text-muted)" }}>
                    Amount received (৳)
                    <input type="number" min={0} step="0.01" value={customerPaid} onChange={(e) => setCustomerPaid(Number(e.target.value))} className="w-48 rounded-lg border px-3 py-2 text-[13px]" style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }} />
                  </label>
                  <button
                    onClick={() => setCustomerPaid(expectedCod(order))}
                    className="focus-ring rounded-xl border px-3 py-2 text-[12.5px] font-medium"
                    style={{ borderColor: "var(--border)", color: "var(--text)" }}
                  >
                    Full ({formatTaka(expectedCod(order), 2)})
                  </button>
                  <button
                    onClick={() => {
                      const result = updateCustomerPaid(order.id, customerPaid);
                      if (!result.ok) showToast(result.error, "error");
                      else { showToast("Customer payment updated"); setPaidOpen(false); }
                    }}
                    className="focus-ring rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white"
                    style={{ background: "var(--brand)" }}
                  >
                    Save Payment
                  </button>
                  <button onClick={() => setPaidOpen(false)} className="focus-ring rounded-xl border px-3.5 py-2 text-[13px] font-medium" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>Cancel</button>
                </div>
              )}
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-3">
                <Info label="Expected COD" value={formatTaka(payment.expected, 2)} />
                <Info label="Paid / collected" value={formatTaka(payment.paid, 2)} accent={payment.paid > 0 ? "var(--green)" : undefined} />
                <Info label="Due" value={formatTaka(payment.due, 2)} accent={payment.due > 0 ? "var(--red)" : undefined} />
              </div>
              <p className="mt-2 text-[12px]" style={{ color: "var(--text-faint)" }}>
                Record the amount the customer has actually paid. Due = Expected COD − recorded payment. Reports and accounts keep their existing formulas.
              </p>
            </section>
          )}

          {/* Delivery Result */}
          {(order.status === "delivered" || order.status === "partial_delivered" || order.status === "refuse_return") && (
            <section className="card p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>Delivery Result</p>
                {order.courier.company.toLowerCase().includes("steadfast") && !!order.courier.trackingId && (
                  <button onClick={syncCourierCod} disabled={syncingCourier} className="focus-ring rounded-lg border px-3 py-1.5 text-[12.5px] font-medium disabled:opacity-50" style={{ borderColor: "var(--border)", color: "var(--text)" }}>
                    {syncingCourier ? "Syncing COD…" : "Sync COD from Steadfast"}
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
                <Info label="Delivery Status" value={ORDER_STATUS_LABELS[order.status]} />
                <Info label="Customer Paid" value={formatTaka(order.exchange ? collectedAmount(order) : order.delivery.customerPaid, 2)} />
                <Info label="Courier Cost" value={formatTaka(cost, 2)} />
                <Info label="Courier Recovery" value={formatTaka(order.exchange ? collectedAmount(order) : order.delivery.customerPaid, 2)} />
                {profit > 0 && <Info label="Courier Profit" value={formatTaka(profit, 2)} accent="var(--green)" />}
                {loss > 0 && <Info label="Courier Loss" value={formatTaka(loss, 2)} accent="var(--red)" />}
                {order.delivery.settlementStatus && <Info label="Settlement Status" value={order.delivery.settlementStatus === "settled" ? "Settled" : "Pending"} />}
              </div>
            </section>
          )}

          {/* Return Information */}
          {order.returnInfo.returnRequired && (
            <section className="card p-5">
              <div className="mb-3 flex items-center justify-between">
                <p className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>
                  Return Information
                </p>
                {showReturnReceivedButton && (
                  <button
                    onClick={() => setConfirmReturn(true)}
                    className="focus-ring flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[12.5px] font-semibold text-white"
                    style={{ background: "var(--brand)" }}
                  >
                    <PackageCheck size={13} />
                    Mark Return Received
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
                <Info label="Return Required" value="Yes" />
                <Info label="Return Received" value={order.returnInfo.returnReceived ? "Yes" : "No — still with courier"} accent={order.returnInfo.returnReceived ? "var(--green)" : "var(--brand)"} />
                {order.returnInfo.returnDate && <Info label="Return Date" value={new Date(order.returnInfo.returnDate).toLocaleDateString()} />}
              </div>
            </section>
          )}

          {/* Cancellation Information */}
          {order.status === "cancelled" && (
            <section className="card p-5">
              <p className="mb-3 text-[14px] font-semibold" style={{ color: "var(--text)" }}>
                Cancellation Information
              </p>
              <div className="grid grid-cols-1 gap-3 text-[13px] sm:grid-cols-2">
                {order.cancellation.cancelledAt && <Info label="Cancelled Date" value={formatOrderDate(order.cancellation.cancelledAt)} />}
                {order.cancellation.cancelledBy && <Info label="Cancelled By" value={order.cancellation.cancelledBy} />}
                {order.cancellation.reason && <Info label="Cancel Reason" value={cancelReasonLabel(order.cancellation.reason)} />}
                {order.cancellation.notes && <Info label="Notes" value={order.cancellation.notes} full />}
              </div>
            </section>
          )}

          {/* Activity */}
          <section className="card p-5">
            <p className="mb-4 text-[14px] font-semibold" style={{ color: "var(--text)" }}>
              Activity
            </p>
            <OrderTimeline activity={order.activity} />
          </section>
        </div>

        {/* Order Summary sidebar */}
        <div className="space-y-5">
          <section className="card p-5">
            <p className="mb-3 text-[14px] font-semibold" style={{ color: "var(--text)" }}>
              Order Summary
            </p>
            <div className="space-y-2 text-[13px]">
              <div className="flex justify-between">
                <span style={{ color: "var(--text-muted)" }}>Subtotal</span>
                <span style={{ color: "var(--text)" }}>{formatTaka(productSubtotal(order), 2)}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "var(--text-muted)" }}>Discount</span>
                <span style={{ color: "var(--text)" }}>- {formatTaka(totalDiscount(order), 2)}</span>
              </div>
              <div className="flex justify-between">
                <span style={{ color: "var(--text-muted)" }}>Delivery Charge</span>
                <span style={{ color: "var(--text)" }}>+ {formatTaka(order.deliveryCharge, 2)}</span>
              </div>
              <div className="flex justify-between border-t pt-2 text-[14px] font-semibold" style={{ borderColor: "var(--border)" }}>
                <span style={{ color: "var(--text)" }}>Expected COD</span>
                <span style={{ color: "var(--brand)" }}>{formatTaka(expectedCod(order), 2)}</span>
              </div>
              {order.status !== "pending" && order.status !== "confirmed" && order.status !== "processing" && order.status !== "in_transit" && (
                <div className="flex justify-between text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                  <span>Collected Amount</span>
                  <span>{formatTaka(collectedAmount(order), 2)}</span>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>

      <CancelOrderModal order={order} open={cancelOpen} onClose={() => setCancelOpen(false)} />
      <UpdateStatusModal order={order} open={statusOpen} onClose={() => setStatusOpen(false)} />
      <ConfirmDialog
        open={confirmDelete}
        title={`Delete order #${order.orderNumber}`}
        message="This permanently removes the order. Reserved stock is released, sold stock is put back, and any warranties for it are voided. This can't be undone."
        confirmLabel="Delete Order"
        onCancel={() => setConfirmDelete(false)}
        onConfirm={() => {
          const result = deleteOrder(order.id);
          setConfirmDelete(false);
          if (!result.ok) {
            showToast(result.error, "error");
            return;
          }
          showToast(`Order #${order.orderNumber} deleted`);
          router.push("/orders");
        }}
      />
      <ConfirmDialog
        open={confirmReturn}
        title="Mark return received"
        message="Confirms the parcel is physically back. Reserved stock for this order will be released back to available stock."
        confirmLabel="Confirm"
        danger={false}
        onCancel={() => setConfirmReturn(false)}
        onConfirm={() => {
          markReturnReceived(order.id);
          showToast("Return received — stock restored");
          setConfirmReturn(false);
        }}
      />
    </>
  );
}

function ChargeField({ label, value, onChange }: { label: string; value: number; onChange: (n: number) => void }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium" style={{ color: "var(--text-muted)" }}>
        {label}
      </span>
      <input
        type="number"
        min={0}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
        className="focus-ring w-full rounded-xl border px-3 py-2 text-[13px]"
        style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
      />
    </label>
  );
}

function Info({ label, value, full, accent }: { label: string; value: string; full?: boolean; accent?: string }) {
  return (
    <div className={full ? "sm:col-span-2" : ""}>
      <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
        {label}
      </p>
      <p className="mt-0.5" style={{ color: accent ?? "var(--text)" }}>
        {value}
      </p>
    </div>
  );
}
