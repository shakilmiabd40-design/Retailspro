"use client";

import { Suspense, useMemo, useState, useEffect } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Search, Plus, Printer, Eye, Pencil, Trash2, RefreshCcw, Ban, ChevronLeft, ChevronRight, X, Truck, CheckCircle2, PackageCheck, Wallet } from "lucide-react";
import { useOrders } from "@/lib/orders/store";
import { useSettlements } from "@/lib/settlements/store";
import { expectedSettlement } from "@/lib/settlements/compute";
import { useToast } from "@/components/toast";
import { useSettings } from "@/lib/settings/store";
import { api } from "@/lib/persist/api";
import { OrderStatusBadge } from "@/components/orders/status-badge";
import { CopyOrderInfoButton } from "@/components/orders/copy-order-info-button";
import { RowActionsMenu, type RowAction } from "@/components/products/row-actions-menu";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CancelOrderModal } from "@/components/orders/cancel-order-modal";
import { UpdateStatusModal } from "@/components/orders/update-status-modal";
import { RecordPaymentModal } from "@/components/orders/record-payment-modal";
import { formatTaka } from "@/lib/products/utils";
import {
  canCancelOrder,
  courierCostForSummary,
  customerPayment,
  expectedCod,
  isFinalStatus,
  ORDER_STATUS_LABELS,
  totalItemQty,
} from "@/lib/orders/utils";
import type { Order, OrderStatus } from "@/lib/orders/types";

const PAGE_SIZES = [20, 50, 100] as const;
const ALL_STATUSES: OrderStatus[] = ["pending", "confirmed", "processing", "in_transit", "delivered", "partial_delivered", "refuse_return", "cancelled"];
type OrdersPageResponse = {
  rows: { data: Order }[];
  total: number;
  pages: number;
  summary: Record<string, number>;
};

