"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const handler = require("../handlers/admin-auth");

function responseStub() {
  return {
    statusCode: 0,
    setHeader() {},
    end(value) { this.body = value; },
  };
}

test("password reset only updates an authorized admin using their own recovery token", async () => {
  const previousFetch = global.fetch;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "test-service",
    APP_URL: "https://zova.example",
    ADMIN_EMAIL: "owner@example.com",
  });

  let email = "owner@example.com";
  let updates = 0;
  global.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target.includes("consume_rate_limit")) return new Response("true");
    if (target.includes("admin_users")) return new Response("[]");
    if (target.endsWith("/auth/v1/user") && options.method === "PUT") {
      assert.equal(options.headers.Authorization, `Bearer ${"a".repeat(40)}`);
      updates++;
      return new Response("{}");
    }
    if (target.endsWith("/auth/v1/user")) return new Response(JSON.stringify({ id: "user-id", email }));
    throw new Error(`Unexpected request: ${target}`);
  };
  const request = {
    method: "PATCH",
    headers: { origin: "https://zova.example", "x-forwarded-for": "192.0.2.1" },
    body: { token: "a".repeat(40), password: "example-password" },
  };
  try {
    const ok = responseStub();
    await handler(request, ok);
    assert.equal(ok.statusCode, 200);
    assert.equal(updates, 1);
    email = "other@example.com";
    const denied = responseStub();
    await handler(request, denied);
    assert.equal(denied.statusCode, 403);
    assert.equal(updates, 1);
    const wrongOrigin = responseStub();
    await handler({ ...request, headers: { origin: "https://other.example" } }, wrongOrigin);
    assert.equal(wrongOrigin.statusCode, 403);
    assert.equal(updates, 1);
  } finally {
    global.fetch = previousFetch;
    process.env = previousEnv;
  }
});

test("sign-in failures log a safe stage without logging credentials", async () => {
  const previousFetch = global.fetch;
  const previousError = console.error;
  const previousEnv = { ...process.env };
  Object.assign(process.env, {
    SUPABASE_URL: "https://supabase.example",
    SUPABASE_ANON_KEY: "test-anon",
    SUPABASE_SERVICE_ROLE_KEY: "test-service",
    APP_URL: "https://zova.example",
    ADMIN_EMAIL: "owner@example.com",
  });

  let log;
  console.error = (...args) => { log = args.join(" "); };
  global.fetch = async (url) => {
    if (String(url).includes("consume_rate_limit")) return new Response("true");
    throw new Error("sensitive network error");
  };
  try {
    const res = responseStub();
    await handler({
      method: "POST",
      headers: { origin: "https://zova.example" },
      body: { email: "owner@example.com", password: "example-password" },
    }, res);
    assert.equal(res.statusCode, 500);
    assert.match(log, /supabase_sign_in/);
    assert.doesNotMatch(log, /example-password|sensitive network error|owner@example.com/);
    global.fetch = async (url) => String(url).includes("consume_rate_limit")
      ? new Response("true")
      : new Response(JSON.stringify({ code: "invalid_credentials", message: "private details" }), { status: 400 });
    const rejected = responseStub();
    await handler({
      method: "POST",
      headers: { origin: "https://zova.example" },
      body: { email: "owner@example.com", password: "example-password" },
    }, rejected);
    assert.equal(rejected.statusCode, 401);
    assert.match(log, /invalid_credentials/);
    assert.doesNotMatch(log, /example-password|private details|owner@example.com/);
    global.fetch = async (url) => String(url).includes("consume_rate_limit")
      ? new Response("true")
      : new Response(JSON.stringify({ message: "Invalid API key" }), { status: 400 });
    const invalidKey = responseStub();
    await handler({
      method: "POST",
      headers: { origin: "https://zova.example" },
      body: { email: "owner@example.com", password: "example-password" },
    }, invalidKey);
    assert.equal(invalidKey.statusCode, 401);
    assert.match(log, /invalid_api_key/);
  } finally {
    global.fetch = previousFetch;
    console.error = previousError;
    process.env = previousEnv;
  }
});

test("origin rejection logs only predefined domain classifications", async () => {
  const previousError = console.error;
  const previousEnv = { ...process.env };
  process.env.APP_URL = "https://thezovaedits.online";
  let log;
  console.error = (...args) => { log = args.join(" "); };
  try {
    const res = responseStub();
    await handler({
      method: "PATCH",
      headers: { origin: "https://untrusted.example" },
      body: { token: "private-token", password: "private-password" },
    }, res);
    assert.equal(res.statusCode, 403);
    assert.match(log, /"requestOrigin":"other"/);
    assert.match(log, /"configuredOrigin":"zova_domain"/);
    assert.doesNotMatch(log, /untrusted\.example|private-token|private-password/);
  } finally {
    console.error = previousError;
    process.env = previousEnv;
  }
});
