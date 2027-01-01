"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function render(creatives) {
  const html = fs.readFileSync(path.join(__dirname, "../index.html"), "utf8");
  const directoryFunction = html.match(/function renderDirectory\(\) \{[\s\S]*?\n\}\n\nfunction renderCreatives/)[0]
    .replace(/\n\nfunction renderCreatives$/, "");
  const createNode = (tag) => ({
    tag, children: [], attributes: {}, textContent: "",
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(type, handler) { this[type] = handler; },
  });
  const directory = createNode("div");
  vm.runInNewContext(`${directoryFunction}\nrenderDirectory();`, {
    creatives,
    document: { getElementById: () => directory, createElement: createNode },
  });
  return directory;
}

test("homepage directory shows approved creative information as text", () => {
  const directory = render([{ user_id: "creative-id", display_name: "<Test Creative>", services: ["photography", "editing"] }]);
  const card = directory.children[0];
  assert.equal(card.tag, "article");
  assert.equal(card.children[1].textContent, "<Test Creative>");
  assert.equal(card.children[2].textContent, "✓ Verified · ZOVA approved");
  assert.equal(card.children[2].title, "Approved by ZOVA");
  assert.equal(card.children[3].textContent, "Photography · Video editing");
  assert.equal(card.children[4].href, "/profile.html?id=creative-id");
});

test("directory displays an uploaded picture and falls back to the initial if it fails", () => {
  const card = render([{ display_name: "Creative", services: ["editing"], photo_url: "https://example.test/photo" }]).children[0];
  const avatar = card.children[0];
  assert.equal(avatar.children[0].src, "https://example.test/photo");
  avatar.children[0].error();
  assert.equal(avatar.textContent, "C");
});

test("homepage directory explains when no approved creatives are available", () => {
  const directory = render([]);
  assert.match(directory.children[0].textContent, /No approved creatives/);
});
