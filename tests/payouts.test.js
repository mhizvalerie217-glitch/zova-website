"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const payouts = require("../api/payouts");

test("payout cron cannot initiate any transfer until explicitly enabled", async () => {
  const previousFetch = global.fetch;
  const previous = { ...process.env };
  process.env.CRON_SECRET = "test-cron-secret";
  process.env.PAYOUTS_ENABLED = "false";
  let calls = 0;
  global.fetch = async () => { calls++; throw new Error("No database or Paystack request expected"); };
  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await payouts({ method: "GET", headers: { authorization: "Bearer test-cron-secret" } }, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { processed: 0, payoutsEnabled: false });
    assert.equal(calls, 0);
  } finally { global.fetch = previousFetch; process.env = previous; }
});

test("payout cron requires the existing CRON_SECRET", async () => {
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-cron-secret";
  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await payouts({ method: "GET", headers: { authorization: "Bearer wrong" } }, res);
    assert.equal(res.statusCode, 401);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
