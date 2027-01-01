"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("homepage uses a client/creative entry gate and has no founder section", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  assert.match(html, /id="entryGate"/);
  assert.match(html, /I’m a creative/);
  assert.match(html, /I’m looking to book/);
  assert.match(html, /assets\/welcome-editorial\.jpg/);
  assert.doesNotMatch(html, /id="founder"|Meet the Founder|Okafor Frances/);
});

test("welcome gate and customer site use the shared brand styles", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const css = fs.readFileSync(path.join(__dirname, "../assets/brand.css"), "utf8");
  assert.match(html, /href="\/assets\/brand\.css"/);
  assert.match(css, /--purple:\s*#673AB7/i);
  assert.match(css, /--cloud:\s*#F8F5FF/i);
  assert.match(css, /\.zovaSite, \.entryGate, body\.tracker-page\s*\{\s*background:\s*linear-gradient/);
});

test("booking homepage presents the four creative services in separate visual frames", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  for (const service of ["Photography", "Videography", "Video editing", "Content creation"]) {
    assert.match(html, new RegExp(`<span class="frame-label">${service}</span>`));
  }
  assert.equal((html.match(/class="visual-frame visual-/g) || []).length, 4);
});

test("each service frame selects the corresponding booking option", () => {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const script = html.match(/document\.querySelectorAll\("\[data-book\]"\)[\s\S]*?\n\}\)\);/)[0];
  const frames = ["photography", "videography", "editing", "content"].map((service) => ({
    dataset: { book: service }, addEventListener(_type, listener) { this.click = listener; },
  }));
  const boxes = ["photography", "videography"].map((value) => ({ value, checked: false }));
  const modes = Object.fromEntries(["standard", "editing", "content"].map((value) => [value, { checked: false }]));
  vm.runInNewContext(script, {
    document: { querySelectorAll: () => frames },
    form: {
      querySelector: (selector) => modes[selector.match(/value="([^"]+)"/)[1]],
      querySelectorAll: () => boxes,
    },
    setMode() {}, renderCreatives() {},
  });
  for (const [service, mode] of [["photography", "standard"], ["videography", "standard"], ["editing", "editing"], ["content", "content"]]) {
    Object.values(modes).forEach((item) => { item.checked = false; });
    frames.find((frame) => frame.dataset.book === service).click();
    assert.equal(modes[mode].checked, true);
    assert.deepEqual(boxes.filter((box) => box.checked).map((box) => box.value),
      mode === "standard" ? [service] : []);
  }
});

test("creative page explains the online application and approval", () => {
  const html = fs.readFileSync(path.join(__dirname, "../creative.html"), "utf8");
  assert.match(html, /submit your services and portfolio links for ZOVA to review/);
  assert.match(html, /administrator review/);
});
