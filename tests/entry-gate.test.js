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

test("welcome gate is purple-led while the customer site uses a lavender background", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(html, /\.entryGate\{[^}]*linear-gradient\(145deg,#32164f,#5b2b91/);
  assert.match(html, /body\{background:#f0e7f7\}\.zovaSite\{background:#f0e7f7\}/);
});

test("creative page explains the email application and vetting subject", () => {
  const html = fs.readFileSync(path.join(__dirname, "../creative.html"), "utf8");
  assert.match(html, /creative portfolio and include your full name and email address/);
  assert.match(html, /APPLICATION TO BE A CREATIVE/);
  assert.match(html, /mailto:thezovaedits@gmail\.com\?subject=APPLICATION%20TO%20BE%20A%20CREATIVE/);
});
