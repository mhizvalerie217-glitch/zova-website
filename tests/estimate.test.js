"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { DEFAULT_PRICING } = require("../lib/pricing");
const estimate = require("../api/estimate");

function responseStub() {
  return {
    statusCode: 0,
    headers: {},
    setHeader(name, value) { this.headers[name] = value; },
    end(value) { this.body = value; },
  };
}

test("estimate endpoint includes internal transport in total without returning its line item", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  process.env.SUPABASE_URL = "https://supabase.example";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  global.fetch = async (url) => new Response(JSON.stringify(
    String(url).includes("consume_rate_limit") ? true : [{ rates: DEFAULT_PRICING, version: 3 }]
  ), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const res = responseStub();
    await estimate({
      method: "POST",
      headers: { "x-forwarded-for": "192.0.2.1" },
      body: {
        bookingMode: "standard",
        services: ["photography"],
        coveragePreference: "selected_people",
        coverageCount: 1,
        attendeesCount: 1,
        durationHours: 1,
      },
    }, res);
    const body = JSON.parse(res.body);
    assert.equal(res.statusCode, 200);
    assert.equal(body.totalNaira, 23000);
    assert.equal(body.service, "Photography");
    assert.equal(Object.hasOwn(body, "transportationAllowance"), false);
  } finally {
    global.fetch = oldFetch;
    process.env = oldEnv;
  }
});

test("content creation estimates use the selected two-video package", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://supabase.example", SUPABASE_SERVICE_ROLE_KEY: "test-service-role" });
  global.fetch = async (url) => new Response(JSON.stringify(
    String(url).includes("consume_rate_limit") ? true : [{ rates: {}, version: 1 }]
  ));
  try {
    for (const [editType, total] of [["short", 55000], ["long", 115000]]) {
      const res = responseStub();
      await estimate({ method: "POST", headers: {}, body: {
        bookingMode: "standard", services: ["content_creation"], editType, durationHours: 2, attendeesCount: 1,
      } }, res);
      assert.equal(res.statusCode, 200);
      assert.equal(JSON.parse(res.body).totalNaira, total);
    }
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("estimate endpoint prices special packages only for matching event types", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  process.env.SUPABASE_URL = "https://supabase.example";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";
  global.fetch = async (url) => new Response(JSON.stringify(
    String(url).includes("consume_rate_limit") ? true : [{ rates: DEFAULT_PRICING, version: 3 }]
  ), { status: 200, headers: { "Content-Type": "application/json" } });
  try {
    const request = (eventType) => ({
      method: "POST",
      headers: { "x-forwarded-for": "192.0.2.2" },
      body: {
        bookingMode: "package",
        packageType: "event",
        eventType,
        durationHours: 4,
        attendeesCount: 30,
      },
    });

    test("estimate uses the selected photographer's rate and defaults to ZOVA's rate when unassigned", async () => {
      const oldFetch = global.fetch;
      const oldEnv = { ...process.env };
      Object.assign(process.env, { SUPABASE_URL: "https://supabase.example", SUPABASE_SERVICE_ROLE_KEY: "test-service-role" });
      const { rateKeys } = require("../lib/creative-rates");
      const rates = { ...Object.fromEntries(rateKeys.map((key) => [key, DEFAULT_PRICING[key]])), photographyEditedPicture: 2000 };
      global.fetch = async (target) => new Response(JSON.stringify(
        String(target).includes("consume_rate_limit") ? true
          : String(target).includes("creative_profiles") ? [{ status: "approved", services: ["photography"], rates }]
            : [{ rates: DEFAULT_PRICING, version: 3 }]
      ));
      const body = { bookingMode: "standard", services: ["photography"], coveragePreference: "selected_people",
        coverageCount: 1, attendeesCount: 1, durationHours: 1, editedPictureCount: 3 };
      try {
        let res = responseStub();
        await estimate({ method: "POST", headers: {}, body: { ...body, creativeId: "11111111-1111-4111-8111-111111111111" } }, res);
        assert.equal(res.statusCode, 200);
        assert.equal(JSON.parse(res.body).totalNaira, 29000);
        assert.equal(JSON.parse(res.body).editedPictureAmount, 6000);
        res = responseStub();
        await estimate({ method: "POST", headers: {}, body }, res);
        assert.equal(JSON.parse(res.body).totalNaira, 43400);
        res = responseStub();
        await estimate({ method: "POST", headers: {}, body: { ...body, editedPictureCount: -1 } }, res);
        assert.equal(res.statusCode, 400);
      } finally { global.fetch = oldFetch; process.env = oldEnv; }
    });
    const res = responseStub();
    await estimate(request("Birthday"), res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).totalNaira, 95000);

    const rejected = responseStub();
    await estimate(request("Corporate event"), rejected);
    assert.equal(rejected.statusCode, 400);
  } finally {
    global.fetch = oldFetch;
    process.env = oldEnv;
  }
});
