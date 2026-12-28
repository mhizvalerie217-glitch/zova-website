"use strict";

const { assertSameOrigin, clearCookie, cookie, env, errorResponse, json, method, parseCookies, rateLimit, supabase } = require("../lib/server");

const services = new Set(["photography", "videography", "editing", "content_creation"]);

async function identity(req) {
  const token = parseCookies(req).zova_creative_access;
  if (!token) throw Object.assign(new Error("Creative sign-in is required."), { status: 401 });
  const response = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/auth/v1/user`, {
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw Object.assign(new Error("Creative session expired. Sign in again."), { status: 401 });
  const user = await response.json();
  if (!user.email_confirmed_at) throw Object.assign(new Error("Confirm your email before applying."), { status: 403 });
  return user;
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET", "POST", "DELETE"])) return;
  try {
    if (req.method === "GET" && req.query?.mine !== "1") {
      const result = await supabase("/rest/v1/creative_profiles?select=user_id,display_name,services&status=eq.approved&order=display_name.asc");
      return json(res, 200, { creatives: result.data || [] });
    }
    if (req.method === "GET") {
      const user = await identity(req);
      const result = await supabase(`/rest/v1/creative_profiles?select=display_name,services,status&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
      return json(res, 200, { email: user.email, profile: result.data?.[0] || null });
    }
    assertSameOrigin(req);
    if (req.method === "DELETE") {
      res.setHeader("Set-Cookie", clearCookie("zova_creative_access"));
      return json(res, 200, { signedOut: true });
    }
    if (!(await rateLimit(req, "creative-account", 12, 900))) return json(res, 429, { error: "Too many attempts. Try again later." });
    const body = req.body || {};
    if (body.action === "register" || body.action === "login") {
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const password = typeof body.password === "string" ? body.password : "";
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254 || password.length < 8 || password.length > 256) {
        return json(res, 400, { error: "Enter a valid email and a password of at least 8 characters." });
      }
      const base = env("SUPABASE_URL").replace(/\/$/, "");
      const path = body.action === "register"
        ? `/auth/v1/signup?redirect_to=${encodeURIComponent(`${env("APP_URL").replace(/\/$/, "")}/creative.html`)}`
        : "/auth/v1/token?grant_type=password";
      const response = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { apikey: env("SUPABASE_ANON_KEY"), "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!response.ok) return json(res, 400, { error: body.action === "register" ? "Registration failed. Check your details or sign in." : "Sign-in failed. Check your credentials and confirm your email." });
      if (body.action === "register") return json(res, 200, { message: "Check your email to confirm your account, then sign in and submit your profile." });
      const session = await response.json();
      if (!session.user?.email_confirmed_at || !session.access_token) return json(res, 403, { error: "Confirm your email before signing in." });
      res.setHeader("Set-Cookie", cookie("zova_creative_access", session.access_token, Math.min(session.expires_in || 3600, 3600)));
      return json(res, 200, { message: "Signed in." });
    }
    if (body.action === "apply") {
      const user = await identity(req);
      const name = typeof body.displayName === "string" ? body.displayName.trim() : "";
      const selected = Array.isArray(body.services) ? [...new Set(body.services)] : [];
      if (name.length < 2 || name.length > 100 || !selected.length || selected.some((item) => !services.has(item))) {
        return json(res, 400, { error: "Enter a name and select at least one valid service." });
      }
      await supabase("/rest/v1/creative_profiles", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ user_id: user.id, display_name: name, services: selected }),
      });
      return json(res, 201, { message: "Your profile is pending administrator review." });
    }
    return json(res, 400, { error: "Invalid action." });
  } catch (error) {
    errorResponse(res, error);
  }
};
