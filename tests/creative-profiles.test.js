"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const creatives = require("../api/creatives");
const adminCreatives = require("../handlers/admin-creatives");
const bookings = require("../api/bookings");

function response() {
  return { headers: {}, setHeader(name, value) { this.headers[name] = value; }, end(value) { this.body = JSON.parse(value); } };
}

test("public directory requests only approved profiles and never emails", async () => {
  const previous = global.fetch;
  const previousEnv = { ...process.env };
  process.env.SUPABASE_URL = "https://example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service";
  let url;
  global.fetch = async (target) => {
    url = String(target);
    return new Response(JSON.stringify([{ user_id: "id", display_name: "Creative", services: ["editing"] }]));
  };
  try {
    const res = response();
    await creatives({ method: "GET", headers: {}, query: {} }, res);
    assert.equal(res.statusCode, 200);
    assert.match(url, /status=eq\.approved/);
    assert.match(url, /select=user_id,display_name,services/);
    assert.doesNotMatch(url, /email/);
  } finally { global.fetch = previous; process.env = previousEnv; }
});

test("profile application requires a verified creative session", async () => {
  const previous = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://zova.test" });
  let profileWrites = 0;
  global.fetch = async (target) => {
    if (String(target).includes("consume_rate_limit")) return new Response("true");
    if (String(target).includes("/auth/v1/user")) return new Response(JSON.stringify({ id: "user", email_confirmed_at: null }));
    profileWrites++;
    throw new Error("Unexpected database write");
  };
  try {
    const res = response();
    await creatives({ method: "POST", headers: { origin: "https://zova.test", cookie: "zova_creative_access=token" }, body: { action: "apply", displayName: "Creative", services: ["editing"] } }, res);
    assert.equal(res.statusCode, 403);
    assert.equal(profileWrites, 0);
  } finally { global.fetch = previous; process.env = previousEnv; }
});

test("creative session cannot access administrator profile decisions", async () => {
  const previous = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service", SUPABASE_ANON_KEY: "anon", APP_URL: "https://zova.test", ADMIN_EMAIL: "owner@example.test" });
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error("No database call expected"); };
  try {
    const res = response();
    await adminCreatives({ method: "PATCH", headers: { origin: "https://zova.test", cookie: "zova_creative_access=token" }, body: {} }, res);
    assert.equal(res.statusCode, 401);
    assert.equal(calls, 0);
  } finally { global.fetch = previous; process.env = previousEnv; }
});

test("booking rejects a missing creative before saving", async () => {
  const previous = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, { SUPABASE_URL: "https://example.test", SUPABASE_SERVICE_ROLE_KEY: "service" });
  let writes = 0;
  global.fetch = async (target) => {
    if (String(target).includes("consume_rate_limit")) return new Response("true");
    writes++;
    throw new Error("Unexpected database request");
  };
  try {
    const res = response();
    await bookings({ method: "POST", headers: {}, body: {} }, res);
    assert.equal(res.statusCode, 400);
    assert.equal(writes, 0);
  } finally { global.fetch = previous; process.env = previousEnv; }
});
