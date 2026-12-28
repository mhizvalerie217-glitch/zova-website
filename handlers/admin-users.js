"use strict";

const { appUrl } = require("../lib/notifications");
const { audit, authenticateAdmin, env, errorResponse, json, method, rateLimit, supabase } = require("../lib/server");

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET", "POST", "DELETE"])) return;
  try {
    const { user, role } = await authenticateAdmin(req, res);
    if (!(await rateLimit(req, "admin-user-management", 20, 3600))) return json(res, 429, { error: "Too many admin-access changes. Please try again later." });
    if (role !== "owner") return json(res, 403, { error: "Only the main administrator can manage admin access." });
    if (req.method === "GET") {
      const users = await supabase("/rest/v1/admin_users?select=user_id,email,active,created_at,invited_by&order=created_at.asc");
      return json(res, 200, { admins: users.data || [] });
    }
    if (req.method === "POST") {
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email === env("ADMIN_EMAIL").toLowerCase()) {
        return json(res, 400, { error: "Enter a valid email address for another administrator." });
      }
      const base = env("SUPABASE_URL").replace(/\/$/, "");
      const response = await fetch(`${base}/auth/v1/invite`, {
        method: "POST",
        headers: {
          apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
          Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email, redirect_to: appUrl("/admin.html") }),
      });
      const invited = await response.json();
      if (!response.ok || !invited.id) {
        return json(res, 502, { error: invited.msg || invited.message || "Supabase could not send the admin invitation." });
      }
      await supabase("/rest/v1/admin_users", {
        method: "POST",
        headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
        body: JSON.stringify({ user_id: invited.id, email, role: "admin", active: true, invited_by: user.id }),
      });
      await audit("admin_invited", "admin_user", invited.id, user, { invitedEmail: email });
      return json(res, 201, { invited: true, email });
    }
    const userId = req.body?.userId;
    if (typeof userId !== "string" || userId === user.id) return json(res, 400, { error: "Select a different administrator to deactivate." });
    await supabase(`/rest/v1/admin_users?user_id=eq.${encodeURIComponent(userId)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ active: false }),
    });
    await audit("admin_deactivated", "admin_user", userId, user);
    json(res, 200, { deactivated: true });
  } catch (error) {
    errorResponse(res, error);
  }
};
