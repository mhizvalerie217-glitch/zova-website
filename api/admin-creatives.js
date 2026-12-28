"use strict";

const { authenticateAdmin, errorResponse, json, method, rateLimit, supabase } = require("../lib/server");

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET", "PATCH"])) return;
  try {
    const { user } = await authenticateAdmin(req, res);
    if (!(await rateLimit(req, "admin-creatives", 60, 900))) return json(res, 429, { error: "Too many requests. Try again later." });
    if (req.method === "GET") {
      const result = await supabase("/rest/v1/creative_profiles?select=user_id,display_name,services,status,created_at&order=created_at.desc");
      return json(res, 200, { creatives: result.data || [] });
    }
    const { userId, status } = req.body || {};
    if (typeof userId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(userId)
      || !["approved", "suspended", "rejected"].includes(status)) {
      return json(res, 400, { error: "Select a valid creative and decision." });
    }
    await supabase("/rest/v1/rpc/review_creative_profile", {
      method: "POST",
      body: JSON.stringify({ p_user_id: userId, p_status: status, p_actor_id: user.id, p_actor_email: user.email }),
    });
    return json(res, 200, { updated: true });
  } catch (error) {
    errorResponse(res, error);
  }
};
