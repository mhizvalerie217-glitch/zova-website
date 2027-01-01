"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculatePrice, DEFAULT_PRICING, ceilHours, coverageCategory } = require("../lib/pricing");

test("normal photography and videography use separate per-person hourly rates", () => {
  const photo = calculatePrice({
    bookingMode: "standard",
    services: ["photography"],
    coverageCount: 3,
    coveragePreference: "selected_people",
    durationHours: 1.5,
  });
  assert.equal(photo.hours, 2);
  assert.equal(photo.serviceBaseAmount, 16000);
  assert.equal(photo.coverageAmount, 24000);
  assert.equal(photo.serviceAmount, 40000);
  assert.equal(photo.total, 55000);

  const video = calculatePrice({
    bookingMode: "standard",
    services: ["videography"],
    coverageCount: 2,
    coveragePreference: "selected_people",
    durationHours: 1,
  });
  assert.equal(video.serviceBaseAmount, 10000);
  assert.equal(video.coverageAmount, 8000);
  assert.equal(video.serviceAmount, 18000);
  assert.equal(video.total, 33000);
});

test("combined service sums both rates and full-event normal coverage counts attendees", () => {
  const result = calculatePrice({
    bookingMode: "standard",
    services: ["photography", "videography"],
    coveragePreference: "everyone",
    attendeeCount: 30,
    coverageCount: 30,
    durationHours: 1,
  });
  assert.equal(result.coverageLabel, "Everyone at the event");
  assert.equal(result.coveredPeople, 30);
  assert.equal(result.serviceBaseAmount, 18000);
  assert.equal(result.coverageAmount, 406000);
  assert.equal(result.serviceAmount, 424000);
  assert.equal(result.total, 439000);
});

test("special package pricing is separate, rounds extra hours up, and includes hidden transport", () => {
  const birthday = calculatePrice({
    bookingMode: "package",
    packageType: "event",
    attendeeCount: 30,
    durationHours: 4.5,
  });
  assert.equal(birthday.serviceAmount, 95000);
  assert.equal(birthday.total, 110000);
  assert.equal(birthday.includedServices.join(","), "photography,videography");

  const date = calculatePrice({
    bookingMode: "package",
    packageType: "romantic",
    attendeeCount: 2,
    durationHours: 5,
  });
  assert.equal(date.serviceAmount, 52000);
  assert.equal(date.total, 67000);
});

test("video editing has its fixed rate and does not add event transportation", () => {
  assert.equal(calculatePrice({ bookingMode: "editing", editType: "short" }).total, 8000);
  assert.equal(calculatePrice({ bookingMode: "editing", editType: "long" }).total, 15000);
});

test("edited pictures add the photographer's per-picture charge to standard and package bookings", () => {
  const rates = { ...DEFAULT_PRICING, photographyEditedPicture: 2000 };
  const photo = calculatePrice({
    bookingMode: "standard", services: ["photography"], coverageCount: 1, durationHours: 1, editedPictureCount: 3,
  }, rates);
  assert.equal(photo.editedPictureAmount, 6000);
  assert.equal(photo.total, 29000);
  const combined = calculatePrice({
    bookingMode: "standard", services: ["photography", "videography"], coverageCount: 1, durationHours: 1, editedPictureCount: 3,
  }, rates);
  assert.equal(combined.total, 39000);
  const pack = calculatePrice({
    bookingMode: "package", packageType: "event", attendeeCount: 2, durationHours: 4, editedPictureCount: 3,
  }, rates);
  assert.equal(pack.serviceBaseAmount, 80000);
  assert.equal(pack.total, 101000);
  assert.equal(calculatePrice({ bookingMode: "standard", services: ["photography"], coverageCount: 1, durationHours: 1, editedPictureCount: 2 }).total, 36600);
});

test("edited-picture counts must be valid and require photography", () => {
  const input = { bookingMode: "standard", services: ["photography"], coverageCount: 1, durationHours: 1 };
  for (const editedPictureCount of [-1, 0.5, 10001, "2", null]) {
    assert.throws(() => calculatePrice({ ...input, editedPictureCount }), /whole number of edited pictures/);
  }
  assert.equal(calculatePrice({ ...input, editedPictureCount: 0 }).total, 23000);
  assert.throws(() => calculatePrice({ ...input, services: ["videography"], editedPictureCount: 1 }), /photography booking/);
  assert.throws(() => calculatePrice({ bookingMode: "editing", editType: "short", editedPictureCount: 1 }), /photography booking/);
});

test("coverage categories use the requested attendee-count boundaries", () => {
  assert.equal(coverageCategory(1, false), "Single-person");
  assert.equal(coverageCategory(2, false), "Couple");
  assert.equal(coverageCategory(5, false), "Small group (3–5)");
  assert.equal(coverageCategory(10, false), "Group (6–10)");
  assert.equal(coverageCategory(11, false), "Large group (11+)");
  assert.equal(coverageCategory(30, true), "Full-event coverage");
});

test("rounds partial event durations up to the next whole hour", () => {
  assert.equal(ceilHours(2.5), 3);
  assert.throws(() => ceilHours(0), /positive number/);
  assert.equal(DEFAULT_PRICING.transportationAllowance, 15000);
});

test("rejects totals outside the supported booking and payment range", () => {
  assert.throws(() => calculatePrice({
    bookingMode: "standard",
    services: ["photography"],
    coverageCount: 10000,
    durationHours: 48,
  }, {
    ...DEFAULT_PRICING,
    photographyAdditionalPersonPerHour: 100000000,
  }), /exceeds the supported booking limit/);
});

test("content creation is a flat two-video price plus transport", () => {
  const input = { bookingMode: "standard", services: ["content_creation"], durationHours: 1 };
  assert.equal(calculatePrice({ ...input, editType: "short" }).total, 55000);
  assert.equal(calculatePrice({ ...input, editType: "long", durationHours: 2 }).total, 115000);
  assert.throws(() => calculatePrice({ ...input, editType: "short", durationHours: 2.5 }), /up to 2 hours/);
  assert.throws(() => calculatePrice(input), /two short videos or two long videos/);
  assert.throws(() => calculatePrice({ ...input, editType: "short", services: ["content_creation", "photography"] }));
});
