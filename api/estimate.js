"use strict";

const { calculatePrice, DEFAULT_PRICING } = require("../lib/pricing");
const { bookingRates } = require("../lib/creative-rates");
const { errorResponse, json, method, rateLimit, supabase } = require("../lib/server");

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    if (!(await rateLimit(req, "price-estimate", 120, 900))) {
      return json(res, 429, { error: "Too many calculator updates. Please wait a moment and try again." });
    }
    const body = req.body || {};
    const configResult = await supabase("/rest/v1/pricing_config?select=rates,version&id=eq.1&limit=1");
    const config = configResult.data?.[0];
    if (!config) throw new Error("Pricing configuration is not installed.");
    const packageMode = body.bookingMode === "package";
    const editingMode = body.bookingMode === "editing";
    const requiredServices = editingMode ? ["editing"] : packageMode ? ["photography", "videography"] : (Array.isArray(body.services) ? body.services : []);
    const selectedRates = await bookingRates(body.creativeId, config, requiredServices, body.editedPictureCount);
    const attendees = Number(body.attendeesCount);
    if (packageMode
      && ((body.packageType === "event" && !["Birthday", "Wedding"].includes(body.eventType))
        || (body.packageType === "romantic" && !["Proposal", "Romantic date"].includes(body.eventType)))) {
      return json(res, 400, { error: "Choose an occasion that matches the selected full-event package." });
    }
    const estimate = calculatePrice({
      bookingMode: editingMode ? "editing" : packageMode ? "package" : "standard",
      packageType: body.packageType,
      durationHours: body.durationHours,
      attendeeCount: attendees,
      coverageCount: body.coveragePreference === "everyone" || packageMode ? attendees : Number(body.coverageCount),
      coveragePreference: body.coveragePreference,
      services: body.services,
      editType: body.editType,
      editedPictureCount: body.editedPictureCount,
    }, { ...DEFAULT_PRICING, ...selectedRates.rates });
    json(res, 200, {
      totalNaira: estimate.total,
      service: estimate.serviceLabel,
      coverage: estimate.coverageLabel,
      people: estimate.coveredPeople,
      hours: estimate.hours,
      editedPictureCount: estimate.editedPictureCount || 0,
      editedPictureAmount: estimate.editedPictureAmount || 0,
      pricingVersion: config.version,
    });
  } catch (error) {
    if (!error.status) error.status = 400;
    errorResponse(res, error);
  }
};
