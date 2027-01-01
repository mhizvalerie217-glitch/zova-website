"use strict";

const { supabase } = require("./server");

const rateKeys = [
  "photographyFirstPersonPerHour", "photographyAdditionalPersonPerHour",
  "photographyEditedPicture",
  "videographyFirstPersonPerHour", "videographyAdditionalPersonPerHour",
  "eventPackageBase", "eventPackageAdditionalHour",
  "romanticPackageBase", "romanticPackageAdditionalHour", "shortEdit", "longEdit",
];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function applicableRateKeys(services) {
  return rateKeys.filter((key) => {
    if (key.startsWith("photography")) return services.includes("photography");
    if (key.startsWith("videography")) return services.includes("videography");
    if (key === "shortEdit" || key === "longEdit") return services.includes("editing");
    return services.includes("photography") && services.includes("videography");
  });
}

function validRates(rates, services, requireEditedPictureRate = true) {
  return rates && typeof rates === "object" && !Array.isArray(rates)
    && Object.keys(rates).every((key) => rateKeys.includes(key)
      && Number.isSafeInteger(rates[key]) && rates[key] >= 0 && rates[key] <= 100000000)
    && applicableRateKeys(services).every((key) => (!requireEditedPictureRate && key === "photographyEditedPicture") || Object.hasOwn(rates, key));
}

async function bookingRates(creativeId, config, requiredServices, editedPictureCount = 0) {
  if (!creativeId) return { rates: config.rates, creativeRates: null };
  if (typeof creativeId !== "string" || !uuid.test(creativeId)) {
    throw Object.assign(new Error("Select an available creative."), { status: 400 });
  }
  const result = await supabase(`/rest/v1/creative_profiles?select=status,services,rates&user_id=eq.${encodeURIComponent(creativeId)}&limit=1`);
  const profile = result.data?.[0];
  if (!profile || profile.status !== "approved" || !validRates(profile.rates, profile.services, false)
      || !requiredServices.length || !requiredServices.every((item) => profile.services.includes(item))) {
    throw Object.assign(new Error("This creative is unavailable for the selected services or has not set their rates."), { status: 409 });
  }
  if (requiredServices.includes("photography") && editedPictureCount > 0
      && !Object.hasOwn(profile.rates, "photographyEditedPicture")) {
    throw Object.assign(new Error("This photographer has not set a price per edited picture. Choose another creative or select zero pictures."), { status: 409 });
  }
  return { rates: { ...config.rates, ...profile.rates, eventPackageIncludedHours: 4, romanticPackageIncludedHours: 4 }, creativeRates: profile.rates };
}

module.exports = { applicableRateKeys, bookingRates, rateKeys, validRates };
