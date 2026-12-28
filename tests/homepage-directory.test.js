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
  });
  const directory = createNode("div");
  vm.runInNewContext(`${directoryFunction}\nrenderDirectory();`, {
    creatives,
    document: { getElementById: () => directory, createElement: createNode },
  });
  return directory;
}

test("homepage directory shows approved creative information as text", () => {
  const directory = render([{ display_name: "<Test Creative>", services: ["photography", "editing"] }]);
  const card = directory.children[0];
  assert.equal(card.tag, "article");
  assert.equal(card.children[1].textContent, "<Test Creative>");
  assert.equal(card.children[2].textContent, "Photography · Video editing");
  assert.equal(card.children[3].href, "#booking");
});

test("homepage directory explains when no approved creatives are available", () => {
  const directory = render([]);
  assert.match(directory.children[0].textContent, /No approved creatives/);
});
