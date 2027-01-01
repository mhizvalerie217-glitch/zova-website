"use strict";

const { DEFAULT_PRICING } = require("../lib/pricing");
const { audit, authenticateAdmin, errorResponse, json, method, rateLimit, supabase } = require("../lib/server");

const KEYS = Object.keys(DEFAULT_PRICING);

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET", "PUT"])) return;
  try {
    const { user, role } = await authenticateAdmin(req, res);
    if (!(await rateLimit(req, "admin-pricing", 30, 60))) return json(res, 429, { error: "Too many pricing requests. Please try again shortly." });
    if (req.method === "GET") {
      const result = await supabase("/rest/v1/pricing_config?select=rates,version,updated_at,updated_by&id=eq.1&limit=1");
      const config = result.data?.[0];
      return json(res, 200, config ? { ...config, rates: { ...DEFAULT_PRICING, ...config.rates } } : {});
    }
    if (role !== "owner") return json(res, 403, { error: "Only the main administrator can change prices." });
    const rates = req.body?.rates;
    if (!rates || typeof rates !== "object" || Object.keys(rates).some((key) => !KEYS.includes(key))) {
      return json(res, 400, { error: "The pricing form contains unknown fields." });
    }
    const next = {};
    for (const key of KEYS) {
      const value = Number(rates[key]);
      if (!Number.isSafeInteger(value) || value < 0 || value > 100000000) {
        return json(res, 400, { error: `Enter a valid whole-naira amount for ${key}.` });
      }
      next[key] = value;
    }
    for (const key of ["eventPackageIncludedHours", "romanticPackageIncludedHours"]) {
      if (next[key] < 1 || next[key] > 24) return json(res, 400, { error: `${key} must be between 1 and 24 hours.` });
    }
    const existing = await supabase("/rest/v1/pricing_config?select=version&id=eq.1&limit=1");
    const version = (existing.data?.[0]?.version || 0) + 1;
    await supabase("/rest/v1/pricing_config?id=eq.1", {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ rates: next, version, updated_at: new Date().toISOString(), updated_by: user.id }),
    });
    await audit("pricing_updated", "pricing_config", "1", user, { version });
    json(res, 200, { rates: next, version });
  } catch (error) {
    errorResponse(res, error);
  }
};
