"use strict";

const DEFAULT_PRICING = Object.freeze({
  photographyFirstPersonPerHour: 8000,
  photographyAdditionalPersonPerHour: 6000,
  photographyEditedPicture: 6800,
  videographyFirstPersonPerHour: 10000,
  videographyAdditionalPersonPerHour: 8000,
  transportationAllowance: 15000,
  eventPackageBase: 80000,
  eventPackageIncludedHours: 4,
  eventPackageAdditionalHour: 15000,
  romanticPackageBase: 40000,
  romanticPackageIncludedHours: 4,
  romanticPackageAdditionalHour: 12000,
  shortEdit: 8000,
  longEdit: 15000,
  contentShortVideos: 40000,
  contentLongVideos: 100000,
});

const SERVICE_LABELS = {
  photography: "Photography",
  videography: "Videography",
  editing: "Video editing",
};
const MAX_BOOKING_PRICE_NAIRA = 1_000_000_000;

function finalPrice(serviceAmount, transportation) {
  const total = serviceAmount + transportation;
  if (!Number.isSafeInteger(total) || total > MAX_BOOKING_PRICE_NAIRA) {
    throw new Error("The calculated price exceeds the supported booking limit.");
  }
  return total;
}

function positiveNumber(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    throw new Error(`${name} must be a positive number.`);
  }
  return number;
}

function ceilHours(value) {
  const hours = positiveNumber(value, "Duration");
  if (hours > 48) throw new Error("Bookings can be up to 48 hours long.");
  return Math.ceil(hours);
}

function coverageCategory(count, fullEvent) {
  if (fullEvent) return "Full-event coverage";
  if (count === 1) return "Single-person";
  if (count === 2) return "Couple";
  if (count <= 5) return "Small group (3–5)";
  if (count <= 10) return "Group (6–10)";
  return "Large group (11+)";
}

function editedPictures(input, rates, includesPhotography) {
  const count = input.editedPictureCount === undefined ? 0 : input.editedPictureCount;
  if (!Number.isSafeInteger(count) || count < 0 || count > 10000 || (!includesPhotography && count !== 0)) {
    throw new Error("Enter a whole number of edited pictures between 0 and 10,000 for a photography booking.");
  }
  const rate = rates.photographyEditedPicture;
  if (count > 0 && (!Number.isSafeInteger(rate) || rate < 0)) {
    throw new Error("Edited-picture pricing is not configured.");
  }
  return { editedPictureCount: count, editedPictureAmount: count ? count * rate : 0 };
}

