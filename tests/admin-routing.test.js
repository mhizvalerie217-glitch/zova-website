"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const admin = require("../api/admin");
const configuration = require("../vercel.json");

function response() {
  return { setHeader() {}, end(body) { this.body = JSON.parse(body); } };
}

test("admin rewrites dispatch to existing handlers, which enforce their HTTP methods", async () => {
  for (const rewrite of configuration.rewrites) {
    const url = new URL(rewrite.destination, "https://example.test");
    const res = response();
    await admin({ method: "TRACE", url: `${url.pathname}${url.search}`, headers: {} }, res);
    assert.equal(res.statusCode, 405, `${rewrite.source} did not reach its handler`);
  }
});

test("admin dispatcher rejects unknown routes", async () => {
  const res = response();
  await admin({ method: "GET", url: "/api/admin?__zova_admin_route=constructor", headers: {} }, res);
  assert.equal(res.statusCode, 404);
});
