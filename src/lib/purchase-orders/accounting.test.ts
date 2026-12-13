import assert from "node:assert/strict";
import test from "node:test";
import { paymentAccountCode, paymentJournalId, paymentNarration, paymentsToPost, paymentSourceId, supplierPaymentLines } from "./accounting";
import { poDue, poPaid, isPoFullyPaid, isPoPartlyPaid } from "./utils";
import type { PoPayment, PurchaseOrder } from "./types";

const payment = (over: Partial<PoPayment> = {}): PoPayment => ({
  id: "pay-1",
  date: "2026-12-01",
  amount: 4050,
  method: "mobile_banking",
  createdAt: "2026-12-01T10:00:00Z",
  ...over,
});

const po = (over: Partial<PurchaseOrder> = {}): PurchaseOrder => ({
  id: "po1",
  poNumber: "PO-3001",
  supplierId: "sup-1",
  status: "approved",
  poDate: "2026-11-01",
  items: [{ id: "i1", productId: "p1", productName: "Shoe", variantId: "v1", color: "Black", size: "42", sku: "SKU", qtyOrdered: 10, qtyReceived: 0, unitCost: 800 }],
  shippingCost: 100,
  discount: 0,
  receivings: [],
  payments: [],
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-11-01T10:00:00.000Z",
  ...over,
});

test("paid and due are computed from the recorded payments", () => {
  const order = po({ payments: [payment({ amount: 4050 })] });
  assert.equal(poPaid(order), 4050);
  assert.equal(poDue(order), 4050); // 10 × 800 + 100 shipping = 8100
  assert.equal(isPoPartlyPaid(order), true);
  assert.equal(isPoFullyPaid(order), false);

  const settled = po({ payments: [payment({ amount: 4000 }), payment({ id: "pay-2", amount: 4100, method: "cash" })] });
  assert.equal(poPaid(settled), 8100);
  assert.equal(poDue(settled), 0);
  assert.equal(isPoFullyPaid(settled), true);

  assert.equal(poPaid(po()), 0); // no payments recorded at all
  assert.equal(poDue(po()), 8100);
  assert.equal(poPaid(po({ payments: undefined })), 0); // older records without the field
});

test("a new payment is booked, a deleted one is reversed, saved ones are left alone", () => {
  const saved = payment({ id: "old" });
  const fresh = payment();
  const added = paymentsToPost({ payments: [saved] }, { payments: [fresh, saved] });
  assert.deepEqual(added.post.map((p) => p.id), ["pay-1"]);
  assert.deepEqual(added.reverse, []);

  const removed = paymentsToPost({ payments: [saved, fresh] }, { payments: [fresh] });
  assert.deepEqual(removed.post, []);
  assert.deepEqual(removed.reverse.map((p) => p.id), ["old"]);

  assert.deepEqual(paymentsToPost({ payments: [saved] }, { payments: [saved] }), { post: [], reverse: [] });
  assert.deepEqual(paymentsToPost(undefined, { payments: [payment({ amount: 0 })] }).post, []);
  assert.deepEqual(paymentsToPost(undefined, undefined), { post: [], reverse: [] });
});

test("the payment journal clears GRNI and takes money from the chosen account", () => {
  const lines = supplierPaymentLines(payment({ amount: 4050 }));
  assert.deepEqual(lines, [
    { code: "2030", debit: 4050, credit: 0 },
    { code: "1030", debit: 0, credit: 4050 }, // bKash
  ]);
  assert.equal(lines.reduce((s, l) => s + l.debit, 0), lines.reduce((s, l) => s + l.credit, 0));

  assert.equal(paymentAccountCode("cash"), "1010");
  assert.equal(paymentAccountCode("bank"), "1020");
  assert.equal(paymentAccountCode("mobile_banking"), "1030");
});

test("journal ids, source ids and narration identify the PO payment", () => {
  const p = payment({ reference: "bKash TX9A" });
  assert.equal(paymentJournalId(p.id), "AUTO-PO-PAY-pay-1");
  assert.equal(paymentSourceId("po1", p.id), "po-payment:po1:pay-1");
  assert.equal(paymentNarration(po(), p), "Supplier payment · PO-3001 · bKash TX9A");
  assert.equal(paymentNarration(po(), payment()), "Supplier payment · PO-3001");
});
