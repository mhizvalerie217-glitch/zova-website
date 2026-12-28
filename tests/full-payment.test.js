"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../api/payments");
const { recordVerifiedPayment } = require("../lib/payments");

const token = "x".repeat(43);
const booking = {
  id: "booking", reference: "ZV-TEST", customer_email: "customer@example.test",
  price_total_naira: 23000, status: "approved", payment_status: "payment_due", payment_model: "full",
};

function response() {
  return { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
}

async function runPayment(body, route) {
  const previousFetch = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://database.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    PAYSTACK_SECRET_KEY: "test-provider-key", APP_URL: "https://zova.example.test",
  });
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes("booking_access_tokens")) return new Response(JSON.stringify([{ booking_id: booking.id, expires_at: "2099-01-01T00:00:00Z", revoked_at: null }]));
    if (target.includes("/bookings?")) return new Response(JSON.stringify([booking]));
    return route(target, options);
  };
  try {
    const res = response();
    await handler({ method: "POST", headers: {}, body: { token, ...body } }, res);
    return res;
  } finally { global.fetch = previousFetch; process.env = previousEnv; }
}

test("full payment initializes Paystack with the complete server-held price", async () => {
  let initialized;
  let savedReference;
  const res = await runPayment({ purpose: "full" }, async (url, options) => {
    if (url.includes("prepare_full_payment")) {
      const request = JSON.parse(options.body);
      savedReference = request.p_reference;
      return new Response(JSON.stringify({ created: true, payment: { reference: savedReference, amount_kobo: 2300000 } }));
    }
    if (url === "https://api.paystack.co/transaction/initialize") {
      initialized = JSON.parse(options.body);
      return new Response(JSON.stringify({ status: true, data: { authorization_url: "https://checkout.paystack.test/payment" } }));
    }
    if (url.includes("/payments?reference=")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected request: ${url}`);
  });
  assert.equal(res.statusCode, 200);
  assert.equal(initialized.amount, 2300000);
  assert.equal(initialized.currency, "NGN");
  assert.equal(initialized.reference, savedReference);
  assert.equal(initialized.metadata.purpose, "full");
});

test("full-payment bookings reject the legacy deposit option", async () => {
  let writes = 0;
  const res = await runPayment({ purpose: "deposit" }, async () => { writes++; throw new Error("Unexpected request"); });
  assert.equal(res.statusCode, 409);
  assert.equal(writes, 0);
});

test("an existing payment link is reused instead of initializing another charge", async () => {
  let providerCalls = 0;
  const res = await runPayment({ purpose: "full" }, async (url) => {
    if (url.includes("prepare_full_payment")) {
      return new Response(JSON.stringify({ created: false, payment: { reference: "existing", authorization_url: "https://checkout.paystack.test/existing" } }));
    }
    providerCalls++;
    throw new Error("Unexpected request");
  });
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.reference, "existing");
  assert.equal(providerCalls, 0);
});

test("an unresolved payment attempt without a link cannot be retried automatically", async () => {
  let providerCalls = 0;
  const res = await runPayment({ purpose: "full" }, async (url) => {
    if (url.includes("prepare_full_payment")) return new Response(JSON.stringify({ created: false, payment: { reference: "existing", authorization_url: null } }));
    providerCalls++;
    throw new Error("Unexpected request");
  });
  assert.equal(res.statusCode, 409);
  assert.equal(providerCalls, 0);
});

test("a successful provider response with the wrong amount cannot confirm a booking", async () => {
  const previous = global.fetch;
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error("Unexpected request"); };
  try {
    await assert.rejects(recordVerifiedPayment(
      { reference: "ref", amount_kobo: 2300000 },
      { reference: "ref", amount: 1380000, currency: "NGN", status: "success", id: 1 },
    ), /do not match/);
    assert.equal(calls, 0);
  } finally { global.fetch = previous; }
});

test("Paystack return verifies the payment by its private reference if the tracking token is missing", async () => {
  const previousFetch = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://database.example.test",
    SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    PAYSTACK_SECRET_KEY: "test-provider-key",
  });
  const reference = "zv_0123456789abcdef0123456789abcdef";
  const calls = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes(`/rest/v1/payments?select=*&reference=eq.${reference}`)) {
      return new Response(JSON.stringify([{
        id: "payment-id", booking_id: "booking", reference,
        amount_kobo: 2300000, status: "pending",
      }]));
    }
    if (target.includes(`/transaction/verify/${reference}`)) {
      return new Response(JSON.stringify({ status: true, data: {
        reference, amount: 2300000, currency: "NGN", status: "success", id: 123,
      } }));
    }
    if (target.includes("/rpc/record_verified_payment")) {
      calls.push(JSON.parse(options.body));
      return new Response(JSON.stringify({ status: "verified" }));
    }
    if (target.includes("/rest/v1/bookings?")) {
      return new Response(JSON.stringify([{
        reference: "ZV-TEST", customer_email: "customer@example.test",
        customer_phone: "08000000000", whatsapp_opt_in: false, status: "confirmed",
      }]));
    }
    if (target.includes("/rest/v1/notification_jobs")) return new Response(null, { status: 201 });
    throw new Error(`Unexpected request: ${target}`);
  };
  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await handler({ method: "POST", headers: {}, body: {
      action: "verify", reference,
    } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.status, "verified");
    assert.deepEqual(calls, [{ p_reference: reference, p_transaction_id: "123" }]);
  } finally {
    global.fetch = previousFetch;
    process.env = previousEnv;
  }
});
