"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { PassThrough, Readable } = require("node:stream");
const handler = require("../api/paystack-webhook");

test("webhook verifies the signature when Vercel has already read the body", async () => {
  const previousEnv = { ...process.env };
  process.env.PAYSTACK_SECRET_KEY = "test-provider-key";
  const raw = JSON.stringify({ event: "ignored.event" });

  // Mirrors @vercel/node: the original stream is drained, then replayed via "data"/"end".
  const req = Readable.from([]);
  for await (const chunk of req) assert.fail(chunk);
  const replay = new PassThrough();
  const originalOn = req.on.bind(req);
  const replayOn = replay.on.bind(replay);
  req.on = (name, cb) => (name === "data" || name === "end" ? replayOn(name, cb) : originalOn(name, cb));
  replay.end(raw);
  req.method = "POST";
  req.headers = { "x-paystack-signature": crypto.createHmac("sha512", "test-provider-key").update(raw).digest("hex") };

  try {
    const res = { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
    await handler(req, res);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.body, { received: true });
  } finally {
    process.env = previousEnv;
  }
});
