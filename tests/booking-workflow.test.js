"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const workflow = require("../api/booking-workflow");

const payoutId = "11111111-1111-4111-8111-111111111111";
const transferReference = "zova_payout_11111111111141118111111111111111";
const payout = {
  id: payoutId,
  status: "manual_review",
  paystack_transfer_reference: transferReference,
  paystack_transfer_code: "TRF_test",
  paystack_recipient_code: "RCP_test",
  creative_net_kobo: 8500000,
};

async function retryPayout(transferData, { verifyStatus = 200, payoutRecord = payout } = {}) {
  const previousFetch = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    APP_URL: "https://zova.example",
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "anon",
    SUPABASE_SERVICE_ROLE_KEY: "service",
    ADMIN_EMAIL: "owner@zova.example",
    PAYSTACK_SECRET_KEY: "paystack",
  });
  const calls = [];
  global.fetch = async (target, options = {}) => {
    const url = String(target);
    if (url.includes("consume_rate_limit")) return new Response("true");
    if (url.endsWith("/auth/v1/user")) return new Response(JSON.stringify({ id: "admin-id", email: "owner@zova.example" }));
    if (url.includes("/rest/v1/creative_payouts?")) return new Response(JSON.stringify([payoutRecord]));
    if (url.includes("/transfer/verify/")) return new Response(JSON.stringify({ status: verifyStatus < 400, data: transferData }), { status: verifyStatus });
    if (url.includes("/rest/v1/rpc/")) {
      calls.push({ url, body: JSON.parse(options.body) });
      return new Response("null");
    }
    throw new Error(`Unexpected request: ${url}`);
  };
  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await workflow({
      method: "POST",
      headers: { origin: "https://zova.example", cookie: "zova_admin_access=test" },
      body: { action: "admin_retry_payout", payoutId },
    }, res);
    return { res, calls };
  } finally {
    global.fetch = previousFetch;
    process.env = previousEnv;
  }
}

test("manual payout is re-queued only after Paystack verifies the old transfer failed", async () => {
  const { res, calls } = await retryPayout({
    reference: transferReference, amount: payout.creative_net_kobo, currency: "NGN", status: "failed",
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "eligible");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /admin_retry_payout$/);
});

test("manual payout with an active Paystack transfer is not retried", async () => {
  const { res, calls } = await retryPayout({
    reference: transferReference, amount: payout.creative_net_kobo, currency: "NGN", status: "pending",
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, "pending");
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /record_payout_transfer$/);
});

test("manual payout with mismatched Paystack details remains held", async () => {
  const { res, calls } = await retryPayout({
    reference: transferReference, amount: payout.creative_net_kobo - 1, currency: "NGN", status: "failed",
  });
  assert.equal(res.statusCode, 409);
  assert.equal(calls.length, 0);
});
