import "server-only";
import { query } from "@/server/db";
import { expectedCod } from "@/lib/orders/utils";
import type { Order } from "@/lib/orders/types";
import type { Product } from "@/lib/products/types";
import type { PurchaseOrder } from "@/lib/purchase-orders/types";
import { clampSettings, DEFAULT_SETTINGS as DEFAULT_STOCK_SETTINGS, deriveStatus, isStatusEnabled, snapshotSkus } from "@/lib/notifications/engine";
import type { NotificationSettings } from "@/lib/notifications/types";
import { ensurePushTables, loadEventPref, pushConfigured, sendPushForEvent } from "./core";
import { courierPayload, newOrderPayload, pushAllowed, stockPayload, stockPushCandidates } from "./rules";

/** A new order was created (dashboard, POS-to-order, website API). */
export async function pushNewOrder(order: Order): Promise<void> {
  await sendPushForEvent("newOrder", newOrderPayload(order, expectedCod(order)), order.id);
}

/** Steadfast moved an order to delivered / partly delivered / returned. */
export async function pushCourierUpdate(order: Order): Promise<void> {
  const payload = courierPayload(order, order.status, order.delivery?.customerPaid);
  if (payload) await sendPushForEvent("courierUpdate", payload, `${order.id}:${order.status}`);
}

let lastStockCheck = 0;

/**
 * Looks at live stock after something that can change it (orders, products, purchase orders) and pushes the
 * variants that just got worse into Replenish / Critical / Out of stock. The last status of every variant is
 * kept in the database, so each drop is announced once no matter how many servers or tabs are running.
 */
export async function checkLowStockPush(): Promise<void> {
  if (!pushConfigured()) return;
  if (Date.now() - lastStockCheck < 20_000) return; // bursts of saves share one check
  lastStockCheck = Date.now();

  const pref = await loadEventPref("lowStock");
  if (!pushAllowed(pref)) return;
  await ensurePushTables();

  const [products, purchaseOrders, settingsDoc, stored] = await Promise.all([
    query<{ data: Product }>("select data from app_records where collection = 'products'"),
    query<{ data: PurchaseOrder }>("select data from app_records where collection = 'purchase_orders'"),
    query<{ data: Partial<NotificationSettings> | null }>("select data from app_documents where key = 'notifications_settings'"),
    query<{ variant_id: string; status: string }>("select variant_id, status from app_push_stock_state"),
  ]);

  const cfg = clampSettings({ ...DEFAULT_STOCK_SETTINGS, ...(settingsDoc.rows[0]?.data ?? {}) });
  const snaps = snapshotSkus(products.rows.map((r) => r.data), purchaseOrders.rows.map((r) => r.data));
  const bySnap = new Map(snaps.map((s) => [s.variantId, s]));
  const current = snaps.map((s) => ({ variantId: s.variantId, status: deriveStatus(s, cfg) }));

  const previous = new Map(stored.rows.map((r) => [r.variant_id, r.status]));
  const { alerts, next } = stockPushCandidates(previous, current);

  // Save the new picture first, so a failed push never repeats forever.
  const changed = [...next].filter(([id, status]) => previous.get(id) !== status);
  if (changed.length) {
    await query(
      `insert into app_push_stock_state (variant_id, status) select * from unnest($1::text[], $2::text[])
       on conflict (variant_id) do update set status = excluded.status, updated_at = now()`,
      [changed.map(([id]) => id), changed.map(([, status]) => status)]
    );
  }
  const gone = [...previous.keys()].filter((id) => !next.has(id));
  if (gone.length) await query("delete from app_push_stock_state where variant_id = any($1::text[])", [gone]);

  const wanted = alerts.filter((a) => isStatusEnabled(a.status, cfg));
  // A handful of separate pushes; a big batch (e.g. after a bulk import) becomes one summary.
  if (wanted.length > 5) {
    await sendPushForEvent("lowStock", { title: `${wanted.length} items need stock attention`, body: "Open the inventory board to see them.", url: "/notifications", tag: "stock-summary" });
    return;
  }
  for (const alert of wanted) {
    const snap = bySnap.get(alert.variantId);
    if (!snap) continue;
    await sendPushForEvent("lowStock", stockPayload(alert.status, snap), `${alert.variantId}:${alert.status}:${Math.floor(Date.now() / 60_000)}`);
  }
}
