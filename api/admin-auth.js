"use strict";

const {
  assertSameOrigin, authenticateAdmin, clearCookie, cookie, env, errorResponse, json,
  method, parseCookies, rateLimit, supabase,
} = require("../lib/server");

module.exports = async function handler(req, res) {
  try {
    if (req.method === "POST") {
      assertSameOrigin(req);
      if (!(await rateLimit(req, "admin-login", 8, 900))) return json(res, 429, { error: "Too many sign-in attempts. Try again later." });
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!email || !password || password.length > 256) return json(res, 400, { error: "Enter your admin email and password." });
      const base = env("SUPABASE_URL").replace(/\/$/, "");
      const response = await fetch(`${base}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: env("SUPABASE_ANON_KEY"), "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) return json(res, 401, { error: "Sign-in failed. Check your credentials." });
      const session = await response.json();
      const userEmail = session.user?.email?.toLowerCase();
      let role = userEmail === env("ADMIN_EMAIL").toLowerCase() ? "owner" : null;
      if (!role) {
        const admins = await supabase(`/rest/v1/admin_users?select=user_id,role&user_id=eq.${encodeURIComponent(session.user.id)}&active=eq.true&limit=1`);
        if (!admins.data?.length) return json(res, 403, { error: "This account is not an authorised ZOVA administrator." });
        role = admins.data[0].role;
      }
      res.setHeader("Set-Cookie", [
        cookie("zova_admin_access", session.access_token, Math.min(session.expires_in || 3600, 3600)),
        cookie("zova_admin_refresh", session.refresh_token, 60 * 60 * 24 * 30),
      ]);
      return json(res, 200, { email: userEmail, role, message: "Signed in." });
    }
    if (req.method === "GET") {
      const admin = await authenticateAdmin(req);
      return json(res, 200, { email: admin.user.email, role: admin.role });
    }
    if (req.method === "DELETE") {
      assertSameOrigin(req);
      res.setHeader("Set-Cookie", [
        clearCookie("zova_admin_access"),
        clearCookie("zova_admin_refresh"),
      ]);
      return json(res, 200, { message: "Signed out." });
    }
    return method(req, res, ["GET", "POST", "DELETE"]);
  } catch (error) {
    errorResponse(res, error);
  }
};
