// Run with:  npm run test:webhooks
// The webhook signature is the only thing standing between a public endpoint and a forged "order paid"
// call, so these pin the exact scheme from docs/API.md and prove a receiver's verification accepts the
// real signature and rejects a tampered one. URL validation (SSRF guard) is covered too — it's pure.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { sign, isEventType, validateWebhookUrl, orderEvents, EVENT_TYPES } from "./webhooks";
import { toApiOrder, toWebsiteOrder } from "./serialize";
import type { Order } from "@/lib/orders/types";

/** NODE_ENV is typed read-only, but the SSRF guard branches on it, so tests need to flip it. */
const withNodeEnv = (value: string, fn: () => void) => {
  const env = process.env as unknown as { NODE_ENV?: string };
  const prev = env.NODE_ENV;
  env.NODE_ENV = value;
  try {
    fn();
  } finally {
    env.NODE_ENV = prev;
  }
};

test("sign produces the documented sha256=HMAC(timestamp.body)", () => {
  const secret = "whsec_test";
  const ts = "1790244005";
  const body = JSON.stringify({ id: "evt_1", type: "order.created" });
  const expected = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
  assert.equal(sign(secret, ts, body), expected);
  assert.match(sign(secret, ts, body), /^sha256=[0-9a-f]{64}$/);
});

test("the signature changes with the secret, timestamp or body (tampering is detectable)", () => {
  const body = '{"a":1}';
  const base = sign("s", "1", body);
  assert.notEqual(base, sign("s2", "1", body));
  assert.notEqual(base, sign("s", "2", body));
  assert.notEqual(base, sign("s", "1", '{"a":2}'));
});

test("a receiver's constant-time verification accepts the real signature and rejects a forged one", () => {
  const secret = "whsec_test";
  const ts = "1790244005";
  const body = '{"x":1}';
  const sig = sign(secret, ts, body);
  const verify = (candidate: string) => {
    const expected = "sha256=" + crypto.createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");
    const a = Buffer.from(candidate);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  };
  assert.equal(verify(sig), true);
  assert.equal(verify(sign("wrong-secret", ts, body)), false);
  assert.equal(verify("sha256=" + "0".repeat(64)), false);
});

test("isEventType accepts every documented event and rejects anything else", () => {
  for (const t of EVENT_TYPES) assert.equal(isEventType(t), true);
  assert.equal(isEventType("order.deleted"), false);
  assert.equal(isEventType(""), false);
  assert.equal(isEventType(123), false);
});

/** Minimal order object: toApiOrder only reads these fields. */
const order = (overrides: Partial<Order>): Order =>
  ({
    id: "ord_1",
    orderNumber: "ORD-1001",
    status: "pending",
    customerName: "Rahim",
    phone: "01712345678",
    address: "Dhaka",
    items: [{ id: "line_1", productId: "p_1", productName: "Shoe", variantId: "v_1", color: "Black", size: "42", sku: "SH-1", price: 1000, qty: 1, discount: 0 }],
    deliveryCharge: 60,
    courier: { company: "", trackingId: "", forwardCost: 0, returnCost: 0, otherCost: 0 },
    delivery: { customerPaid: 0 },
    returnInfo: { returnRequired: false, returnReceived: false },
    cancellation: {},
    activity: [],
    createdAt: "2026-09-01T00:00:00.000Z",
    updatedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  }) as Order;

test("order webhooks keep terminal statuses unchanged (cancelled, partial_delivered, refuse_return)", () => {
  for (const status of ["cancelled", "partial_delivered", "refuse_return"] as const) {
    const events = orderEvents(order({ status: "pending" }), order({ status }));
    assert.equal(events.length, 1);
    assert.equal(events[0].type, "order.status_changed");
    assert.equal(events[0].data.previous_status, "pending");
    assert.equal((events[0].data.order as { status: string }).status, status);
  }
});

test("webhooks map only RetailsPro processing → confirm for the website", () => {
  const toProcessing = orderEvents(order({ status: "pending" }), order({ status: "processing" }));
  assert.equal(toProcessing.length, 1);
  assert.equal(toProcessing[0].type, "order.status_changed");
  assert.equal(toProcessing[0].data.previous_status, "pending"); // internal value, for staff tracing
  assert.equal((toProcessing[0].data.order as { status: string }).status, "confirm");
  assert.equal(toProcessing[0].data.website_status, "confirm"); // kept for integrations already reading it

  // Dispatch keeps its own name on the website: confirm → in_transit.
  const toInTransit = orderEvents(order({ status: "processing" }), order({ status: "in_transit" }));
  assert.equal(toInTransit.length, 1);
  assert.equal(toInTransit[0].data.previous_status, "processing");
  assert.equal((toInTransit[0].data.order as { status: string }).status, "in_transit");
  assert.equal("website_status" in toInTransit[0].data, false);

  // Every other transition keeps its status unchanged.
  for (const [from, to] of [["pending", "cancelled"], ["in_transit", "delivered"], ["processing", "partial_delivered"]] as const) {
    const other = orderEvents(order({ status: from }), order({ status: to }));
    assert.equal((other[0].data.order as { status: string }).status, to, `${from} → ${to}`);
    assert.equal("website_status" in other[0].data, false, `${from} → ${to}`);
  }
});

test("internal statuses stay internal; REST and webhook payloads translate only processing", () => {
  const processing = order({ status: "processing" });
  const inTransit = order({ status: "in_transit" });
  assert.equal(processing.status, "processing");
  assert.equal(inTransit.status, "in_transit");
  assert.equal(toApiOrder(processing).status, "processing"); // server-only shape, never sent to the website
  assert.equal(toApiOrder(inTransit).status, "in_transit");

  // Every outward REST/webhook order payload uses the website's name for that one stage.
  assert.equal(toWebsiteOrder(processing).status, "confirm");
  assert.equal(toWebsiteOrder(inTransit).status, "in_transit");
  assert.equal(toWebsiteOrder(order({ status: "pending" })).status, "pending");

  // New orders use the same mapping, so every outward order payload is consistent.
  const created = orderEvents(undefined, processing);
  assert.equal(created[0].type, "order.created");
  assert.equal((created[0].data.order as { status: string }).status, "confirm");
});

test("in production validateWebhookUrl requires https and a public address", () => {
  withNodeEnv("production", () => {
    assert.equal(validateWebhookUrl("https://example.com/hook").protocol, "https:");
    assert.throws(() => validateWebhookUrl("http://example.com/hook"), /https/);
    assert.throws(() => validateWebhookUrl("https://127.0.0.1/hook"), /public address/);
    assert.throws(() => validateWebhookUrl("https://10.0.0.5/hook"), /public address/);
    assert.throws(() => validateWebhookUrl("https://192.168.1.1/hook"), /public address/);
    assert.throws(() => validateWebhookUrl("https://user:pass@example.com/hook"), /credentials/);
    assert.throws(() => validateWebhookUrl("not a url"), /valid URL/);
  });
});

test("while developing, http and localhost targets are allowed", () => {
  withNodeEnv("test", () => {
    assert.equal(validateWebhookUrl("http://localhost:3000/hook").protocol, "http:");
    assert.equal(validateWebhookUrl("https://example.com/hook").protocol, "https:");
  });
});
