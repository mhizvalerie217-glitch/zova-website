"use strict";

const { assertSameOrigin, clearCookie, cookie, env, errorResponse, json, method, parseCookies, rateLimit, supabase } = require("../lib/server");
const { notifyEmail } = require("../lib/notifications");

const services = new Set(["photography", "videography", "editing", "content_creation"]);
const maxPhotoBytes = 1024 * 1024;

function photoUrl(path, updatedAt) {
  if (!path) return null;
  return `${env("SUPABASE_URL").replace(/\/$/, "")}/storage/v1/object/public/zova-profile-photos/${encodeURIComponent(path)}?v=${encodeURIComponent(updatedAt || "")}`;
}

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
      const result = await supabase("/rest/v1/creative_profiles?select=user_id,display_name,services,photo_path,photo_updated_at&status=eq.approved&order=display_name.asc");
      return json(res, 200, { creatives: (result.data || []).map(({ photo_path, photo_updated_at, ...profile }) => ({
        ...profile, photo_url: photoUrl(photo_path, photo_updated_at),
      })) });
    }
    if (req.method === "GET") {
      const user = await identity(req);
      const result = await supabase(`/rest/v1/creative_profiles?select=display_name,services,status,photo_path,photo_updated_at,payout_bank_name,payout_account_last4,paystack_recipient_code,pending_paystack_recipient_code&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
      const profile = result.data?.[0];
      return json(res, 200, { email: user.email, profile: profile ? {
        display_name: profile.display_name, services: profile.services, status: profile.status,
        photo_url: photoUrl(profile.photo_path, profile.photo_updated_at),
        payout_bank_name: profile.payout_bank_name, payout_account_last4: profile.payout_account_last4,
        has_payout_account: Boolean(profile.paystack_recipient_code),
        pending_paystack_recipient: Boolean(profile.pending_paystack_recipient_code),
      } : null });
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
    if (body.action === "profile_photo") {
      const user = await identity(req);
      const profile = await supabase(`/rest/v1/creative_profiles?select=status&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
      if (profile.data?.[0]?.status !== "approved") return json(res, 403, { error: "Only an approved creative can add a profile picture." });
      const encoded = body.image;
      if (typeof encoded !== "string" || encoded.length > Math.ceil(maxPhotoBytes / 3) * 4
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
        return json(res, 400, { error: "Choose a JPEG image smaller than 1 MB." });
      }
      const image = Buffer.from(encoded, "base64");
      if (image.length < 4 || image.length > maxPhotoBytes || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff) {
        return json(res, 400, { error: "Choose a valid JPEG image smaller than 1 MB." });
      }
      const path = `${user.id}.jpg`;
      const response = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/storage/v1/object/zova-profile-photos/${encodeURIComponent(path)}`, {
        method: "POST",
        headers: {
          apikey: env("SUPABASE_SERVICE_ROLE_KEY"),
          Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}`,
          "Content-Type": "image/jpeg",
          "x-upsert": "true",
        },
        body: image,
      });
      if (!response.ok) throw Object.assign(new Error("Could not save your profile picture. Please try again."), { status: 502 });
      const updatedAt = new Date().toISOString();
      await supabase(`/rest/v1/creative_profiles?user_id=eq.${encodeURIComponent(user.id)}&status=eq.approved`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ photo_path: path, photo_updated_at: updatedAt }),
      });
      return json(res, 200, { message: "Your profile picture has been updated." });
    }
    if (body.action === "payout_account") {
      const user = await identity(req);
      const profile = await supabase(`/rest/v1/creative_profiles?select=status&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
      if (profile.data?.[0]?.status !== "approved") return json(res, 403, { error: "Only an approved creative can set up a payout account." });
      const bankCode = typeof body.bankCode === "string" ? body.bankCode.trim() : "";
      const accountNumber = typeof body.accountNumber === "string" ? body.accountNumber.trim() : "";
      if (!/^[0-9]{2,10}$/.test(bankCode) || !/^[0-9]{10}$/.test(accountNumber)) {
        return json(res, 400, { error: "Enter the bank code and 10-digit Nigerian account number." });
      }
      const key = env("PAYSTACK_SECRET_KEY");
      const resolvedResponse = await fetch(`https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`, {
        headers: { Authorization: `Bearer ${key}` },
      });
      const resolved = await resolvedResponse.json();
      if (!resolvedResponse.ok || !resolved.status || !resolved.data?.account_name) {
        return json(res, 400, { error: "Paystack could not verify this bank account. Check the details and try again." });
      }
      const recipientResponse = await fetch("https://api.paystack.co/transferrecipient", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "nuban", name: resolved.data.account_name, account_number: accountNumber,
          bank_code: bankCode, currency: "NGN",
        }),
      });
      const recipient = await recipientResponse.json();
      if (!recipientResponse.ok || !recipient.status || !recipient.data?.recipient_code) {
        return json(res, 502, { error: "Paystack could not register the verified payout account." });
      }
      await supabase(`/rest/v1/creative_profiles?user_id=eq.${encodeURIComponent(user.id)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          pending_paystack_recipient_code: recipient.data.recipient_code,
          pending_payout_bank_name: resolved.data.bank_name || "",
          pending_payout_account_last4: accountNumber.slice(-4),
          payout_details_updated_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }),
      });
      return json(res, 202, { message: "Paystack verified the account. ZOVA must approve it before payouts can be sent." });
    }
    return json(res, 400, { error: "Invalid action." });
  } catch (error) {
    errorResponse(res, error);
  }
};
