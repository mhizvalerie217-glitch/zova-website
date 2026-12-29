"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const handler = require("../handlers/admin-bookings");

test("approval sends a fresh private payment link whose hash is stored", async () => {
  const previousFetch = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://database.example.test", SUPABASE_SERVICE_ROLE_KEY: "test-service-key",
    SUPABASE_ANON_KEY: "test-anon-key", ADMIN_EMAIL: "owner@example.test",
    APP_URL: "https://zova.example.test", RESEND_API_KEY: "test-resend", ZOVA_FROM_EMAIL: "hello@zova.example.test",
  });
  let stored;
  let email;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "admin", email: "owner@example.test" }));
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes("booking_access_tokens")) stored = JSON.parse(options.body);
    if (target === "https://api.resend.com/emails") email = JSON.parse(options.body);
    if (target.includes("/bookings?select=")) {
      return new Response(JSON.stringify([{ id: "booking", reference: "ZV-TEST", status: "requested", payment_model: "full", customer_email: "customer@example.test" }]));
    }
    return new Response("{}");
  };
  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await handler({ method: "PATCH", headers: { cookie: "zova_admin_access=session", origin: "https://zova.example.test" }, body: { bookingId: "booking", action: "approve" } }, res);
    assert.equal(res.statusCode, 200);
    const link = res.body.paymentLink;
    const token = new URLSearchParams(new URL(link).hash.slice(1)).get("token");
    assert.equal(stored.token_hash, crypto.createHash("sha256").update(token).digest("hex"));
    assert.ok(email.html.includes(`<a href="${link}">ZV-TEST</a>`));
    assert.ok(email.text.includes(link));
  } finally { global.fetch = previousFetch; process.env = previousEnv; }
});
