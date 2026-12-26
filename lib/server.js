"use strict";

const crypto = require("node:crypto");

function json(res, status, data, headers = {}) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  for (const [name, value] of Object.entries(headers)) res.setHeader(name, value);
  res.end(JSON.stringify(data));
}

function method(req, res, allowed) {
  if (allowed.includes(req.method)) return false;
  res.setHeader("Allow", allowed.join(", "));
  json(res, 405, { error: "Method not allowed." });
  return true;
}

function env(name) {
  const value = process.env[name];
  if (!value) throw Object.assign(new Error(`Server configuration is missing ${name}.`), { configName: name });
  return value;
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").map((part) => {
    const index = part.indexOf("=");
    if (index < 0) return ["", ""];
    return [part.slice(0, index).trim(), decodeURIComponent(part.slice(index + 1).trim())];
  }).filter(([key]) => key));
}

function cookie(name, value, maxAge) {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;
}

function clearCookie(name) {
  return `${name}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;
}

async function supabase(path, options = {}) {
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const serviceKey = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      ...(options.headers || {}),
    },
  });
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!response.ok) {
    const error = new Error(data?.message || data?.hint || "Database request failed.");
    error.status = response.status;
    if (typeof data?.code === "string" && /^(?:[A-Z0-9]{5}|PGRST[0-9]{3})$/.test(data.code)) error.providerCode = data.code;
    throw error;
  }
  return { data, response };
}

async function authenticateAdmin(req, res) {
  assertSameOrigin(req);
  const cookies = parseCookies(req);
  let token = cookies.zova_admin_access;
  if (!token) throw Object.assign(new Error("Admin sign-in is required."), { status: 401 });
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const anonKey = env("SUPABASE_ANON_KEY");
  let response = await fetch(`${base}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
  });
  if (!response.ok && cookies.zova_admin_refresh) {
    const refreshed = await fetch(`${base}/auth/v1/token?grant_type=refresh_token`, {
      method: "POST",
      headers: { apikey: anonKey, "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: cookies.zova_admin_refresh }),
    });
    if (refreshed.ok) {
      const session = await refreshed.json();
      token = session.access_token;
      res.setHeader("Set-Cookie", [
        cookie("zova_admin_access", session.access_token, Math.min(session.expires_in || 3600, 3600)),
        cookie("zova_admin_refresh", session.refresh_token, 60 * 60 * 24 * 30),
      ]);
      response = await fetch(`${base}/auth/v1/user`, {
        headers: { apikey: anonKey, Authorization: `Bearer ${token}` },
      });
    }
  }
  if (!response.ok) throw Object.assign(new Error("Admin session expired. Sign in again."), { status: 401 });
  const user = await response.json();
  const adminEmail = env("ADMIN_EMAIL").toLowerCase();
  let role = user.email?.toLowerCase() === adminEmail ? "owner" : null;
  if (!role) {
    const result = await supabase(`/rest/v1/admin_users?select=role&user_id=eq.${encodeURIComponent(user.id)}&active=eq.true&limit=1`);
    role = result.data?.[0]?.role || null;
  }
  if (!role) throw Object.assign(new Error("This account is not an authorised ZOVA administrator."), { status: 403 });
  return { user, role };
}

function randomToken() {
  const token = crypto.randomBytes(32).toString("base64url");
  const digest = crypto.createHash("sha256").update(token).digest("hex");
  return { token, digest };
}

function safeEqualHex(a, b) {
  if (!/^[a-f0-9]+$/i.test(a || "") || !/^[a-f0-9]+$/i.test(b || "")) return false;
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

async function rateLimit(req, scope, limit, windowSeconds) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const address = forwarded || "unknown";
  const secret = env("SUPABASE_SERVICE_ROLE_KEY");
  const key = crypto.createHmac("sha256", secret).update(`${scope}:${address}`).digest("hex");
  const interval = Math.floor(Date.now() / (windowSeconds * 1000)) * windowSeconds;
  const result = await supabase("/rest/v1/rpc/consume_rate_limit", {
    method: "POST",
    body: JSON.stringify({
      p_key: key,
      p_window_start: new Date(interval * 1000).toISOString(),
      p_limit: limit,
    }),
  });
  return result.data === true;
}

function assertSameOrigin(req) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
  const origin = req.headers.origin;
  let allowed = false;
  try { allowed = Boolean(origin) && new URL(origin).origin === new URL(env("APP_URL")).origin; } catch {}
  if (!allowed) {
    throw Object.assign(new Error("Request origin is not authorised."), { status: 403 });
  }
}

function audit(action, entityType, entityId, actor, details = {}) {
  return supabase("/rest/v1/audit_log", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      action,
      entity_type: entityType,
      entity_id: entityId,
      actor_user_id: actor?.id || null,
      actor_email: actor?.email || null,
      details,
    }),
  });
}

function errorResponse(res, error) {
  const status = Number(error.status) >= 400 && Number(error.status) < 500 ? Number(error.status) : 500;
  json(res, status, { error: status === 500 ? "The request could not be completed. Check server configuration and logs." : error.message });
}

module.exports = {
  assertSameOrigin, audit, authenticateAdmin, clearCookie, cookie, env, errorResponse,
  json, method, parseCookies, randomToken, rateLimit, safeEqualHex, supabase,
};
