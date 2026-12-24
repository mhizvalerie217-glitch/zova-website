const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const elements = new Map();
function element(id) {
  if (!elements.has(id)) elements.set(id, {
    value: '', textContent: '', className: '', hidden: false,
    addEventListener() {},
    querySelector() { return element('submit'); }
  });
  return elements.get(id);
}
const context = vm.createContext({
  document: { getElementById: element },
  window: {},
  FormData: class {
    has() { return false; }
    get() { return null; }
  },
  Intl, Date
});
vm.runInContext(fs.readFileSync('app.js', 'utf8'), context);

function booking(overrides = {}) {
  return {
    photography: false, videography: false, content_creation: false,
    people: 0, duration_minutes: 0,
    vlog_count: 0, youtube_count: 0, event_video_count: 0,
    ...overrides
  };
}

test('coverage prices scale with people and partial hours', () => {
  assert.equal(context.priceBooking(booking({ photography: true, people: 1, duration_minutes: 60 })), 25000);
  assert.equal(context.priceBooking(booking({ videography: true, people: 2, duration_minutes: 90 })), 51000);
  assert.equal(context.priceBooking(booking({ photography: true, videography: true, people: 2, duration_minutes: 90 })), 75000);
});

test('content creation is charged once; editing-only has no in-person fee', () => {
  assert.equal(context.priceBooking(booking({ photography: true, people: 1, duration_minutes: 120, content_creation: true })), 50000);
  assert.equal(context.priceBooking(booking({ vlog_count: 2, youtube_count: 1, event_video_count: 1 })), 60000);
});

test('invalid selections do not receive a price', () => {
  assert.equal(context.priceBooking(booking()), null);
  assert.equal(context.priceBooking(booking({ content_creation: true, vlog_count: 1 })), null);
  assert.equal(context.priceBooking(booking({ photography: true, people: 2, duration_minutes: 65 })), null);
  assert.equal(context.priceBooking(booking({ youtube_count: -1 })), null);
});