function calculatePrice(input, rates = DEFAULT_PRICING) {
  const transportation = Number(rates.transportationAllowance);
  if (!Number.isSafeInteger(transportation) || transportation < 0) {
    throw new Error("Transportation allowance must be a non-negative whole number.");
  }

  if (input.bookingMode === "editing") {
    editedPictures(input, rates, false);
    const editRate = input.editType === "short"
      ? Number(rates.shortEdit)
      : input.editType === "long"
        ? Number(rates.longEdit)
        : NaN;
    if (!Number.isSafeInteger(editRate) || editRate < 0) {
      throw new Error("Select a valid video-editing option.");
    }
    return {
      total: finalPrice(editRate, 0),
      serviceAmount: editRate,
      serviceBaseAmount: editRate,
      coverageAmount: 0,
      transportation: 0,
      hours: 0,
      serviceLabel: input.editType === "short"
        ? "Short vlog edit (30 seconds–2 minutes)"
        : "Long vlog / YouTube video edit (over 2 minutes)",
      coverageLabel: "Video editing (not event coverage)",
      coveredPeople: 0,
      includedServices: ["editing"],
    };
  }

  if (input.bookingMode === "package") {
    const hours = ceilHours(input.durationHours);
    const attendees = positiveNumber(input.attendeeCount, "Event attendance");
    if (!Number.isSafeInteger(attendees)) throw new Error("Event attendance must be a whole number.");
    const packageConfig = input.packageType === "event"
      ? {
          base: Number(rates.eventPackageBase),
          includedHours: Number(rates.eventPackageIncludedHours),
          extraHour: Number(rates.eventPackageAdditionalHour),
          label: "Birthday / wedding full-event package",
        }
      : input.packageType === "romantic"
        ? {
            base: Number(rates.romanticPackageBase),
            includedHours: Number(rates.romanticPackageIncludedHours),
            extraHour: Number(rates.romanticPackageAdditionalHour),
            label: "Proposal / romantic-date full-event package",
          }
        : null;
    if (!packageConfig) throw new Error("Select a valid full-event package.");
    if (![packageConfig.base, packageConfig.includedHours, packageConfig.extraHour]
      .every(Number.isSafeInteger) || packageConfig.base < 0 || packageConfig.includedHours < 1 || packageConfig.extraHour < 0) {
      throw new Error("The selected package pricing is not configured correctly.");
    }
    const extraHours = Math.max(0, hours - packageConfig.includedHours);
    const pictures = editedPictures(input, rates, true);
    const serviceBaseAmount = packageConfig.base + extraHours * packageConfig.extraHour;
    const serviceAmount = serviceBaseAmount + pictures.editedPictureAmount;
    return {
      total: finalPrice(serviceAmount, transportation),
      serviceAmount,
      serviceBaseAmount,
      ...pictures,
      coverageAmount: 0,
      transportation,
      hours,
      packageLabel: packageConfig.label,
      serviceLabel: "Photography + videography",
      coverageLabel: "Everyone at the event",
      coveredPeople: attendees,
      includedServices: ["photography", "videography"],
    };
  }

  if (input.bookingMode === "standard" && Array.isArray(input.services)
      && input.services.length === 1 && input.services[0] === "content_creation") {
    editedPictures(input, rates, false);
    const hours = positiveNumber(input.durationHours, "Duration");
    if (hours > 2) throw new Error("Content creation packages include up to 2 hours.");
    const rate = input.editType === "short" ? Number(rates.contentShortVideos)
      : input.editType === "long" ? Number(rates.contentLongVideos) : NaN;
    if (!Number.isSafeInteger(rate) || rate < 0) throw new Error("Select two short videos or two long videos.");
    return {
      total: finalPrice(rate, transportation), serviceAmount: rate, serviceBaseAmount: rate,
      coverageAmount: 0, transportation, hours: Math.ceil(hours),
      serviceLabel: "Content creation",
      coverageLabel: input.editType === "short" ? "2 short videos" : "2 long videos",
      coveredPeople: 0, includedServices: ["content_creation"],
    };
  }

  const people = positiveNumber(input.coverageCount, "Number of people to capture");
  if (!Number.isSafeInteger(people) || people > 10000) throw new Error("People count must be a whole number up to 10,000.");
  const hours = ceilHours(input.durationHours);
  const services = Array.isArray(input.services)
    ? [...new Set(input.services)]
    : [];
  if (!services.length || services.some((service) => !["photography", "videography"].includes(service))) {
    throw new Error("Select photography, videography, or both.");
  }

  let serviceBaseAmount = 0;
  let coverageAmount = 0;
  for (const service of services) {
    const first = Number(rates[`${service}FirstPersonPerHour`]);
    const additional = Number(rates[`${service}AdditionalPersonPerHour`]);
    if (![first, additional].every(Number.isSafeInteger) || first < 0 || additional < 0) {
      throw new Error(`${SERVICE_LABELS[service]} pricing is not configured correctly.`);
    }
    serviceBaseAmount += first * hours;
    coverageAmount += Math.max(0, people - 1) * additional * hours;
  }

  const pictures = editedPictures(input, rates, services.includes("photography"));
  const serviceAmount = serviceBaseAmount + coverageAmount + pictures.editedPictureAmount;
  const fullEvent = input.coveragePreference === "everyone";
  return {
    total: finalPrice(serviceAmount, transportation),
    serviceAmount,
    serviceBaseAmount,
    coverageAmount,
    ...pictures,
    transportation,
    hours,
    serviceLabel: services.map((service) => SERVICE_LABELS[service]).join(" + "),
    coverageLabel: fullEvent ? "Everyone at the event" : coverageCategory(people, false),
    coveredPeople: people,
    includedServices: services,
  };
}

module.exports = { DEFAULT_PRICING, calculatePrice, ceilHours, coverageCategory };
