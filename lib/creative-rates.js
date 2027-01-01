"use strict";

const { supabase } = require("./server");

const rateKeys = [
  "photographyFirstPersonPerHour", "photographyAdditionalPersonPerHour",
  "videographyFirstPersonPerHour", "videographyAdditionalPersonPerHour",
  "eventPackageBase", "eventPackageAdditionalHour",
  "romanticPackageBase", "romanticPackageAdditionalHour", "shortEdit", "longEdit",
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function validRates(rates) {
  return rates && typeof rates === "object" && !Array.isArray(rates)
    && Object.keys(rates).length === rateKeys.length
    && rateKeys.every((key) => Number.isSafeInteger(rates[key]) && rates[key] >= 0 && rates[key] <= 100000000);
}

async function bookingRates(creativeId, config, requiredServices) {
  if (!creativeId) return { rates: config.rates, creativeRates: null };
  if (typeof creativeId !== "string" || !uuid.test(creativeId)) {
    throw Object.assign(new Error("Select an available creative."), { status: 400 });
  }
  const result = await supabase(`/rest/v1/creative_profiles?select=status,services,rates&user_id=eq.${encodeURIComponent(creativeId)}&limit=1`);
  const profile = result.data?.[0];
  if (!profile || profile.status !== "approved" || !validRates(profile.rates)
      || !requiredServices.length || !requiredServices.every((item) => profile.services.includes(item))) {
    throw Object.assign(new Error("This creative is unavailable for the selected services or has not set their rates."), { status: 409 });
  }
  return { rates: { ...config.rates, ...profile.rates, eventPackageIncludedHours: 4, romanticPackageIncludedHours: 4 }, creativeRates: profile.rates };
}

module.exports = { bookingRates, rateKeys, validRates };
