import assert from "node:assert/strict";
import test from "node:test";
import { runtime } from "@/lib/settings/runtime";
import { canCancelOrder, NEXT_STATUSES, ORDER_STATUS_LABELS, stockEffectFor } from "./utils";
import type { Order, OrderStatus } from "./types";

test("the order flow is pending → confirmed → processing → in transit, with nothing skipped", () => {
  assert.deepEqual(NEXT_STATUSES.pending, ["confirmed"]);
  assert.deepEqual(NEXT_STATUSES.confirmed, ["processing"]);
  assert.deepEqual(NEXT_STATUSES.processing, ["in_transit"]);
  assert.deepEqual(NEXT_STATUSES.in_transit, ["delivered", "partial_delivered", "refuse_return"]);
  assert.equal(ORDER_STATUS_LABELS.confirmed, "Confirmed");
});

test("Confirmed holds stock like Pending and Processing do", () => {
  const base = { returnInfo: { returnReceived: false } } as Pick<Order, "returnInfo">;
  for (const status of ["pending", "confirmed", "processing", "in_transit"] as OrderStatus[]) {
    assert.equal(stockEffectFor({ ...base, status }), "reserved", status);
  }
});

test("cancel is allowed up to Processing, never once the parcel is with the courier", () => {
  const saved = runtime.cancelAllowed;
  try {
    runtime.cancelAllowed = ["pending", "confirmed", "processing"];
    for (const status of ["pending", "confirmed", "processing"] as OrderStatus[]) assert.equal(canCancelOrder(status), true, status);
    for (const status of ["in_transit", "delivered", "partial_delivered", "refuse_return", "cancelled"] as OrderStatus[]) assert.equal(canCancelOrder(status), false, status);

    // Settings saved before "Confirmed" existed: Confirmed follows Pending.
    runtime.cancelAllowed = ["pending", "processing"];
    assert.equal(canCancelOrder("confirmed"), true);
    runtime.cancelAllowed = ["processing"];
    assert.equal(canCancelOrder("confirmed"), false);
  } finally {
    runtime.cancelAllowed = saved;
  }
});
