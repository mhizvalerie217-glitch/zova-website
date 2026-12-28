"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateRefundAllocation } = require("../lib/refund-allocation");
const preview = require("../handlers/admin-refund-preview");

test("creative responsibility allocates 60% of the refund to the creative", () => {
  assert.deepEqual(calculateRefundAllocation(10_000_000, 2_000_000, "creative"), {
    manualSettlementRequired: false, commissionKobo: 1_500_000,
    zovaRefundShareKobo: 800_000, creativeRefundShareKobo: 1_200_000,
    zovaRemainingKobo: 700_000, creativeRemainingKobo: 7_300_000,
  });
});

test("ZOVA responsibility reverses the refund shares", () => {
  const result = calculateRefundAllocation(10_000_000, 2_000_000, "zova");
  assert.equal(result.zovaRemainingKobo, 300_000);
  assert.equal(result.creativeRemainingKobo, 7_700_000);
});

test("refund shares round to the nearest kobo and preserve the total", () => {
  const result = calculateRefundAllocation(10_001, 3, "creative");
  assert.equal(result.commissionKobo, 1500);
  assert.equal(result.zovaRefundShareKobo, 1);
  assert.equal(result.creativeRefundShareKobo, 2);
  assert.equal(result.zovaRemainingKobo + result.creativeRemainingKobo + 3, 10_001);
});

test("refunds exceeding one party's earnings require manual settlement", () => {
  assert.deepEqual(calculateRefundAllocation(10_000_000, 4_000_000, "creative"), { manualSettlementRequired: true });
  assert.throws(() => calculateRefundAllocation(10_000_000, 10_000_000, "creative"));
  assert.throws(() => calculateRefundAllocation(10_000_000, 1, "unknown"));
});

test("creative sessions cannot access the admin refund preview", async () => {
  const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
  const oldAppUrl = process.env.APP_URL;
  process.env.APP_URL = "https://zova.example";
  try {
    await preview({ method: "POST", headers: { origin: "https://zova.example", cookie: "zova_creative_access=token" }, body: {} }, res);
    assert.equal(res.statusCode, 401);
  } finally {
    if (oldAppUrl === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = oldAppUrl;
  }
});

test("admin preview uses verified booking payments and rejects existing refunds", async () => {
  const previous = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, {
    APP_URL: "https://zova.example", SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "anon", SUPABASE_SERVICE_ROLE_KEY: "service", ADMIN_EMAIL: "admin@example.test",
  });
  let paymentStatus = "verified";
  global.fetch = async (target) => {
    const url = String(target);
    if (url.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "admin", email: "admin@example.test" }));
    if (url.includes("consume_rate_limit")) return new Response("true");
    if (url.includes("/bookings?")) return new Response(JSON.stringify([{ price_total_naira: 100000, payment_status: "paid" }]));
    if (url.includes("/payments?")) return new Response(JSON.stringify([{ amount_kobo: 10000000, status: paymentStatus }]));
    throw new Error(`Unexpected request: ${url}`);
  };
  const request = {
    method: "POST", headers: { origin: "https://zova.example", cookie: "zova_admin_access=token" },
    body: { bookingId: "11111111-1111-4111-8111-111111111111", refundKobo: 2000000, responsible: "creative" },
  };
  try {
    const ok = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await preview(request, ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.body.creativeRemainingKobo, 7300000);
    paymentStatus = "refund_pending";
    const blocked = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await preview(request, blocked);
    assert.equal(blocked.statusCode, 409);
  } finally { global.fetch = previous; process.env = oldEnv; }
});
