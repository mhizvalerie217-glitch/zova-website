"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function render(creatives, selectedCreative = "", requiredServices = []) {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const directoryFunction = html.match(/function renderDirectory\(\) \{[\s\S]*?\n\}\n\nfunction renderCreatives/)[0]
    .replace(/\n\nfunction renderCreatives$/, "");
  const createNode = (tag) => ({
    tag, children: [], attributes: {}, textContent: "",
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, handler) { this[type] = handler; },
    dispatchEvent(event) { this.dispatched = event; },
  });
  const directory = createNode("div");
  const select = createNode("select");
  select.value = selectedCreative;
  const result = vm.runInNewContext(`${directoryFunction}\nrenderDirectory();\n({ directory, select, renderDirectory });`, {
    creatives,
    directory,
    select,
    form: { querySelectorAll: () => requiredServices.map((value) => ({ value })) },
    selectedMode: () => "standard",
    Event: class { constructor(type, options) { this.type = type; this.bubbles = options.bubbles; } },
    document: {
      getElementById: (id) => id === "creativeDirectory" ? directory : select,
      createElement: createNode,
    },
  });
  return result;
}

test("homepage profiles link to details and expose a booking selection control", () => {
  const { directory, select } = render([{
    user_id: "creative-id",
    display_name: "<Test Creative>",
    services: ["photography", "editing"],
    rates: {},
  }]);
  const card = directory.children[0];
  assert.equal(card.tag, "article");
  assert.equal(card.children[0].href, "/profile.html?id=creative-id");
  const details = card.children[1];
  const identity = details.children[0];
  assert.equal(identity.children[0].children[0].textContent, "<Test Creative>");
  assert.equal(identity.children[0].children[0].href, "/profile.html?id=creative-id");
  assert.equal(identity.children[1].attributes["aria-label"], "Select <Test Creative> for your booking");
  assert.equal(identity.children[1].attributes["aria-pressed"], "false");
  assert.equal(details.children[1].textContent, "✓ Verified · ZOVA approved");
  assert.equal(details.children[1].title, "Approved by ZOVA");
  assert.equal(details.children[2].textContent, "Photography · Video editing");
  assert.equal(details.children[3].textContent, "View rates & portfolio →");
  identity.children[1].click();
  assert.equal(select.value, "creative-id");
  assert.equal(select.dispatched.type, "change");
});

test("directory displays an uploaded picture and falls back to the initial if it fails", () => {
  const card = render([{ display_name: "Creative", services: ["editing"], rates: {}, photo_url: "https://example.test/photo" }]).directory.children[0];
  const avatar = card.children[0].children[0];
  assert.equal(avatar.children[0].src, "https://example.test/photo");
  avatar.children[0].error();
  assert.equal(avatar.textContent, "C");
});

test("homepage directory explains when no approved creatives are available", () => {
  const directory = render([]).directory;
  assert.match(directory.children[0].textContent, /No approved creatives/);
});

test("selected profile is reflected by the circular booking control", () => {
  const { directory } = render([{
    user_id: "creative-id",
    display_name: "Creative",
    services: ["photography"],
    rates: {},
  }], "creative-id");
  const button = directory.children[0].children[1].children[0].children[1];
  assert.equal(button.attributes["aria-pressed"], "true");
  assert.match(button.attributes["aria-label"], /Remove Creative from your booking/);
});

test("booking control is disabled when the creative has not set rates for the selected service", () => {
  const { directory } = render([{
    user_id: "creative-id",
    display_name: "Creative",
    services: ["videography"],
    rates: {},
  }], "", ["photography"]);
  const button = directory.children[0].children[1].children[0].children[1];
  assert.equal(button.disabled, true);
});
