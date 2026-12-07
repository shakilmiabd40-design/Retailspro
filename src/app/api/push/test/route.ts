import { requireAuth } from "@/server/auth";
import { ApiError, json, route } from "@/server/http";
import { pushConfigured, sendPushToUser } from "@/server/push/core";

export const dynamic = "force-dynamic";

/** POST /api/push/test — sends a test notification to the signed-in user's own devices. */
export const POST = route(async (req) => {
  const auth = await requireAuth(req);
  if (!pushConfigured()) throw new ApiError(503, "push_not_configured", "Push notifications are not set up on the server yet (VAPID keys are missing).");
  const results = await sendPushToUser(auth.user.id, { title: "RetailsPro test", body: "Phone notifications are working.", url: "/", tag: "push-test" });
  return json({ sent: results.filter((r) => r.ok).length, results });
});
