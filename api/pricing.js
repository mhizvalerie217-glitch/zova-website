"use strict";

const { DEFAULT_PRICING } = require("../lib/pricing");
const { errorResponse, json, method, supabase } = require("../lib/server");

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET"])) return;
  try {
    const result = await supabase("/rest/v1/pricing_config?select=rates,version&id=eq.1&limit=1");
    const config = result.data?.[0];
    if (!config) throw new Error("Pricing configuration is not installed.");
    const rates = { ...DEFAULT_PRICING, ...config.rates };
    delete rates.transportationAllowance;
    json(res, 200, { rates, version: config.version });
  } catch (error) {
    errorResponse(res, error);
  }
};
