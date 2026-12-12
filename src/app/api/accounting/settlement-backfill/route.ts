import "server-only";
import { tx } from "@/server/db";
import { json, readJson, route, str } from "@/server/http";
import { requireAuth } from "@/server/auth";
import { backfillSettlements, settlementBackfillStatus } from "@/server/accounting/settlement-backfill";

export const dynamic = "force-dynamic";

/** GET — how many courier payouts are not in the accounts yet. */
export const GET = route(async (req) => {
  await requireAuth(req, { superAdmin: true });
  return tx(async (client) => json(await settlementBackfillStatus(client)));
});

/** POST { accountCode } — book the missing payouts into the chosen cash / bank / bKash account. */
export const POST = route(async (req) => {
  const auth = await requireAuth(req, { superAdmin: true });
  const body = await readJson(req);
  return tx(async (client) => json(await backfillSettlements(client, auth.user.id, str(body.accountCode, 10))));
});
