"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("homepage uses a client/creative entry gate and has no founder section", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(html, /id="entryGate"/);
  assert.match(html, /I’m a creative/);
  assert.match(html, /I’m looking to book/);
  assert.match(html, /assets\/zova-logo\.jpg/);
  assert.doesNotMatch(html, /id="founder"|Meet the Founder|Okafor Frances/);
});