function OrdersPageInner() {
  const { orders, deleteOrder, dispatchOrder, recordSteadfastBooking, markReturnReceived } = useOrders();
  const { getRow, recordPayout, markSettled, overrides } = useSettlements();
  const { settings } = useSettings();
  const showToast = useToast();
  const router = useRouter();
  const searchParams = useSearchParams();
  // The URL is the source of truth for the Status filter: the summary tiles link to
  // ?status=…, so mirror it into local state whenever it actually changes. Comparing the
  // URL against `status` instead would reset a manual dropdown change straight back to "all".
  const urlStatus = useMemo<OrderStatus | "all">(() => {
    const value = searchParams.get("status");
    return value && (ALL_STATUSES as string[]).includes(value) ? (value as OrderStatus) : "all";
  }, [searchParams]);

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<OrderStatus | "all">(urlStatus);
  const [courier, setCourier] = useState("all");

  useEffect(() => {
    setStatus(urlStatus);
    setPage(1);
  }, [urlStatus]);

  const [settlement, setSettlement] = useState<"all" | "settled" | "pending">("all");
  const [dateFrom, setDateFrom] = useState("");
  const [dateTo, setDateTo] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState<(typeof PAGE_SIZES)[number]>(20);
  const [pageData, setPageData] = useState<{ rows: Order[]; total: number; pages: number; summary: Record<string, number> }>({ rows: [], total: 0, pages: 0, summary: {} });
  const [pageLoading, setPageLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [statusTarget, setStatusTarget] = useState<Order | null>(null);
  const [paymentTarget, setPaymentTarget] = useState<Order | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Order | null>(null);

  // Bulk dispatch & bulk settlement
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [confirmBulk, setConfirmBulk] = useState(false);
  const [confirmBulkSettle, setConfirmBulkSettle] = useState(false);
  const [settling, setSettling] = useState(false);
  const [dispatching, setDispatching] = useState(false);
  const [dispatchProgress, setDispatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [movingToTransit, setMovingToTransit] = useState(false);
  const [confirmBulkMove, setConfirmBulkMove] = useState(false);
  const [confirmBulkReturn, setConfirmBulkReturn] = useState(false);
  const [receivingReturns, setReceivingReturns] = useState(false);

  const steadfastEnabled = settings.courier.steadfast?.enabled ?? false;
  const activeCouriers = settings.courier.couriers.filter((c) => c.status === "active");
  const steadfastDisplayName = activeCouriers.find((c) => c.id === "cr-steadfast" || c.name.trim().toLowerCase() === "steadfast")?.name || "Steadfast";
  // Same matching rule as the dispatch modal: the built-in Steadfast courier, even if its name was edited.
  const isSteadfastName = (name: string) => {
    const n = name.trim().toLowerCase();
    return !!n && activeCouriers.some((c) => (c.id === "cr-steadfast" || c.name.trim().toLowerCase() === "steadfast") && c.name.trim().toLowerCase() === n);
  };

  /** Confirmed or Processing orders can be handed to a courier (Pending must be confirmed first). */
  const isDispatchable = (o: Order) => o.status === "confirmed" || o.status === "processing";
  const isMovableToTransit = (o: Order) => o.status === "processing";
  const isReturnReceivable = (o: Order) => (o.status === "partial_delivered" || o.status === "refuse_return") && o.returnInfo.returnRequired && !o.returnInfo.returnReceived;
  const selectedOrders = useMemo(() => orders.filter((o) => selected.has(o.id) && isDispatchable(o)), [orders, selected]);
  const selectedMovableToTransit = useMemo(() => orders.filter((o) => selected.has(o.id) && isMovableToTransit(o)), [orders, selected]);

  /** Delivered or Partial Delivered orders with pending settlement can be settled. Fully settled cannot be re-settled. */
  const isSettlable = (o: Order) => {
    if (o.status !== "delivered" && o.status !== "partial_delivered") return false;
    const r = getRow(o.id);
    if (!r) return o.delivery.settlementStatus !== "settled";
    return r.status !== "Settled" && r.pending > 0;
  };

  /**
   * What a courier payout for this order would settle: the tracked row's pending amount, or the
   * Settlement report's own expectation when the order isn't tracked yet. Never the full COD — a
   * Partial Delivered order is only worth what the customer actually paid.
   */
  const pendingFor = (o: Order) => {
    const r = getRow(o.id);
    return r ? r.pending : Math.max(0, expectedSettlement(o, overrides));
  };

  const isSelectable = (o: Order) => isDispatchable(o) || isSettlable(o) || isMovableToTransit(o) || isReturnReceivable(o);
  const selectedSettlableOrders = useMemo(() => orders.filter((o) => selected.has(o.id) && isSettlable(o)), [orders, selected]);
  const selectedReturnReceivable = useMemo(() => orders.filter((o) => selected.has(o.id) && isReturnReceivable(o)), [orders, selected]);

  const courierCompanies = useMemo(
    () => Array.from(new Set(orders.map((o) => o.courier.company).filter(Boolean))).sort(),
    [orders]
  );

  // Fetch just the visible order rows and their totals. The existing order store remains the
  // source for edits and bulk mutations, while the list's filters and pagination run in Postgres.
  useEffect(() => {
    let current = true;
    const params = new URLSearchParams({ page: String(page), limit: String(pageSize), status, settlement });
    if (search.trim()) params.set("search", search.trim());
    if (courier !== "all") params.set("courier", courier);
    if (dateFrom) params.set("from", dateFrom);
    if (dateTo) params.set("to", dateTo);
    setPageLoading(true);
    const timer = setTimeout(() => {
      api<OrdersPageResponse>("GET", `/api/orders?${params.toString()}`)
        .then((result) => {
          if (!current) return;
          setPageData({ rows: result.rows.map((row) => row.data), total: result.total, pages: result.pages, summary: result.summary });
          setPageError("");
        })
        .catch((error) => {
          if (current) setPageError(error instanceof Error ? error.message : "Could not load orders.");
        })
        .finally(() => { if (current) setPageLoading(false); });
    }, search.trim() ? 250 : 0);
    return () => { current = false; clearTimeout(timer); };
  }, [page, pageSize, status, settlement, search, courier, dateFrom, dateTo, orders]);

  const summary = pageData.summary;
  const totalPages = Math.max(1, pageData.pages);
  const currentPage = Math.min(page, totalPages);
  const pageItems = pageData.rows;

  /** Keeps the ?status= query parameter in step with the Status dropdown / summary tiles. */
  function applyStatus(next: OrderStatus | "all") {
    setStatus(next);
    setPage(1);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "all") params.delete("status");
    else params.set("status", next);
    const qs = params.toString();
    router.replace(qs ? `/orders?${qs}` : "/orders", { scroll: false });
  }

  function clearFilters() {
    setSearch("");
    applyStatus("all");
    setCourier("all");
    setSettlement("all");
    setDateFrom("");
    setDateTo("");
    setPage(1);
  }

  const filtersActive = search || status !== "all" || courier !== "all" || settlement !== "all" || dateFrom || dateTo;

  function handlePrintInvoice(order: Order) {
    router.push(`/orders/${order.id}/invoice`);
  }

  const pageSelectableIds = pageItems.filter(isSelectable).map((o) => o.id);
  const allPageChecked = pageSelectableIds.length > 0 && pageSelectableIds.every((id) => selected.has(id));

  function toggleSelected(id: string) {
    setSelected((s) => {
      const next = new Set(s);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  /** Header checkbox: selects/deselects every selectable order on the current page. */
  function togglePageSelection() {
    setSelected((s) => {
      const next = new Set(s);
      const allOn = pageSelectableIds.length > 0 && pageSelectableIds.every((id) => next.has(id));
      for (const id of pageSelectableIds) {
        if (allOn) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  /**
   * Sends every selected order to Steadfast (create_order), stores the consignment id as its Tracking ID
   * and marks it Processing (if Pending) or In Transit (if already Processing). One parcel at a time, so a single failure never blocks the rest.
   */
  async function handleBulkDispatch() {
    const targets = selectedOrders;
    if (!targets.length || dispatching) return;
    setDispatching(true);
    let sent = 0;
    const problems: string[] = [];
    const unresolved: string[] = [];
    for (let i = 0; i < targets.length; i++) {
      const o = targets[i];
      setDispatchProgress({ done: i, total: targets.length });
      const companyName = (o.courier.company || "").trim();
      if (companyName && !isSteadfastName(companyName)) {
        problems.push(`#${o.orderNumber} is assigned to ${companyName}`);
        unresolved.push(o.id);
        continue;
      }
      try {
        let tracking = o.courier?.trackingId;
        // If it doesn't have a tracking ID yet, create consignment with Steadfast
        if (!tracking) {
          const res = await api<{ consignmentId: number; trackingCode: string }>("POST", "/api/courier/steadfast", {
            invoice: o.orderNumber,
            recipientName: o.customerName,
            phone: o.phone,
            address: [o.address, o.area, o.district].filter(Boolean).join(", "),
            codAmount: expectedCod(o),
            description: o.items.map((it) => `${it.qty}x ${it.productName} (${[it.color, it.size].filter(Boolean).join("/")})`).join(", "),
          });
          tracking = String(res.consignmentId);
        }

        recordSteadfastBooking(o.id, tracking, companyName || steadfastDisplayName);
        sent++;
      } catch (err) {
        problems.push(`#${o.orderNumber}: ${err instanceof Error ? err.message : "couldn't create the consignment"}`);
        unresolved.push(o.id);
      }
    }
    setDispatchProgress(null);
    setDispatching(false);
    setConfirmBulk(false);
    // Drop the successful ones from the selection; anything unresolved stays ticked for one-click retry.
    setSelected(new Set(unresolved));
    if (sent) showToast(`${sent} parcel${sent === 1 ? "" : "s"} sent to Steadfast; waiting for courier acceptance`, "success");
    if (problems.length) showToast(problems.length === 1 ? problems[0] : `${problems.length} orders weren't sent — ${problems[0]}`, "error");
  }

  /**
   * Bulk settles all selected delivered/partial orders that still have pending settlement balance.
   */
  async function handleBulkMoveToTransit() {
    const targets = selectedMovableToTransit;
    if (!targets.length || movingToTransit) return;
    setMovingToTransit(true);
    let moved = 0;
    for (const o of targets) {
      try {
        dispatchOrder(o.id, {
          company: o.courier.company || "",
          trackingId: o.courier.trackingId || "",
          dispatchDate: o.courier.dispatchDate || new Date().toISOString().slice(0, 10),
          forwardCost: o.courier.forwardCost || o.deliveryCharge || 0,
        });
        moved++;
      } catch (err) {
        console.error(err);
      }
    }
    setMovingToTransit(false);
    setConfirmBulkMove(false);
    setSelected(new Set());
    if (moved) showToast(`${moved} order${moved === 1 ? "" : "s"} moved to In Transit`, "success");
  }

  async function handleBulkSettlement() {
    const targets = selectedSettlableOrders;
    if (!targets.length || settling) return;
    setSettling(true);

    try {
      // Group by courier company
      const byCourier = new Map<string, { total: number; allocations: { orderId: string; amount: number }[] }>();
      // Orders the courier owes nothing for — there is no money to allocate, but they still have to
      // be closeable, otherwise "Mark as Settled" leaves them stuck as Unsettled forever.
      const nothingDue: string[] = [];

      for (const o of targets) {
        const courierName = o.courier.company || "Steadfast";
        const pendingAmount = pendingFor(o);
        if (pendingAmount <= 0) {
          nothingDue.push(o.id);
          continue;
        }

        const cur = byCourier.get(courierName) ?? { total: 0, allocations: [] };
        cur.total += pendingAmount;
        cur.allocations.push({ orderId: o.id, amount: pendingAmount });
        byCourier.set(courierName, cur);
      }

      let settledCount = 0;
      const today = new Date().toISOString().slice(0, 10);

      for (const [courierName, group] of byCourier) {
        if (group.total <= 0) continue;
        const result = recordPayout({
          courier: courierName,
          amount: group.total,
          paidDate: today,
          reference: "Bulk settlement",
          allocations: group.allocations,
        });

        if (result.ok) {
          settledCount += group.allocations.length;
        } else {
          showToast(`Settlement error for ${courierName}: ${result.error}`, "error");
        }
      }

      if (nothingDue.length) {
        markSettled(nothingDue);
        settledCount += nothingDue.length;
      }

      setSelected(new Set());
      setConfirmBulkSettle(false);
      if (settledCount > 0) {
        showToast(
          nothingDue.length
            ? `${settledCount} order(s) marked as Settled — ${nothingDue.length} of them had no amount to pay out`
            : `${settledCount} order(s) successfully marked as Settled`,
          "success"
        );
      }
    } catch (e) {
      showToast((e as Error)?.message || "Failed to record bulk settlement", "error");
    } finally {
      setSettling(false);
    }
  }

  function handleBulkReturnReceived() {
    const targets = selectedReturnReceivable;
    if (!targets.length || receivingReturns) return;
    setReceivingReturns(true);
    for (const order of targets) markReturnReceived(order.id);
    const receivedIds = new Set(targets.map((order) => order.id));
    setSelected((previous) => new Set([...previous].filter((id) => !receivedIds.has(id))));
    setReceivingReturns(false);
    setConfirmBulkReturn(false);
    showToast(`Return received for ${targets.length} order${targets.length === 1 ? "" : "s"}; stock reservations released`, "success");
  }

  function rowActionsFor(order: Order): RowAction[] {
    const actions: RowAction[] = [
      { label: "View", icon: Eye, onClick: () => router.push(`/orders/${order.id}`) },
    ];
    if (order.status !== "cancelled" && order.status !== "refuse_return") {
      actions.push({ label: "Record Payment", icon: Wallet, onClick: () => setPaymentTarget(order) });
    }
    if (!isFinalStatus(order.status)) {
      actions.push({ label: "Update Status", icon: RefreshCcw, onClick: () => setStatusTarget(order) });
    }
    if (isSettlable(order)) {
      actions.push({
        label: "Mark as Settled",
        icon: CheckCircle2,
        onClick: () => {
          setSelected(new Set([order.id]));
          setConfirmBulkSettle(true);
        },
      });
    }
    if (canCancelOrder(order.status)) {
      actions.push({ label: "Cancel Order", icon: Ban, danger: true, onClick: () => setCancelTarget(order) });
    }
    actions.push({ label: "Edit Order", icon: Pencil, onClick: () => router.push(`/orders/${order.id}/edit`) });
    actions.push({ label: "Print Invoice", icon: Printer, onClick: () => handlePrintInvoice(order) });
    actions.push({ label: "Delete Order", icon: Trash2, danger: true, onClick: () => setDeleteTarget(order) });
    return actions;
  }

  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold" style={{ color: "var(--text)" }}>
            Orders
          </h1>
          <p className="text-[13px]" style={{ color: "var(--text-muted)" }}>
            {summary.total ?? 0} order{summary.total === 1 ? "" : "s"}
            {dateFrom || dateTo ? " in range" : " total"}
          </p>
        </div>
        <Link
          href="/orders/new"
          className="focus-ring flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white"
          style={{ background: "var(--brand)" }}
        >
          <Plus size={15} />
          Create Order
        </Link>
      </div>

      {/* Operational summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-9">
        <SummaryTile label="Total Orders" value={String(summary.total ?? 0)} active={status === "all"} onClick={() => { router.push("/orders"); setPage(1); }} />
        <SummaryTile label="Pending" value={String(summary.pending ?? 0)} active={status === "pending"} onClick={() => { router.push("/orders?status=pending"); setPage(1); }} />
        <SummaryTile label="Confirmed" value={String(summary.confirmed ?? 0)} accent="var(--blue)" active={status === "confirmed"} onClick={() => { router.push("/orders?status=confirmed"); setPage(1); }} />
        <SummaryTile label="Processing" value={String(summary.processing ?? 0)} accent="var(--brand)" active={status === "processing"} onClick={() => { router.push("/orders?status=processing"); setPage(1); }} />
        <SummaryTile label="In Transit" value={String(summary.in_transit ?? 0)} accent="var(--blue)" active={status === "in_transit"} onClick={() => { router.push("/orders?status=in_transit"); setPage(1); }} />
        <SummaryTile label="Delivered" value={String(summary.delivered ?? 0)} accent="var(--green)" active={status === "delivered"} onClick={() => { router.push("/orders?status=delivered"); setPage(1); }} />
        <SummaryTile label="Partial" value={String(summary.partial_delivered ?? 0)} accent="#b45309" active={status === "partial_delivered"} onClick={() => { router.push("/orders?status=partial_delivered"); setPage(1); }} />
        <SummaryTile label="Refuse" value={String(summary.refuse_return ?? 0)} accent="var(--red)" active={status === "refuse_return"} onClick={() => { router.push("/orders?status=refuse_return"); setPage(1); }} />
        <SummaryTile label="Cancelled" value={String(summary.cancelled ?? 0)} accent="var(--text-faint)" active={status === "cancelled"} onClick={() => { router.push("/orders?status=cancelled"); setPage(1); }} />
      </div>

      {/* Financial summary */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        <SummaryTile label="Total COD" value={formatTaka(summary.total_cod ?? 0, 2)} onClick={() => applyStatus("all")} />
        <SummaryTile label="Collected Amount" value={formatTaka(summary.collected ?? 0, 2)} accent="var(--green)" onClick={() => applyStatus("delivered")} />
        <SummaryTile label="Courier Cost" value={formatTaka(summary.courier_cost ?? 0, 2)} onClick={() => applyStatus("all")} />
        <SummaryTile label="Courier Profit" value={formatTaka(summary.courier_profit ?? 0, 2)} accent="var(--green)" onClick={() => applyStatus("all")} />
        <SummaryTile label="Courier Loss" value={formatTaka(summary.courier_loss ?? 0, 2)} accent="var(--red)" onClick={() => applyStatus("all")} />
      </div>

      {/* Filters */}
      <div className="card flex flex-wrap items-end gap-3 p-4">
        <label className="flex min-w-[220px] flex-1 items-center gap-2 rounded-xl border px-3 py-2" style={{ borderColor: "var(--border)" }}>
          <Search size={15} style={{ color: "var(--text-faint)" }} />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Order ID, customer, phone, tracking..."
            className="w-full bg-transparent text-[13px] outline-none"
            style={{ color: "var(--text)" }}
          />
        </label>

        <FilterField label="Status">
          <select
            value={status}
            onChange={(e) => {
              applyStatus(e.target.value as OrderStatus | "all");
            }}
            className="focus-ring rounded-xl border px-3 py-2 text-[13px]"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
          >
            <option value="all">All</option>
            {ALL_STATUSES.map((s) => (
              <option key={s} value={s}>
                {ORDER_STATUS_LABELS[s]}
              </option>
            ))}
          </select>
        </FilterField>

        <FilterField label="Courier Company">
          <select
            value={courier}
            onChange={(e) => {
              setCourier(e.target.value);
              setPage(1);
            }}
            className="focus-ring rounded-xl border px-3 py-2 text-[13px]"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
          >
            <option value="all">All</option>
            {courierCompanies.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </FilterField>

        <FilterField label="Settlement">
          <select
            value={settlement}
            onChange={(e) => {
              setSettlement(e.target.value as typeof settlement);
              setPage(1);
            }}
            className="focus-ring rounded-xl border px-3 py-2 text-[13px]"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
          >
            <option value="all">All</option>
            <option value="settled">Settled</option>
            <option value="pending">Pending</option>
          </select>
        </FilterField>

        <FilterField label="From">
          <input
            type="date"
            value={dateFrom}
            onChange={(e) => { setDateFrom(e.target.value); setPage(1); }}
            className="focus-ring rounded-xl border px-3 py-2 text-[13px]"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
          />
        </FilterField>
        <FilterField label="To">
          <input
            type="date"
            value={dateTo}
            onChange={(e) => { setDateTo(e.target.value); setPage(1); }}
            className="focus-ring rounded-xl border px-3 py-2 text-[13px]"
            style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
          />
        </FilterField>

        {filtersActive && (
          <button onClick={clearFilters} className="focus-ring flex items-center gap-1 rounded-xl px-3 py-2 text-[13px] font-medium" style={{ color: "var(--brand)" }}>
            <X size={14} />
            Clear Filters
          </button>
        )}
      </div>

      {/* Bulk action bar (Steadfast dispatch or Settlement) */}
      {selected.size > 0 && (
        <div className="card flex flex-wrap items-center justify-between gap-3 p-3.5">
          <div className="text-[13px]" style={{ color: "var(--text)" }}>
            <b>{selected.size}</b> order{selected.size === 1 ? "" : "s"} selected
            {selectedOrders.length > 0 && (
              <span className="ml-2 text-[12px]" style={{ color: "var(--text-faint)" }}>
                Dispatchable: {selectedOrders.length} (COD {formatTaka(selectedOrders.reduce((s, o) => s + expectedCod(o), 0), 2)})
              </span>
            )}
            {selectedSettlableOrders.length > 0 && (
              <span className="ml-2 text-[12px]" style={{ color: "var(--brand)" }}>
                Settable: {selectedSettlableOrders.length} (Pending {formatTaka(selectedSettlableOrders.reduce((s, o) => s + pendingFor(o), 0), 2)})
              </span>
            )}
            {selectedMovableToTransit.length > 0 && (
              <span className="ml-2 text-[12px]" style={{ color: "var(--blue)" }}>
                Processing: {selectedMovableToTransit.length}
              </span>
            )}
            {selectedReturnReceivable.length > 0 && (
              <span className="ml-2 text-[12px]" style={{ color: "var(--amber, #b45309)" }}>
                Returns to receive: {selectedReturnReceivable.length}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => setSelected(new Set())} className="focus-ring rounded-xl border px-3 py-2 text-[12.5px] font-medium" style={{ borderColor: "var(--border)", color: "var(--text-muted)" }}>
              Clear
            </button>
            {selectedMovableToTransit.length > 0 && (
              <button
                onClick={() => setConfirmBulkMove(true)}
                disabled={movingToTransit}
                className="focus-ring flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--blue)" }}
              >
                <Truck size={15} />
                {movingToTransit ? "Moving..." : `Move to In Transit (${selectedMovableToTransit.length})`}
              </button>
            )}
            {selectedOrders.length > 0 && (
              <button
                onClick={() => setConfirmBulk(true)}
                disabled={dispatching || !steadfastEnabled}
                className="focus-ring flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--brand)" }}
              >
                <Truck size={15} />
                {dispatching && dispatchProgress ? `Sending ${dispatchProgress.done + 1}/${dispatchProgress.total}…` : `Send to Steadfast (${selectedOrders.length})`}
              </button>
            )}
            {selectedSettlableOrders.length > 0 && (
              <button
                onClick={() => setConfirmBulkSettle(true)}
                disabled={settling}
                className="focus-ring flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-[13px] font-semibold text-white disabled:opacity-50"
                style={{ background: "var(--green)" }}
              >
                <CheckCircle2 size={15} />
                {settling ? "Recording settlement..." : `Mark as Settled (${selectedSettlableOrders.length})`}
              </button>
            )}
            {selectedReturnReceivable.length > 0 && (
              <button
                onClick={() => setConfirmBulkReturn(true)}
                disabled={receivingReturns}
                className="focus-ring flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-[13px] font-semibold disabled:opacity-50"
                style={{ borderColor: "var(--brand)", color: "var(--brand)" }}
              >
                <PackageCheck size={15} />
                {receivingReturns ? "Receiving…" : `Receive returns (${selectedReturnReceivable.length})`}
              </button>
            )}
          </div>
          {!steadfastEnabled && selectedOrders.length > 0 && (
            <p className="w-full text-[12px]" style={{ color: "var(--text-faint)" }}>
              Bulk dispatch is off — enable the Steadfast integration under Settings → Courier & Settlement → Steadfast API.
            </p>
          )}
        </div>
      )}

      {/* Table */}
      {pageError && <p className="rounded-xl border px-4 py-3 text-[13px]" role="alert" style={{ borderColor: "var(--red)", color: "var(--red)" }}>{pageError}</p>}
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1120px] border-collapse text-left">
            <thead>
              <tr className="text-[11.5px]" style={{ color: "var(--text-faint)", background: "var(--surface-2)" }}>
                <th className="w-10 px-3 py-3 font-medium">
                  <input
                    type="checkbox"
                    checked={allPageChecked}
                    onChange={togglePageSelection}
                    disabled={pageSelectableIds.length === 0}
                    aria-label="Select all eligible orders on this page"
                    className="accent-[var(--brand)]"
                  />
                </th>
                <th className="w-12 px-3 py-3 font-medium">SL</th>
                <th className="px-3 py-3 font-medium">Order</th>
                <th className="px-3 py-3 font-medium">Customer</th>
                <th className="px-3 py-3 font-medium">Items</th>
                <th className="px-3 py-3 font-medium">Order Amount</th>
                <th className="px-3 py-3 font-medium">COD</th>
                <th className="px-3 py-3 font-medium">Payment</th>
                <th className="px-3 py-3 font-medium">Courier</th>
                <th className="px-3 py-3 font-medium">Courier Cost</th>
                <th className="px-3 py-3 font-medium">Status</th>
                <th className="px-3 py-3 font-medium">Settlement</th>
                <th className="px-3 py-3 font-medium">Date</th>
                <th className="w-10 px-3 py-3" />
              </tr>
            </thead>
            <tbody>
              {pageItems.map((o, index) => {
                const sRow = getRow(o.id);
                // No settlement row → the order isn't tracked. It is still "settled" when the order
                // itself says so, and nothing is outstanding when the courier owes nothing for it.
                const sStatus = sRow ? sRow.status : o.delivery.settlementStatus === "settled" ? "Settled" : expectedSettlement(o, overrides) > 0 ? "Unsettled" : "Nothing due";
                const isFullySettled = sStatus === "Settled";
                const isDeliveredOrPartial = o.status === "delivered" || o.status === "partial_delivered";

                return (
                  <tr key={o.id} className="border-t" style={{ borderColor: "var(--border-soft)" }}>
                    <td className="px-3 py-3">
                      <input
                        type="checkbox"
                        checked={selected.has(o.id)}
                        onChange={() => toggleSelected(o.id)}
                        disabled={!isSelectable(o)}
                        aria-label={`Select order #${o.orderNumber}`}
                        title={isFullySettled ? "This order is already fully settled" : undefined}
                        className="accent-[var(--brand)] disabled:opacity-30"
                      />
                    </td>
                  <td className="px-3 py-3 text-[12px] tabular-nums" style={{ color: "var(--text-faint)" }}>
                    {(currentPage - 1) * pageSize + index + 1}
                  </td>
                  <td className="px-3 py-3">
                    <Link href={`/orders/${o.id}`} className="text-[13px] font-medium hover:underline" style={{ color: "var(--text)" }}>
                      #{o.orderNumber}
                    </Link>
                    {o.exchange && (
                      <p className="text-[11px] font-medium" style={{ color: "var(--brand-strong)" }}>
                        Exchange · #{o.exchange.originalOrderNumber}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <p className="text-[13px]" style={{ color: "var(--text)" }}>
                      {o.customerName}
                    </p>
                    <p className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>
                      {o.phone}
                    </p>
                  </td>
                  <td className="px-3 py-3 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                    {totalItemQty(o)}
                  </td>
                  <td className="px-3 py-3 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                    {formatTaka(expectedCod(o) - o.deliveryCharge, 2)}
                  </td>
                  <td className="px-3 py-3 text-[12.5px] font-medium" style={{ color: "var(--text)" }}>
                    {formatTaka(expectedCod(o), 2)}
                  </td>
                  <td className="px-3 py-3 text-[12px]">
                    {(() => {
                      if (o.status === "cancelled" || o.status === "refuse_return") {
                        return <span style={{ color: "var(--text-faint)" }}>—</span>;
                      }
                      const p = customerPayment(o);
                      return (
                        <div className="flex flex-col gap-0.5">
                          <span
                            className="text-[11px] font-semibold"
                            style={{ color: p.state === "paid" ? "var(--green)" : p.state === "partial" ? "var(--brand-strong)" : "var(--text-faint)" }}
                          >
                            {p.state === "paid" ? "Paid" : p.state === "partial" ? "Partial" : "Unpaid"}
                          </span>
                          <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>
                            {formatTaka(p.paid, 2)} / {formatTaka(p.expected, 2)}
                          </span>
                          {p.due > 0 && (
                            <span className="tabular-nums" style={{ color: "var(--red)" }}>
                              Due {formatTaka(p.due, 2)}
                            </span>
                          )}
                        </div>
                      );
                    })()}
                  </td>
                  <td className="px-3 py-3">
                    <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                      {o.courier.company || "—"}
                    </p>
                    {o.courier.trackingId && (
                      <p className="text-[11px]" style={{ color: "var(--text-faint)" }}>
                        {o.courier.trackingId}
                      </p>
                    )}
                  </td>
                  <td className="px-3 py-3 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                    {formatTaka(courierCostForSummary(o), 2)}
                  </td>
                  <td className="px-3 py-3">
                    <OrderStatusBadge status={o.status} />
                  </td>
                  <td className="px-3 py-3">
                    {isDeliveredOrPartial ? (
                      sStatus === "Nothing due" ? (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap"
                          style={{ color: "var(--text-faint)", background: "var(--surface-2)" }}
                          title="The courier owes nothing for this order, so there is no settlement to make"
                        >
                          Nothing due
                        </span>
                      ) : (
                        <span
                          className="inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap"
                          style={{
                            color: isFullySettled ? "var(--green)" : sStatus === "Partially Settled" ? "var(--blue)" : "#b45309",
                            background: isFullySettled ? "var(--green-soft)" : sStatus === "Partially Settled" ? "var(--blue-soft)" : "rgba(180, 83, 9, 0.14)",
                          }}
                        >
                          {isFullySettled ? "✓ Settled" : sStatus === "Partially Settled" ? `Partial (Pending: ৳${sRow?.pending ?? 0})` : "Unsettled"}
                        </span>
                      )
                    ) : (
                      <span className="text-[11.5px]" style={{ color: "var(--text-faint)" }}>—</span>
                    )}
                  </td>
                  <td className="px-3 py-3 text-[12px]" style={{ color: "var(--text-faint)" }}>
                    {new Date(o.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                  </td>
                  <td className="px-3 py-3">
                    <div className="flex items-center justify-end gap-1">
                      <CopyOrderInfoButton order={o} compact />
                      <RowActionsMenu actions={rowActionsFor(o)} />
                    </div>
                  </td>
                </tr>
              );
            })}
            </tbody>
          </table>

          {pageItems.length === 0 && (
            <div className="flex flex-col items-center justify-center gap-2 py-16">
              <p className="text-[13.5px] font-medium" style={{ color: "var(--text)" }}>
                {pageLoading ? "Loading orders…" : "No orders found"}
              </p>
              {!pageLoading && <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                Try adjusting your filters, or create a new order.
              </p>}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t px-4 py-3" style={{ borderColor: "var(--border)" }}>
          <div className="flex items-center gap-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
            Show
            <select
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value) as (typeof PAGE_SIZES)[number]);
                setPage(1);
              }}
              className="focus-ring rounded-lg border px-2 py-1"
              style={{ borderColor: "var(--border)", background: "var(--surface)", color: "var(--text)" }}
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
            per page · {pageData.total} results{pageLoading ? " · loading" : ""}
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={currentPage <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="focus-ring flex h-8 w-8 items-center justify-center rounded-lg border disabled:opacity-40"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              <ChevronLeft size={15} />
            </button>
            <span className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
              Page {currentPage} of {totalPages}
            </span>
            <button
              disabled={currentPage >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="focus-ring flex h-8 w-8 items-center justify-center rounded-lg border disabled:opacity-40"
              style={{ borderColor: "var(--border)", color: "var(--text)" }}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </div>

      <CancelOrderModal order={cancelTarget} open={!!cancelTarget} onClose={() => setCancelTarget(null)} />
      <UpdateStatusModal order={statusTarget} open={!!statusTarget} onClose={() => setStatusTarget(null)} />
      <RecordPaymentModal
        key={paymentTarget?.id ?? "record-payment"}
        order={paymentTarget}
        open={!!paymentTarget}
        onClose={() => setPaymentTarget(null)}
      />
      <ConfirmDialog
        open={confirmBulkMove}
        title="Move to In Transit"
        message={`Move ${selectedMovableToTransit.length} selected processing order(s) to In Transit (dispatch them)?`}
        confirmLabel="Move to In Transit"
        onCancel={() => setConfirmBulkMove(false)}
        onConfirm={handleBulkMoveToTransit}
      />
      <ConfirmDialog
        open={confirmBulk}
        title="Send to Steadfast"
        message={`Create a Steadfast consignment for each of the ${selectedOrders.length} selected order(s) (COD total ${formatTaka(selectedOrders.reduce((s, o) => s + expectedCod(o), 0), 2)}) and move pending orders to Processing? Each parcel is sent one at a time; anything that fails stays selected so you can retry.`}
        confirmLabel="Send to Steadfast"
        onCancel={() => setConfirmBulk(false)}
        onConfirm={handleBulkDispatch}
      />
      <ConfirmDialog
        open={confirmBulkSettle}
        title="Mark as Settled (Bulk)"
        message={`Record settlement for ${selectedSettlableOrders.length} order(s) with total pending amount of ${formatTaka(selectedSettlableOrders.reduce((s, o) => s + pendingFor(o), 0), 2)}? These orders will be marked as Settled and cannot be settled again.`}
        confirmLabel="Confirm Settlement"
        onCancel={() => setConfirmBulkSettle(false)}
        onConfirm={handleBulkSettlement}
      />
      <ConfirmDialog
        open={confirmBulkReturn}
        title="Receive returned parcels"
        message={`Confirm that ${selectedReturnReceivable.length} selected partial/refused parcel(s) are physically back. This releases the remaining reserved units to available stock; it does not mark the returned goods as sold.`}
        confirmLabel="Confirm returns received"
        onCancel={() => setConfirmBulkReturn(false)}
        onConfirm={handleBulkReturnReceived}
      />
      <ConfirmDialog
        open={!!deleteTarget}
        title={deleteTarget ? `Delete order #${deleteTarget.orderNumber}` : "Delete order"}
        message="This permanently removes the order. Reserved stock is released, sold stock is put back, and any warranties for it are voided. This can't be undone."
        confirmLabel="Delete Order"
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => {
          if (!deleteTarget) return;
          const result = deleteOrder(deleteTarget.id);
          if (!result.ok) showToast(result.error, "error");
          else showToast(`Order #${deleteTarget.orderNumber} deleted`);
          setDeleteTarget(null);
        }}
      />
    </>
  );
}

function SummaryTile({ label, value, accent, active, onClick }: { label: string; value: string; accent?: string; active?: boolean; onClick?: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={!onClick}
      className={`card p-3.5 text-left transition-all ${onClick ? "cursor-pointer hover:border-[var(--brand)] focus-ring" : ""}`}
      style={{
        borderColor: active ? "var(--brand)" : undefined,
        boxShadow: active ? "0 0 0 1px var(--brand)" : undefined,
        width: "100%",
      }}
    >
      <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>
        {label}
      </p>
      <p className="mt-1 text-[16px] font-semibold" style={{ color: accent ?? "var(--text)" }}>
        {value}
      </p>
    </button>
  );
}

function FilterField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-[11px] font-medium" style={{ color: "var(--text-faint)" }}>
        {label}
      </span>
      {children}
    </label>
  );
}

export default function OrdersPage() {
  return (
    <Suspense fallback={<p className="text-[13px]" style={{ color: "var(--text-muted)" }}>Loading…</p>}>
      <OrdersPageInner />
    </Suspense>
  );
}
