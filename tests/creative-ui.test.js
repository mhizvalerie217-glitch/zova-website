"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { applicableRateKeys } = require("../lib/creative-rates");

test("creative rate fields follow the selected services", () => {
  const html = fs.readFileSync(path.join(__dirname, "../creative.html"), "utf8");
  const source = html.match(/function rateApplies\(key, services\) \{[\s\S]*?\n\}/)[0];
  const rateApplies = vm.runInNewContext(`${source}; rateApplies`);
  const keys = ["photographyFirstPersonPerHour", "videographyFirstPersonPerHour", "eventPackageBase", "shortEdit"];
  for (const services of [["editing"], ["photography"], ["videography"], ["photography", "videography"], ["content_creation"]]) {
    for (const key of keys) {
      assert.equal(rateApplies(key, services), applicableRateKeys(services).includes(key));
    }
  }
});

test("creative forms finish successfully after the browser clears currentTarget", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../creative.html"), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, {
      listeners: {}, textContent: "", className: "",
      classList: { add() {}, remove() {}, toggle() {} },
      removeAttribute() {},
      append() {},
      addEventListener(type, handler) { this.listeners[type] = handler; },
      reset() { this.wasReset = true; },
    });
    return nodes.get(id);
  };
  const requests = [];
  const context = {
    document: { getElementById: node, createElement: () => ({ append() {} }) },
    location: { hash: "" },
    FormData: class { get() { return "test"; } },
    fetch: async (url, options = {}) => {
      requests.push({ url, options });
      return { ok: true, json: async () => options.method === "POST"
        ? { message: "Saved." } : { email: "creative@example.test", profile: null } };
    },
  };
  vm.runInNewContext(script, context);

  for (const [id, submitter] of [["authForm", { value: "login" }], ["payoutForm", null]]) {
    const form = node(id);
    const event = { currentTarget: form, submitter, preventDefault() {} };
    const pending = form.listeners.submit(event);
    event.currentTarget = null;
    await pending;
    assert.equal(form.wasReset, true);
    assert.notEqual(node("message").className, "error");
  }
  assert.ok(requests.some((request) => request.url === "/api/creatives?mine=1"));
});
