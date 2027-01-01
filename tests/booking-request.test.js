"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const bookingHandler = require("../api/bookings");
const { DEFAULT_PRICING } = require("../lib/pricing");
const { openPayload } = require("../lib/notifications");

function responseStub() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; },
  };
}

test("booking without a creative is saved unassigned", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.example", SUPABASE_SERVICE_ROLE_KEY: "test-service-role",
    APP_URL: "https://zova.example", ADMIN_EMAIL: "admin@example.test",
    RESEND_API_KEY: "test-key", ZOVA_FROM_EMAIL: "zova@example.test",
  });
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  let savedRequest;
  const emails = [];
  const jobs = [];
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes("pricing_config")) return new Response(JSON.stringify([{ rates: DEFAULT_PRICING, version: 1 }]));
    if (target.includes("create_booking_request")) {
      savedRequest = JSON.parse(options.body);
      return new Response(JSON.stringify({ id: "booking-id" }));
    }
    if (target.includes("notification_jobs")) {
      if (options.method === "POST") jobs.push(JSON.parse(options.body));
      return new Response(null, { status: 204 });
    }
    if (target === "https://api.resend.com/emails") {
      emails.push(JSON.parse(options.body));
      return new Response("{}");
    }
    throw new Error(`Unexpected external request: ${target}`);
  };
  try {
    const res = responseStub();
    await bookingHandler({
      method: "POST", headers: {},
      body: {
        bookingMode: "editing", editType: "short", creativeId: "", name: "Customer Example",
        email: "customer@example.com", phone: "+2348012345678", eventType: "Video editing",
      },
    }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(savedRequest.p_booking.creative_id, null);
    const body = JSON.parse(res.body);
    const email = emails.find((item) => item.to[0] === "customer@example.com");
    assert.ok(email.text.includes(body.trackingLink));
    assert.ok(email.html.includes(`<a href="${body.trackingLink}">${body.reference}</a>`));
    assert.match(email.html, /pay after ZOVA approves/);
    const queued = jobs.find((item) => item.event === "booking_requested");
    assert.equal(openPayload(queued.payload).html, email.html);
  } finally {
    global.fetch = oldFetch;
    process.env = oldEnv;
  }
});

test("booking endpoint recalculates and atomically saves the server price and access-token hash", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  process.env.SUPABASE_URL = "https://supabase.example";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  process.env.APP_URL = "https://thezovaedits.vercel.app";
  process.env.ADMIN_EMAIL = "thezovaedits@gmail.com";
  delete process.env.RESEND_API_KEY;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  let savedRequest;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true", { status: 200 });
    if (target.includes("pricing_config")) return new Response(JSON.stringify([{ rates: DEFAULT_PRICING, version: 1 }]), { status: 200 });
    if (target.includes("creative_profiles")) {
      const { rateKeys } = require("../lib/creative-rates");
      return new Response(JSON.stringify([{ status: "approved", services: ["photography"], rates: { ...Object.fromEntries(rateKeys.map((key) => [key, DEFAULT_PRICING[key]])), photographyEditedPicture: 2000 } }]));
    }
    if (target.includes("create_booking_request")) {
      savedRequest = JSON.parse(options.body);
      return new Response(JSON.stringify({ id: "booking-id", reference: savedRequest.p_booking.reference }), { status: 200 });
    }
    if (target.includes("notification_jobs")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected external request: ${target}`);
  };
  try {
    const res = responseStub();
    await bookingHandler({
      method: "POST",
      headers: { "x-forwarded-for": "192.0.2.10" },
      body: {
        bookingMode: "standard",
        name: "Customer Example",
        email: "customer@example.com",
        phone: "+2348012345678",
        eventType: "Birthday",
        eventStart: "2027-01-01T22:00:00.000Z",
        location: "Lagos",
        durationHours: 1,
        attendeesCount: 30,
        coveragePreference: "selected_people",
        coverageCount: 1,
        services: ["photography"],
        creativeId: "11111111-1111-4111-8111-111111111111",
        editedPictureCount: 3,
        quotedTotal: 29000,
      },
    }, res);

    const body = JSON.parse(res.body);
    assert.equal(res.statusCode, 201);
    assert.equal(body.price.totalNaira, 29000);
    assert.equal(savedRequest.p_booking.price_service_naira, 14000);
    assert.equal(savedRequest.p_booking.price_transport_naira, 15000);
    assert.equal(savedRequest.p_booking.price_snapshot.serviceBaseAmount, 8000);
    assert.equal(savedRequest.p_booking.price_snapshot.coverageAmount, 0);
    assert.equal(savedRequest.p_booking.price_snapshot.editedPictureCount, 3);
    assert.equal(savedRequest.p_booking.price_snapshot.editedPictureAmount, 6000);
    assert.equal(savedRequest.p_booking.price_snapshot.rates.photographyEditedPicture, 2000);
    assert.equal(savedRequest.p_booking.coverage_category, "Single-person");
    assert.equal(savedRequest.p_booking.creative_id, "11111111-1111-4111-8111-111111111111");
    assert.match(savedRequest.p_token_hash, /^[a-f0-9]{64}$/);
    assert.ok(body.trackingLink.includes("#token="));
    assert.equal(body.status, "requested");
  } finally {
    global.fetch = oldFetch;
    process.env = oldEnv;
  }
});

test("content creation bookings use the platform price, transport, and selected video package", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.example", SUPABASE_SERVICE_ROLE_KEY: "test-service-role",
    APP_URL: "https://zova.example", ADMIN_EMAIL: "admin@example.test",
  });
  delete process.env.RESEND_API_KEY;
  delete process.env.WHATSAPP_ACCESS_TOKEN;
  let saved;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes("pricing_config")) return new Response(JSON.stringify([{ rates: {}, version: 1 }]));
    if (target.includes("create_booking_request")) {
      saved = JSON.parse(options.body).p_booking;
      return new Response(JSON.stringify({ id: "booking-id" }));
    }
    if (target.includes("notification_jobs")) return new Response(null, { status: 204 });
    throw new Error(`Unexpected external request: ${target}`);
  };
  try {
    const body = {
      bookingMode: "standard", services: ["content_creation"], editType: "short", durationHours: 2,
      eventStart: "2099-01-01T10:00:00Z", eventType: "Birthday", location: "Lagos",
      name: "Customer Example", email: "customer@example.com", phone: "+2348012345678",
    };
    const res = responseStub();
    await bookingHandler({ method: "POST", headers: {}, body }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(saved.price_total_naira, 55000);
    assert.equal(saved.price_transport_naira, 15000);
    assert.equal(saved.edit_type, "short");
    assert.deepEqual(saved.services, ["content_creation"]);
    const rejected = responseStub();
    await bookingHandler({ method: "POST", headers: {}, body: { ...body, durationHours: 3 } }, rejected);
    assert.notEqual(rejected.statusCode, 201);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});
