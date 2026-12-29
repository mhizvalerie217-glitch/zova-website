"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("recovery form submits securely without first signing in", async () => {
  const html = fs.readFileSync(path.join(__dirname, "../admin.html"), "utf8");
  assert.match(html, /<form id="resetForm" method="post" action="\/api\/admin-auth">/);
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const nodes = new Map();
  function node(id) {
    if (!nodes.has(id)) {
      const classes = new Set(["hidden"]);
      nodes.set(id, {
        value: "",
        textContent: "",
        attributes: {},
        setAttribute(name, value) { this.attributes[name] = value; },
        listeners: {},
        classList: {
          add: (name) => classes.add(name),
          remove: (name) => classes.delete(name),
          contains: (name) => classes.has(name),
          toggle: (name, force) => force ? classes.add(name) : classes.delete(name),
        },
        addEventListener(type, handler) { this.listeners[type] = handler; },
        querySelector() { return this.button; },
        button: { disabled: false },
        reset() { node("newPassword").value = ""; node("confirmPassword").value = ""; },
      });
    }
    return nodes.get(id);
  }
  const token = "a".repeat(40);
  let request;
  const context = {
    URLSearchParams,
    document: { getElementById: node },
    location: { hash: `#type=recovery&access_token=${token}`, pathname: "/admin.html", search: "" },
    history: { replaceState() {} },
    fetch: async (url, options) => {
      request = { url, options };
      return { ok: true, json: async () => ({ message: "Password updated." }) };
    },
  };
  vm.runInNewContext(script, context);
  node("showCreatives").listeners.click();
  assert.equal(node("bookingView").classList.contains("hidden"), true);
  assert.equal(node("creativeView").classList.contains("hidden"), false);
  assert.equal(node("showCreatives").attributes["aria-pressed"], "true");
  node("showBookings").listeners.click();
  assert.equal(node("bookingView").classList.contains("hidden"), false);
  assert.equal(node("creativeView").classList.contains("hidden"), true);
  const form = node("resetForm");
  assert.equal(typeof form.listeners.submit, "function");
  node("newPassword").value = "sample-password";
  node("confirmPassword").value = "different-password";
  let prevented = false;
  const event = { currentTarget: form, preventDefault() { prevented = true; } };
  await form.listeners.submit(event);
  assert.equal(prevented, true);
  assert.equal(request, undefined);
  assert.match(node("resetMessage").textContent, /do not match/);

  node("confirmPassword").value = "sample-password";
  const submission = form.listeners.submit(event);
  event.currentTarget = null;
  await submission;
  assert.equal(request.url, "/api/admin-auth");
  assert.equal(request.options.method, "PATCH");
  assert.deepEqual(JSON.parse(request.options.body), { token, password: "sample-password" });
  assert.equal(node("resetPanel").classList.contains("hidden"), true);
  assert.equal(node("loginPanel").classList.contains("hidden"), false);
  assert.match(node("loginMessage").textContent, /Password set/);
  assert.equal(node("newPassword").value, "");
  assert.equal(node("confirmPassword").value, "");
  assert.equal(form.button.disabled, false);
});
