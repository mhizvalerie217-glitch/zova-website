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
  assert.match(html, /assets\/welcome-editorial\.jpg/);
  assert.match(html, /AI-GENERATED ILLUSTRATION/);
  assert.doesNotMatch(html, /id="founder"|Meet the Founder|Okafor Frances/);
});

test("welcome gate and customer site use the shared brand styles", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../assets/brand.css"), "utf8");
  assert.match(html, /href="\/assets\/brand\.css"/);
  assert.match(css, /--purple:\s*#673AB7/i);
  assert.match(css, /--cloud:\s*#F8F5FF/i);
  assert.match(css, /\.entryGate\s*\{[^}]*background:\s*var\(--cloud\)/);
  assert.match(css, /\.zovaSite\s*\{\s*background:\s*var\(--cloud\)/);
});

test("booking homepage presents the four creative services in separate visual frames", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  for (const service of ["Photography", "Videography", "Video editing", "Content creation"]) {
    assert.match(html, new RegExp(`<span class="frame-label">${service}</span>`));
  }
  assert.equal((html.match(/class="visual-frame visual-/g) || []).length, 4);
});

test("creative page explains the email application and vetting subject", () => {
  const html = fs.readFileSync(path.join(__dirname, "../creative.html"), "utf8");
  assert.match(html, /creative portfolio and include your full name and email address/);
  assert.match(html, /APPLICATION TO BE A CREATIVE/);
  assert.match(html, /mailto:thezovaedits@gmail\.com\?subject=APPLICATION%20TO%20BE%20A%20CREATIVE/);
});
