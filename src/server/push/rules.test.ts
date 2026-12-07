import assert from "node:assert/strict";
import test from "node:test";
import { courierPayload, newOrderPayload, pushAllowed, pushServiceName, stockPayload, stockPushCandidates } from "./rules";
import { parseSubscription } from "./subscription";

test("push needs the event on, Phone push ticked and at least one role selected", () => {
  assert.equal(pushAllowed({ enabled: true, push: true, roleIds: ["role-manager"] }), true);
  assert.equal(pushAllowed({ enabled: false, push: true, roleIds: ["role-manager"] }), false);
  assert.equal(pushAllowed({ enabled: true, push: false, roleIds: ["role-manager"] }), false);
  assert.equal(pushAllowed({ enabled: true, push: true, roleIds: [] }), false);
  assert.equal(pushAllowed({ enabled: true, push: undefined as unknown as boolean, roleIds: ["role-manager"] }), false); // settings saved before the channel existed
  assert.equal(pushAllowed(null), false);
});

test("new order notification names the order, customer, item count and COD", () => {
  const p = newOrderPayload({ id: "abc 1", orderNumber: "ORD-11930", customerName: "Tamim", items: [{ qty: 2 }, { qty: 1 }] as never }, 2501);
  assert.equal(p.title, "New order ORD-11930");
  assert.equal(p.body, "Tamim · 3 items · ৳2,501");
  assert.equal(p.url, "/orders/abc%201");
  assert.equal(newOrderPayload({ id: "x", orderNumber: "O", customerName: "A", items: [{ qty: 1 }] as never }, 10).body, "A · 1 item · ৳10");
});

test("courier push covers delivered, partly delivered and returned, and nothing else", () => {
  const order = { id: "o1", orderNumber: "ORD-1", customerName: "Rahim" };
  assert.equal(courierPayload(order, "delivered", 2501)?.title, "Parcel delivered: ORD-1");
  assert.equal(courierPayload(order, "delivered", 2501)?.body, "Rahim · ৳2,501 collected");
  assert.equal(courierPayload(order, "partial_delivered", 80)?.title, "Parcel partly delivered: ORD-1");
  assert.equal(courierPayload(order, "refuse_return", 0)?.body, "Rahim");
  assert.equal(courierPayload(order, "in_transit"), null);
  assert.equal(courierPayload(order, "processing"), null);
});

test("stock push fires only when a variant gets worse; the first run only records", () => {
  const first = stockPushCandidates(new Map(), [{ variantId: "v1", status: "critical" }, { variantId: "v2", status: "on_target" }]);
  assert.deepEqual(first.alerts, []); // nothing known yet: no flood
  assert.deepEqual([...first.next], [["v1", "critical"], ["v2", "on_target"]]);

  const prev = new Map([["v1", "critical"], ["v2", "on_target"], ["v3", "replenish"], ["v4", "out_of_stock"], ["v5", "monitor"]]);
  const { alerts } = stockPushCandidates(prev, [
    { variantId: "v1", status: "critical" }, // unchanged
    { variantId: "v2", status: "replenish" }, // dropped into a low status: alert
    { variantId: "v3", status: "out_of_stock" }, // got worse: alert
    { variantId: "v4", status: "critical" }, // improving: quiet
    { variantId: "v5", status: "monitor" },
    { variantId: "v6", status: "critical" }, // brand new variant: record only
  ]);
  assert.deepEqual(alerts.map((a) => [a.variantId, a.status]), [["v2", "replenish"], ["v3", "out_of_stock"]]);
});

test("stock notification text", () => {
  const p = stockPayload("out_of_stock", { productName: "Runner", sku: "RUN-40", color: "Black", size: "40", available: 0 });
  assert.equal(p.title, "Out of stock: Runner");
  assert.equal(p.body, "Black / 40 · RUN-40 · 0 left");
});

test("only a well-formed https push subscription is accepted", () => {
  const ok = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "BKey", auth: "authKey" } };
  assert.deepEqual(parseSubscription(ok), ok);
  assert.equal(parseSubscription({ ...ok, endpoint: "http://example.com/x" }), null);
  assert.equal(parseSubscription({ ...ok, endpoint: "not a url" }), null);
  assert.equal(parseSubscription({ endpoint: ok.endpoint }), null);
  assert.equal(parseSubscription({ endpoint: ok.endpoint, keys: { p256dh: "", auth: "a" } }), null);
  assert.equal(parseSubscription(null), null);
  assert.equal(parseSubscription("x"), null);
});

test("push endpoints are named by browser vendor for diagnostics", () => {
  assert.equal(pushServiceName("https://updates.push.services.mozilla.com/wpush/v2/abc"), "Firefox (Mozilla)");
  assert.equal(pushServiceName("https://web.push.apple.com/QAb"), "Safari / iPhone (Apple)");
  assert.equal(pushServiceName("https://fcm.googleapis.com/fcm/send/abc"), "Chrome / Android (Google)");
  assert.equal(pushServiceName("https://wns2-par02p.notify.windows.com/w/?token=x"), "Edge (Microsoft)");
  assert.equal(pushServiceName("https://example.org/push"), "example.org");
  assert.equal(pushServiceName("garbage"), "unknown");
});
