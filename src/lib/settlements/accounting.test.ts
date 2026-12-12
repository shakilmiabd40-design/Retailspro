import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_PAYOUT_ACCOUNT, payoutAccountCode, payoutJournalId, payoutLines, payoutNarration, payoutsToPost, payoutSourceId } from "./accounting";
import type { CourierPayout } from "./types";

const payout = (over: Partial<CourierPayout> = {}): CourierPayout => ({
  id: "p1", payoutNumber: "PAY-1001", courier: "Steadfast", amount: 12500, paidDate: "2026-12-05", allocations: [{ orderId: "o1", amount: 12500 }], createdAt: "2026-12-05T10:00:00Z", ...over,
});

test("a new payout is booked, deleted payouts are reversed, saved payouts are left alone", () => {
  const old = payout({ id: "old", payoutNumber: "PAY-1000" });
  const fresh = payout();
  const { post, reverse } = payoutsToPost({ payouts: [old] }, { payouts: [fresh, old] });
  assert.deepEqual(post.map((p) => p.id), ["p1"]);
  assert.deepEqual(reverse, []);

  const deleted = payoutsToPost({ payouts: [old, fresh] }, { payouts: [fresh] });
  assert.deepEqual(deleted.post, []);
  assert.deepEqual(deleted.reverse.map((p) => p.id), ["old"]);

  assert.deepEqual(payoutsToPost({ payouts: [old] }, { payouts: [old] }), { post: [], reverse: [] }); // any other save changes nothing
  assert.deepEqual(payoutsToPost(undefined, { payouts: [payout({ amount: 0 })] }).post, []); // nothing received, nothing to book
  assert.deepEqual(payoutsToPost(undefined, undefined), { post: [], reverse: [] });
});

test("the payout journal puts the money in the chosen account and closes what the courier owed", () => {
  const lines = payoutLines(payout({ amount: 12500 }));
  assert.deepEqual(lines, [{ code: "1030", debit: 12500, credit: 0 }, { code: "1100", debit: 0, credit: 12500 }]); // bKash is the default
  assert.equal(lines.reduce((s, l) => s + l.debit, 0), lines.reduce((s, l) => s + l.credit, 0));

  assert.equal(payoutLines(payout({ accountCode: "1020" }))[0].code, "1020"); // bank
  assert.equal(payoutLines(payout({ accountCode: "1010" }))[0].code, "1010"); // cash
});

test("an unknown or missing account falls back to bKash instead of failing the save", () => {
  assert.equal(payoutAccountCode(undefined), DEFAULT_PAYOUT_ACCOUNT);
  assert.equal(payoutAccountCode("9999"), DEFAULT_PAYOUT_ACCOUNT);
  assert.equal(payoutAccountCode("1100"), DEFAULT_PAYOUT_ACCOUNT); // receivable is not somewhere money arrives
});

test("journal ids and narration identify the payout", () => {
  const p = payout({ reference: "bKash TX9A" });
  assert.equal(payoutJournalId(p), "AUTO-PAYOUT-PAY-1001");
  assert.equal(payoutSourceId(p), "payout:p1");
  assert.equal(payoutNarration(p), "Courier settlement PAY-1001 · Steadfast · bKash TX9A");
  assert.equal(payoutNarration(payout()), "Courier settlement PAY-1001 · Steadfast");
});
