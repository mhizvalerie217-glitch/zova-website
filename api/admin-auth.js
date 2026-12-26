"use strict";

const {
  assertSameOrigin, authenticateAdmin, clearCookie, cookie, env, errorResponse, json,
  method, parseCookies, rateLimit, supabase,
} = require("../lib/server");

module.exports = async function handler(req, res) {
  let stage = "start";
  try {
    if (req.method === "PATCH") {
      assertSameOrigin(req);
      if (!(await rateLimit(req, "admin-password-reset", 8, 900))) return json(res, 429, { error: "Too many attempts. Try again later." });
      const { token, password } = req.body || {};
      if (typeof token !== "string" || token.length < 20 || token.length > 4096
        || typeof password !== "string" || password.length < 8 || password.length > 256) {
        return json(res, 400, { error: "Use a valid reset link and a password of at least 8 characters." });
      }
      const base = env("SUPABASE_URL").replace(/\/$/, "");
      const headers = { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${token}` };
      const identity = await fetch(`${base}/auth/v1/user`, { headers });
      if (!identity.ok) return json(res, 401, { error: "This link is invalid or expired. Request a new reset email." });
      const user = await identity.json();
      if (user.email?.toLowerCase() !== env("ADMIN_EMAIL").toLowerCase()) {
        const admins = await supabase(`/rest/v1/admin_users?select=user_id&user_id=eq.${encodeURIComponent(user.id)}&active=eq.true&limit=1`);
        if (!admins.data?.length) return json(res, 403, { error: "This account is not an authorised ZOVA administrator." });
      }
      const updated = await fetch(`${base}/auth/v1/user`, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      if (!updated.ok) return json(res, 400, { error: "Password could not be updated. Request a new reset email or choose a different password." });
      return json(res, 200, { message: "Password updated. Sign in with your new password." });
    }
    if (req.method === "POST") {
      stage = "check_origin";
      assertSameOrigin(req);
      stage = "rate_limit";
      if (!(await rateLimit(req, "admin-login", 8, 900))) return json(res, 429, { error: "Too many sign-in attempts. Try again later." });
      const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!email || !password || password.length > 256) return json(res, 400, { error: "Enter your admin email and password." });
      const base = env("SUPABASE_URL").replace(/\/$/, "");
      stage = "supabase_sign_in";
      const response = await fetch(`${base}/auth/v1/token?grant_type=password`, {
        method: "POST",
        headers: { apikey: env("SUPABASE_ANON_KEY"), "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) {
        let providerCode;
        let providerReason;
        try {
          const failure = await response.json();
          if (typeof failure.code === "string" && /^[a-z0-9_]{1,60}$/.test(failure.code)) providerCode = failure.code;
          const message = String(failure.msg || failure.message || failure.error_description || "").toLowerCase();
          if (message.includes("invalid api key")) providerReason = "invalid_api_key";
          else if (message.includes("invalid login credentials")) providerReason = "invalid_credentials";
          else if (message.includes("email not confirmed")) providerReason = "email_not_confirmed";
          else if (message.includes("email") && message.includes("not enabled")) providerReason = "email_auth_disabled";
        } catch {
          providerCode = undefined;
        }
        console.error("admin_signin_rejected", JSON.stringify({ status: response.status, providerCode, providerReason }));
        return json(res, 401, { error: "Sign-in failed. Check your credentials." });
      }
      stage = "read_sign_in_response";
      const session = await response.json();
      const userEmail = session.user?.email?.toLowerCase();
      stage = "check_admin_access";
      let role = userEmail === env("ADMIN_EMAIL").toLowerCase() ? "owner" : null;
      if (!role) {
        const admins = await supabase(`/rest/v1/admin_users?select=user_id,role&user_id=eq.${encodeURIComponent(session.user.id)}&active=eq.true&limit=1`);
        if (!admins.data?.length) return json(res, 403, { error: "This account is not an authorised ZOVA administrator." });
        role = admins.data[0].role;
      }
      stage = "set_session_cookies";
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
    return method(req, res, ["GET", "POST", "PATCH", "DELETE"]);
  } catch (error) {
    if (error.status === 403 && error.message === "Request origin is not authorised.") {
      const classifyOrigin = (value) => {
        if (!value) return "missing";
        try {
          const parsed = new URL(value);
          if (parsed.origin === "https://thezovaedits.online") return "zova_domain";
          if (parsed.origin === "https://www.thezovaedits.online") return "zova_www";
          if (parsed.origin === "https://thezovaedits.vercel.app") return "vercel_domain";
          return "other";
        } catch { return "invalid"; }
      };
      console.error("admin_origin_rejected", JSON.stringify({
        method: req.method,
        requestOrigin: classifyOrigin(req.headers.origin),
        configuredOrigin: classifyOrigin(process.env.APP_URL),
      }));
    }
    if (!(Number(error.status) >= 400 && Number(error.status) < 500)) {
      const configName = ["SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_ANON_KEY", "APP_URL", "ADMIN_EMAIL"]
        .includes(error.configName) ? error.configName : undefined;
      const networkCode = typeof error.cause?.code === "string" && /^[A-Z0-9_]{1,30}$/.test(error.cause.code)
        ? error.cause.code : undefined;
      console.error("admin_auth_failure", JSON.stringify({
        method: req.method, stage, status: Number(error.status) || null,
        configName, providerCode: error.providerCode, networkCode,
      }));
    }
    errorResponse(res, error);
  }
};
