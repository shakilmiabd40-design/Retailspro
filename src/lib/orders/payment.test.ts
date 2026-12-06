import { test } from "node:test";
import assert from "node:assert/strict";
import { collectedAmount, customerPayment, defaultExchangeCredit } from "./utils";
import type { Order } from "./types";

function order(over: Partial<Order> = {}): Order {
  return {
    id: "o1",
    orderNumber: "ORD-100",
    status: "pending",
    customerName: "Rahim Ahmed",
    phone: "01712000000",
    address: "House 12, Road 4",
    items: [
      { id: "i1", productId: "p1", productName: "Shoe A", variantId: "v1", color: "Black", size: "40", sku: "NK-40-BLK", price: 1000, qty: 1, discount: 0 },
      { id: "i2", productId: "p2", productName: "Shoe B", variantId: "v2", color: "White", size: "41", sku: "AD-41-WHT", price: 500, qty: 1, discount: 0 },
    ],
    deliveryCharge: 100,
    courier: { company: "", trackingId: "", forwardCost: 0, returnCost: 0, otherCost: 0 },
    delivery: { customerPaid: 0 },
    returnInfo: { returnRequired: false, returnReceived: false },
    cancellation: {},
    activity: [],
    createdAt: "2026-01-01",
    updatedAt: "2026-01-01",
    ...over,
  } as Order;
}

test("customerPayment reports unpaid, partial and full payment from the recorded amount", () => {
  // Expected COD = 1000 + 500 items + 100 delivery charge.
  assert.deepEqual(customerPayment(order({ delivery: { customerPaid: 0 } })), { expected: 1600, paid: 0, due: 1600, state: "unpaid" });
  assert.deepEqual(customerPayment(order({ delivery: { customerPaid: 600 } })), { expected: 1600, paid: 600, due: 1000, state: "partial" });
  assert.deepEqual(customerPayment(order({ delivery: { customerPaid: 1600 } })), { expected: 1600, paid: 1600, due: 0, state: "paid" });
});

test("customerPayment can show an advance before delivery and never reports a negative due", () => {
  assert.deepEqual(customerPayment(order({ status: "in_transit", delivery: { customerPaid: 500 } })), { expected: 1600, paid: 500, due: 1100, state: "partial" });
  assert.deepEqual(customerPayment(order({ status: "delivered", delivery: { customerPaid: 2000 } })), { expected: 1600, paid: 2000, due: 0, state: "paid" });
});

test("customerPayment is display-only: collectedAmount keeps its delivered-zero fallback", () => {
  const deliveredUnrecorded = order({ status: "delivered", delivery: { customerPaid: 0 } });
  assert.equal(customerPayment(deliveredUnrecorded).paid, 0);
  assert.equal(collectedAmount(deliveredUnrecorded), 1600);
});

// ORD-11801 / ORD-11911: product ৳2,490 + delivery ৳11 was delivered and settled, then ORD-11911 exchanged the goods.
function exchangedOriginal(over: Partial<Order> = {}): Order {
  return order({
    status: "delivered",
    items: [{ id: "i1", productId: "p1", productName: "Shoe", variantId: "v1", color: "Black", size: "40", sku: "S-40", price: 2490, qty: 1, discount: 0 }],
    deliveryCharge: 11,
    exchangedTo: [{ orderId: "o2", orderNumber: "ORD-11911" }],
    exchangeMoved: 2490,
    ...over,
  });
}

test("an original order whose exchange parcel was delivered bills and has paid only its delivery charge", () => {
  const expected = { expected: 11, paid: 11, due: 0, state: "paid" };
  assert.deepEqual(customerPayment(exchangedOriginal({ delivery: { customerPaid: 0 } })), expected); // payment never recorded
  assert.deepEqual(customerPayment(exchangedOriginal({ delivery: { customerPaid: 2501 } })), expected); // full COD recorded
});

test("the exchange display never changes what the courier collected (settlement and reports keep their formulas)", () => {
  assert.equal(collectedAmount(exchangedOriginal({ delivery: { customerPaid: 0 } })), 2501);
  assert.equal(collectedAmount(exchangedOriginal({ delivery: { customerPaid: 2501 } })), 2501);
});

test("before the exchange parcel is delivered the original order keeps its full amounts", () => {
  const before = exchangedOriginal({ exchangeMoved: undefined, delivery: { customerPaid: 0 } });
  assert.deepEqual(customerPayment(before), { expected: 2501, paid: 0, due: 2501, state: "unpaid" });
});

test("a delivery charge that was only partly paid stays partial after the exchange", () => {
  assert.deepEqual(customerPayment(exchangedOriginal({ delivery: { customerPaid: 5 } })), { expected: 11, paid: 5, due: 6, state: "partial" });
});

test("default exchange credit = what the customer paid minus the courier delivery charge (৳2,501 − ৳155 = ৳2,346)", () => {
  const base = exchangedOriginal({ exchangedTo: undefined, exchangeMoved: undefined });
  const withCourier = (forwardCost: number, customerPaid: number) =>
    ({ ...base, courier: { ...base.courier, forwardCost }, delivery: { customerPaid } }) as Order;

  assert.equal(defaultExchangeCredit(withCourier(155, 2501)), 2346);
  assert.equal(defaultExchangeCredit(withCourier(155, 0)), 2346); // payment never recorded: delivered counts as collected in full
  assert.equal(defaultExchangeCredit(withCourier(0, 2501)), 2490); // courier cost not known yet: capped at the goods' value
  assert.equal(defaultExchangeCredit(withCourier(5, 2501)), 2490); // the shop never keeps less than the goods are worth
  assert.equal(defaultExchangeCredit(withCourier(5000, 2501)), 0); // never negative
});

test("with ৳2,346 moved, the original keeps its ৳155 delivery charge: it bills and has paid ৳155", () => {
  assert.deepEqual(customerPayment(exchangedOriginal({ exchangeMoved: 2346, delivery: { customerPaid: 2501 } })), { expected: 155, paid: 155, due: 0, state: "paid" });
  assert.deepEqual(customerPayment(exchangedOriginal({ exchangeMoved: 2346, delivery: { customerPaid: 0 } })), { expected: 155, paid: 155, due: 0, state: "paid" });
});
