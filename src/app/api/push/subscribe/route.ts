import { requireAuth } from "@/server/auth";
import { ApiError, json, readJson, route, str } from "@/server/http";
import { countSubscriptions, listDevices, pushConfigured, pushPublicKey, removeSubscription, saveSubscription } from "@/server/push/core";
import { parseSubscription } from "@/server/push/subscription";

export const dynamic = "force-dynamic";

/** GET /api/push/subscribe — is push set up on the server, and how many devices has this user switched on? */
export const GET = route(async (req) => {
  const auth = await requireAuth(req, { passive: true });
  return json({ configured: pushConfigured(), publicKey: pushConfigured() ? pushPublicKey() : "", devices: await countSubscriptions(auth.user.id), deviceList: await listDevices(auth.user.id) });
});

/** POST /api/push/subscribe — register this phone / browser for the signed-in user. */
export const POST = route(async (req) => {
  const auth = await requireAuth(req);
  if (!pushConfigured()) throw new ApiError(503, "push_not_configured", "Push notifications are not set up on the server yet (VAPID keys are missing).");
  const body = await readJson(req);
  const sub = parseSubscription(body.subscription);
  if (!sub) throw new ApiError(400, "invalid", "That isn't a valid push subscription.");
  await saveSubscription(auth.user.id, sub, str(req.headers.get("user-agent"), 300));
  return json({ ok: true, devices: await countSubscriptions(auth.user.id) });
});

/** DELETE /api/push/subscribe — switch this device off. */
export const DELETE = route(async (req) => {
  const auth = await requireAuth(req);
  const body = await readJson(req);
  const endpoint = str(body.endpoint, 1000);
  if (endpoint) await removeSubscription(auth.user.id, endpoint);
  return json({ ok: true, devices: await countSubscriptions(auth.user.id) });
});
