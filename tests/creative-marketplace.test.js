"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applicableRateKeys, bookingRates, rateKeys, validRates } = require("../lib/creative-rates");
const { calculatePrice, DEFAULT_PRICING } = require("../lib/pricing");
const creatives = require("../api/creatives");

const id = "11111111-1111-4111-8111-111111111111";
const rates = Object.fromEntries(rateKeys.map((key) => [key, DEFAULT_PRICING[key]]));
function response() {
  return { setHeader() {}, end(value) { this.body = JSON.parse(value); } };
}

test("selected creative rates drive quotes, while unassigned bookings retain platform rates", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  let status = "approved";
  global.fetch = async () => new Response(JSON.stringify([{ status, services: ["editing"], rates: { ...rates, shortEdit: 12345 } }]));
  try {
    const config = { rates: DEFAULT_PRICING };
    const creative = await bookingRates(id, config, ["editing"]);
    assert.equal(calculatePrice({ bookingMode: "editing", editType: "short" }, creative.rates).total, 12345);
    const unassigned = await bookingRates(null, config, ["editing"]);
    assert.equal(calculatePrice({ bookingMode: "editing", editType: "short" }, unassigned.rates).total, 8000);
    status = "pending";
    await assert.rejects(bookingRates(id, config, ["editing"]), /unavailable/);
    status = "approved";
    await assert.rejects(bookingRates(id, config, ["photography"]), /unavailable/);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("content creation uses the platform package rate even when a creative is selected", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  global.fetch = async () => new Response(JSON.stringify([{ status: "approved", services: ["content_creation"], rates: {} }]));
  try {
    const selected = await bookingRates(id, { rates: { ...DEFAULT_PRICING, contentShortVideos: 42000 } }, ["content_creation"]);
    assert.equal(calculatePrice({ bookingMode: "standard", services: ["content_creation"], editType: "short", durationHours: 2 }, selected.rates).total, 57000);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("profile edits require approval and reject invalid rates and portfolio URLs", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://zova.test" });
  let updated = false;
  let approved = false;
  global.fetch = async (target, options = {}) => {
    if (String(target).includes("consume_rate_limit")) return new Response("true");
    if (String(target).includes("/auth/v1/user")) return new Response(JSON.stringify({ id, email_confirmed_at: "yes" }));
    if (String(target).includes("select=status,services")) return new Response(JSON.stringify([{ status: approved ? "approved" : "pending", services: ["editing"] }]));
    if (options.method === "PATCH") { updated = true; return new Response(JSON.stringify(approved ? [{ user_id: id }] : [])); }
    throw new Error("Unexpected request");
  };
  const request = (body) => ({ method: "POST", headers: { origin: "https://zova.test", cookie: "zova_creative_access=token" }, body: { action: "profile_details", ...body } });
  try {
    approved = true;
    let res = response();
    await creatives(request({ rates, portfolio: ["javascript:alert(1)"] }), res);
    assert.equal(res.statusCode, 400);
    assert.equal(updated, false);
    approved = false;
    res = response();
    await creatives(request({ rates, portfolio: [] }), res);
    assert.equal(res.statusCode, 403);
    approved = true;
    res = response();
    await creatives(request({ rates, portfolio: ["https://example.test/image.jpg"] }), res);
    assert.equal(res.statusCode, 200);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("reviews use hashed booking credentials and report database eligibility errors", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service", APP_URL: "https://zova.test" });
  let payload;
  global.fetch = async (target, options = {}) => {
    if (String(target).includes("consume_rate_limit")) return new Response("true");
    payload = JSON.parse(options.body);
    return new Response(JSON.stringify({ code: "P0001", message: "This booking has already been reviewed" }), { status: 400 });
  };
  try {
    const res = response();
    const token = "x".repeat(43);
    await creatives({ method: "POST", headers: { origin: "https://zova.test" }, body: { action: "review", token, rating: 5, review: "Great work" } }, res);
    assert.equal(res.statusCode, 409);
    assert.match(payload.p_token_hash, /^[a-f0-9]{64}$/);
    assert.notEqual(payload.p_token_hash, token);
    assert.equal(payload.p_rating, 5);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("required rates match selected services while existing full rate sets remain valid", () => {
  const editing = { shortEdit: 10000, longEdit: 20000 };
  assert.deepEqual(applicableRateKeys(["editing"]), ["shortEdit", "longEdit"]);
  assert.equal(validRates(editing, ["editing"]), true);
  assert.equal(validRates({ shortEdit: 10000 }, ["editing"]), false);
  assert.equal(validRates(rates, ["editing"]), true);
  assert.equal(validRates({ ...editing, bad: 10 }, ["editing"]), false);
  assert.equal(applicableRateKeys(["photography"]).includes("eventPackageBase"), false);
  assert.equal(applicableRateKeys(["photography", "videography"]).includes("eventPackageBase"), true);
  assert.equal(validRates({}, ["content_creation"]), true);
});

test("editing-only creatives can save and quote using only editing rates", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://zova.test" });
  const editingRates = { shortEdit: 12000, longEdit: 21000 };
  let saved;
  global.fetch = async (target, options = {}) => {
    if (String(target).includes("consume_rate_limit")) return new Response("true");
    if (String(target).includes("/auth/v1/user")) return new Response(JSON.stringify({ id, email_confirmed_at: "yes" }));
    if (options.method === "PATCH") {
      saved = JSON.parse(options.body);
      return new Response(JSON.stringify([{ user_id: id }]));
    }
    return new Response(JSON.stringify([{ status: "approved", services: ["editing"], rates: editingRates }]));
  };
  try {
    const res = response();
    await creatives({ method: "POST", headers: { origin: "https://zova.test", cookie: "zova_creative_access=token" },
      body: { action: "profile_details", rates: editingRates, portfolio: [] } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(saved.rates, editingRates);
    const selected = await bookingRates(id, { rates: DEFAULT_PRICING }, ["editing"]);
    assert.equal(calculatePrice({ bookingMode: "editing", editType: "short" }, selected.rates).total, 12000);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("existing photographers need a per-picture rate only when edited pictures are requested", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  const { photographyEditedPicture, ...oldRates } = rates;
  global.fetch = async () => new Response(JSON.stringify([{ status: "approved", services: ["photography"], rates: oldRates }]));
  try {
    await bookingRates(id, { rates: DEFAULT_PRICING }, ["photography"], 0);
    await assert.rejects(bookingRates(id, { rates: DEFAULT_PRICING }, ["photography"], 1), /has not set a price per edited picture/);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});

test("public profiles hide unrelated rates saved by existing creatives", async () => {
  const oldFetch = global.fetch;
  const oldEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  global.fetch = async (target) => new Response(JSON.stringify(String(target).includes("creative_reviews?") ? [] : [{
    user_id: id, services: ["editing"], rates, creative_reviews: [],
  }]));
  try {
    const res = response();
    await creatives({ method: "GET", headers: {}, query: { id } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(Object.keys(res.body.profile.rates), ["shortEdit", "longEdit"]);
  } finally { global.fetch = oldFetch; process.env = oldEnv; }
});
