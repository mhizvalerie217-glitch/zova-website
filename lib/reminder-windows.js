"use strict";

const DAY_MS = 24 * 60 * 60 * 1000;

function shouldSendDepositReminder(deadlineMs, nowMs = Date.now()) {
  const remaining = deadlineMs - nowMs;
  return remaining <= DAY_MS && remaining > -DAY_MS;
}

function shouldSendBalanceReminder(eventEndMs, nowMs = Date.now()) {
  return eventEndMs <= nowMs + DAY_MS;
}

module.exports = { shouldSendBalanceReminder, shouldSendDepositReminder };
