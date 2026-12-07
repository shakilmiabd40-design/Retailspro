import { after } from "next/server";
import { query } from "@/server/db";
import { apiRoute, encodeCursor, ok, pageParams, parseSince, readBody } from "@/server/publicapi/http";
import { authenticateApiKey } from "@/server/publicapi/apikeys";
import { createApiOrder, logSyncFailure, normalizeBdPhone, parseCreateOrder } from "@/server/publicapi/orders";
import { internalOrderStatuses, toWebsiteOrder } from "@/server/publicapi/serialize";
import { deliverDue } from "@/server/publicapi/webhooks";
import { sendNewOrderNotificationEmail } from "@/server/order-notification-email";
import { checkLowStockPush, pushNewOrder } from "@/server/push/events";
import type { Order } from "@/lib/orders/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/v1/orders — the orders THIS key created.
 *   ?status=  &external_id=  &phone=  &updated_since=  &limit=1..100  &cursor=
 */
export const GET = apiRoute(async (req) => {
  const key = await authenticateApiKey(req, "orders:read");
  const sp = req.nextUrl.searchParams;
  const { limit, cursor } = pageParams(req);
  const since = parseSince(req);

  const params: unknown[] = [key.name];
  const where = ["collection = 'orders'", "data->>'channel' = $1"];
  const add = (sql: string, v: unknown) => {
    params.push(v);
    where.push(sql.replace("?", `$${params.length}`));
  };
  if (cursor) add("seq < ?::bigint", cursor);
  if (since) add("updated_at >= ?::timestamptz", since);
  const status = sp.get("status");
  // Accept the website's status names (`confirmed`, `shipped`, `returned`) as well as RetailsPro's internal ones.
  if (status) add("data->>'status' = any(?::text[])", internalOrderStatuses(status));
  const ext = sp.get("external_id");
  if (ext) add("data->>'externalId' = ?", ext.slice(0, 100));
  const phone = sp.get("phone");
  if (phone) add("data->>'phone' = ?", normalizeBdPhone(phone) ?? phone.slice(0, 30));

  params.push(limit + 1);
  const { rows } = await query<{ seq: string; data: Order }>(`select seq::text, data from app_records where ${where.join(" and ")} order by seq desc limit $${params.length}`, params);
  const page = rows.slice(0, limit);
  return ok(page.map((r) => toWebsiteOrder(r.data)), { has_more: rows.length > limit, next_cursor: rows.length > limit ? encodeCursor(page[page.length - 1].seq) : null });
});

/**
 * POST /api/v1/orders — place an order (cash on delivery). Reserves stock, exactly like a staff-created order.
 * Sending the same external_id again returns the original order instead of creating a duplicate.
 */
export const POST = apiRoute(async (req) => {
  const key = await authenticateApiKey(req, "orders:write");
  const raw = await readBody(req);
  try {
    const input = parseCreateOrder(raw);
    const { order, duplicate } = await createApiOrder(req, key, input);
    if (!duplicate) {
      after(() => deliverDue().catch((e) => console.error("[webhooks] deliver failed", e)));
      after(() => sendNewOrderNotificationEmail(order).catch((e) => console.error("[notifications] new-order email handler failed", e)));
      after(() => pushNewOrder(order).catch((e) => console.error("[push] new-order push failed", e)));
      after(() => checkLowStockPush().catch((e) => console.error("[push] low-stock check failed", e)));
    }
    return ok(toWebsiteOrder(order), { duplicate }, { status: duplicate ? 200 : 201, headers: duplicate ? { "Idempotent-Replayed": "true" } : undefined });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await logSyncFailure(key, raw, msg);
    throw err;
  }
});
