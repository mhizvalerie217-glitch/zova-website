"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { shouldSendBalanceReminder, shouldSendDepositReminder } = require("../lib/reminder-windows");
const { currentPaymentStatus } = require("../api/track");

const DAY = 24 * 60 * 60 * 1000;

test("daily deposit reminder window covers the next day and a missed run", () => {
  const now = Date.parse("2026-12-26T09:00:00Z");
  assert.equal(shouldSendDepositReminder(now + DAY, now), true);
  assert.equal(shouldSendDepositReminder(now - DAY + 1, now), true);
  assert.equal(shouldSendDepositReminder(now - DAY, now), false);
  assert.equal(shouldSendDepositReminder(now + DAY + 1, now), false);
});

test("balance reminder is sent by the daily run before event end", () => {
  const now = Date.parse("2026-12-26T09:00:00Z");
  assert.equal(shouldSendBalanceReminder(now + DAY, now), true);
  assert.equal(shouldSendBalanceReminder(now + DAY + 1, now), false);
  assert.equal(shouldSendBalanceReminder(now - 1, now), true);
});

test("tracking exposes balance as due after event end without cron timing dependency", () => {
  const now = Date.parse("2026-12-26T09:00:00Z");
  const booking = {
    status: "confirmed",
    payment_status: "deposit_paid",
    event_start: new Date(now - 3 * 60 * 60 * 1000).toISOString(),
    duration_hours: 2,
    balance_deadline: null,
  };
  const effective = currentPaymentStatus(booking, now);
  assert.equal(effective.payment_status, "balance_due");
  assert.equal(Date.parse(effective.balance_deadline), now + 23 * 60 * 60 * 1000);
  assert.equal(booking.payment_status, "deposit_paid");
});
