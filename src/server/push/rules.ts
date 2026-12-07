import type { NotificationEventPref } from "@/lib/settings/types";
import type { Order } from "@/lib/orders/types";
import type { InventoryStatus, StockLevel } from "@/lib/notifications/types";

export interface PushPayload {
  title: string;
  body: string;
  /** Page to open when the notification is tapped. */
  url?: string;
  /** Same tag replaces the earlier notification instead of stacking. */
  tag?: string;
}

/** Which browser vendor's push service an endpoint belongs to, for readable diagnostics. */
export function pushServiceName(endpoint: string): string {
  let host = "";
  try {
    host = new URL(endpoint).hostname;
  } catch {
    return "unknown";
  }
  if (host.endsWith("push.services.mozilla.com") || host.endsWith("push.mozilla.com")) return "Firefox (Mozilla)";
  if (host.endsWith("push.apple.com")) return "Safari / iPhone (Apple)";
  if (host.endsWith("googleapis.com") || host.endsWith("google.com")) return "Chrome / Android (Google)";
  if (host.endsWith("notify.windows.com")) return "Edge (Microsoft)";
  return host;
}

/** A push goes out only when the event is on, the Phone push channel is ticked and at least one role is selected. */
export function pushAllowed(pref: Pick<NotificationEventPref, "enabled" | "push" | "roleIds"> | undefined | null): boolean {
  return !!pref && pref.enabled === true && pref.push === true && Array.isArray(pref.roleIds) && pref.roleIds.length > 0;
}

export function newOrderPayload(order: Pick<Order, "id" | "orderNumber" | "customerName" | "items">, codAmount: number): PushPayload {
  const qty = order.items.reduce((n, i) => n + i.qty, 0);
  return {
    title: `New order ${order.orderNumber}`,
    body: `${order.customerName} · ${qty} item${qty === 1 ? "" : "s"} · ৳${Math.round(codAmount).toLocaleString("en-US")}`,
    url: `/orders/${encodeURIComponent(order.id)}`,
    tag: `order-${order.id}`,
  };
}

const COURIER_TITLES: Record<string, string> = {
  delivered: "Parcel delivered",
  partial_delivered: "Parcel partly delivered",
  refuse_return: "Parcel returned",
};

/** Courier status → notification. Only the outcomes worth a buzz on the phone. */
export function courierPayload(order: Pick<Order, "id" | "orderNumber" | "customerName">, status: string, collected?: number): PushPayload | null {
  const title = COURIER_TITLES[status];
  if (!title) return null;
  const money = typeof collected === "number" && collected > 0 && status !== "refuse_return" ? ` · ৳${Math.round(collected).toLocaleString("en-US")} collected` : "";
  return { title: `${title}: ${order.orderNumber}`, body: `${order.customerName}${money}`, url: `/orders/${encodeURIComponent(order.id)}`, tag: `courier-${order.id}` };
}

// ---- low stock ------------------------------------------------------------------------------

const RANK: Partial<Record<InventoryStatus, number>> = { replenish: 1, critical: 2, out_of_stock: 3 };
export const STOCK_PUSH_STATUSES: StockLevel[] = ["replenish", "critical", "out_of_stock"];

/**
 * Compares the last known status of every variant with the current one. Returns the variants that just got WORSE
 * into Replenish / Critical / Out of stock (improvements stay quiet). A variant with no stored status is only
 * recorded, never alerted, so the very first run can't flood the phone with every existing low item.
 */
export function stockPushCandidates(
  previous: Map<string, string>,
  current: { variantId: string; status: InventoryStatus }[]
): { alerts: { variantId: string; status: InventoryStatus }[]; next: Map<string, string> } {
  const alerts: { variantId: string; status: InventoryStatus }[] = [];
  const next = new Map<string, string>();
  for (const c of current) {
    next.set(c.variantId, c.status);
    const before = previous.get(c.variantId);
    if (before === undefined || before === c.status) continue;
    if ((RANK[c.status] ?? 0) > (RANK[before as InventoryStatus] ?? 0)) alerts.push(c);
  }
  return { alerts, next };
}

export function stockPayload(status: InventoryStatus, item: { productName: string; sku: string; color: string; size: string; available: number }): PushPayload {
  const label = status === "out_of_stock" ? "Out of stock" : status === "critical" ? "Critical stock" : "Replenish soon";
  const variant = [item.color, item.size].filter(Boolean).join(" / ");
  return { title: `${label}: ${item.productName}`, body: `${variant ? `${variant} · ` : ""}${item.sku} · ${item.available} left`, url: "/notifications", tag: `stock-${item.sku}` };
}
