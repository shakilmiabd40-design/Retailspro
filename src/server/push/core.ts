import "server-only";
import { sendNotification, setVapidDetails } from "web-push";
import { query } from "@/server/db";
import { DEFAULT_SETTINGS } from "@/lib/settings/defaults";
import type { NotificationEventKey, NotificationEventPref } from "@/lib/settings/types";
import { pushAllowed, pushServiceName, type PushPayload } from "./rules";

export type { PushPayload } from "./rules";

/** Public key the browser needs to subscribe. Set VAPID_PUBLIC_KEY (or NEXT_PUBLIC_VAPID_PUBLIC_KEY) on Vercel. */
export const pushPublicKey = () => process.env.VAPID_PUBLIC_KEY || process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY || "";

let configured: boolean | null = null;
export function pushConfigured(): boolean {
  if (configured !== null) return configured;
  const publicKey = pushPublicKey();
  const privateKey = process.env.VAPID_PRIVATE_KEY || "";
  if (!publicKey || !privateKey) return (configured = false);
  try {
    setVapidDetails(process.env.VAPID_SUBJECT || process.env.NEXT_PUBLIC_APP_URL || "mailto:admin@example.com", publicKey, privateKey);
    return (configured = true);
  } catch (err) {
    console.error("[push] VAPID keys are invalid", err);
    return (configured = false);
  }
}

let tables: Promise<void> | null = null;
/** Creates the push tables on first use, so no manual database step is needed (db/schema.sql has the same SQL). */
export function ensurePushTables(): Promise<void> {
  tables ??= (async () => {
    await query(`create table if not exists app_push_subscriptions (
      id           bigserial primary key,
      user_id      text not null references app_users (id) on delete cascade,
      endpoint     text not null unique,
      p256dh       text not null,
      auth         text not null,
      user_agent   text not null default '',
      created_at   timestamptz not null default now(),
      last_sent_at timestamptz
    )`);
    await query("create index if not exists app_push_subscriptions_user_idx on app_push_subscriptions (user_id)");
    await query(`create table if not exists app_push_stock_state (
      variant_id text primary key,
      status     text not null,
      updated_at timestamptz not null default now()
    )`);
  })().catch((err) => {
    tables = null;
    throw err;
  });
  return tables;
}

export interface BrowserSubscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export async function saveSubscription(userId: string, sub: BrowserSubscription, userAgent: string): Promise<void> {
  await ensurePushTables();
  await query(
    `insert into app_push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) values ($1, $2, $3, $4, $5)
     on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent`,
    [userId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, userAgent.slice(0, 300)]
  );
}

export async function removeSubscription(userId: string, endpoint: string): Promise<void> {
  await ensurePushTables();
  await query("delete from app_push_subscriptions where user_id = $1 and endpoint = $2", [userId, endpoint]);
}

export async function countSubscriptions(userId: string): Promise<number> {
  await ensurePushTables();
  const { rows } = await query<{ n: string }>("select count(*)::text as n from app_push_subscriptions where user_id = $1", [userId]);
  return Number(rows[0]?.n ?? 0);
}

/** Settings → Notifications for one event, merged over the defaults (older saved settings don't have push / courierUpdate). */
export async function loadEventPref(key: NotificationEventKey): Promise<NotificationEventPref> {
  const { rows } = await query<{ pref: Partial<NotificationEventPref> | null }>("select data->'notifications'->'events'->$1 as pref from app_documents where key = 'settings'", [key]);
  return { ...DEFAULT_SETTINGS.notifications.events[key], ...(rows[0]?.pref ?? {}) };
}

interface SubRow {
  id: string;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface DeviceResult {
  /** Browser vendor's push service, e.g. "Firefox (Mozilla)". */
  service: string;
  ok: boolean;
  status?: number;
  message?: string;
}

async function deliver(rows: SubRow[], payload: PushPayload): Promise<DeviceResult[]> {
  if (!rows.length) return [];
  const body = JSON.stringify(payload);
  return Promise.all(
    rows.map(async (r): Promise<DeviceResult> => {
      const service = pushServiceName(r.endpoint);
      try {
        await sendNotification({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, body, { TTL: 60 * 60 * 6, urgency: "high" });
        await query("update app_push_subscriptions set last_sent_at = now() where id = $1", [r.id]);
        return { service, ok: true };
      } catch (err) {
        const e = err as { statusCode?: number; body?: string; message?: string };
        const status = e.statusCode;
        // 404 / 410: the phone removed the subscription (app uninstalled, notifications blocked). Forget it.
        if (status === 404 || status === 410) await query("delete from app_push_subscriptions where id = $1", [r.id]);
        const message = (e.body || e.message || "send failed").toString().slice(0, 200);
        console.warn(`[push] send to ${service} failed`, status ?? "", message);
        return { service, ok: false, status, message };
      }
    })
  );
}

export async function listDevices(userId: string): Promise<{ service: string; createdAt: string; lastSentAt: string | null }[]> {
  await ensurePushTables();
  const { rows } = await query<{ endpoint: string; created_at: string; last_sent_at: string | null }>(
    "select endpoint, created_at, last_sent_at from app_push_subscriptions where user_id = $1 order by created_at",
    [userId]
  );
  return rows.map((r) => ({ service: pushServiceName(r.endpoint), createdAt: r.created_at, lastSentAt: r.last_sent_at }));
}

/** Send to every device of the users in the roles selected under Settings → Notifications for this event. */
export async function sendPushForEvent(key: NotificationEventKey, payload: PushPayload, dedupeId?: string): Promise<number> {
  if (!pushConfigured()) return 0;
  const pref = await loadEventPref(key);
  if (!pushAllowed(pref)) return 0;
  await ensurePushTables();
  if (dedupeId) {
    const claim = await query("insert into app_sent_notification_emails (notification_id) values ($1) on conflict do nothing returning notification_id", [`push:${key}:${dedupeId}`]);
    if (!claim.rows.length) return 0; // already pushed (sync retry, two tabs…)
  }
  const { rows } = await query<SubRow>(
    `select s.id::text as id, s.endpoint, s.p256dh, s.auth
       from app_push_subscriptions s join app_users u on u.id = s.user_id
      where u.status = 'active' and u.role_id = any($1::text[])`,
    [pref.roleIds]
  );
  return (await deliver(rows, payload)).filter((r) => r.ok).length;
}

/** Test button: send to the signed-in user's own devices only, ignoring Settings. */
export async function sendPushToUser(userId: string, payload: PushPayload): Promise<DeviceResult[]> {
  if (!pushConfigured()) return [];
  await ensurePushTables();
  const { rows } = await query<SubRow>("select id::text as id, endpoint, p256dh, auth from app_push_subscriptions where user_id = $1", [userId]);
  return deliver(rows, payload);
}
