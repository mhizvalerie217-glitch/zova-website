"use strict";

const crypto = require("node:crypto");
const { env, parseCookies, supabase } = require("./server");

const CONTENT_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "video/mp4", "video/quicktime", "application/pdf"]);

async function customerBooking(token) {
  if (typeof token !== "string" || token.length < 40 || token.length > 100) {
    throw Object.assign(new Error("Secure tracking link is required."), { status: 401 });
  }
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  const access = await supabase(`/rest/v1/booking_access_tokens?select=booking_id,expires_at,revoked_at&token_hash=eq.${hash}&limit=1`);
  const credential = access.data?.[0];
  if (!credential || credential.revoked_at || Date.parse(credential.expires_at) <= Date.now()) {
    throw Object.assign(new Error("Tracking link is invalid or expired."), { status: 401 });
  }
  const result = await supabase(`/rest/v1/bookings?select=*&id=eq.${credential.booking_id}&limit=1`);
  if (!result.data?.[0]) throw Object.assign(new Error("Booking not found."), { status: 404 });
  return result.data[0];
}

async function creativeIdentity(req) {
  const token = parseCookies(req).zova_creative_access;
  if (!token) throw Object.assign(new Error("Creative sign-in is required."), { status: 401 });
  const response = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/auth/v1/user`, {
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw Object.assign(new Error("Creative session expired. Sign in again."), { status: 401 });
  const user = await response.json();
  const profile = await supabase(`/rest/v1/creative_profiles?select=status&user_id=eq.${encodeURIComponent(user.id)}&limit=1`);
  if (!profile.data?.[0]) throw Object.assign(new Error("Creative profile is not available."), { status: 403 });
  return { ...user, creativeStatus: profile.data[0].status };
}

function safePath(path) {
  return path.split("/").map(encodeURIComponent).join("/");
}

async function createEvidenceUpload(bookingId, actor, role, type, contentType) {
  const accepted = role === "customer" ? type === "complaint" : ["delivery", "handover", "completion", "response"].includes(type);
  if (!accepted || !CONTENT_TYPES.has(contentType)) {
    throw Object.assign(new Error("Select an allowed evidence type and image, video or PDF."), { status: 400 });
  }
  const segment = role === "customer" ? "customer" : actor.id;
  const path = `${bookingId}/${segment}/${crypto.randomUUID()}`;
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const signed = await fetch(`${base}/storage/v1/object/upload/sign/zova-evidence/${safePath(path)}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ upsert: false }),
  });
  const result = await signed.json();
  if (!signed.ok || typeof result.signedURL !== "string") {
    throw Object.assign(new Error("Evidence upload could not be prepared."), { status: 502 });
  }
  const inserted = await supabase("/rest/v1/booking_evidence", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: JSON.stringify({
      booking_id: bookingId, submitted_by: role === "customer" ? null : actor.id,
      submitted_as: role, evidence_type: type, object_path: path, content_type: contentType,
    }),
  });
  const objectUrl = result.signedURL.startsWith("http")
    ? result.signedURL
    : `${base}${result.signedURL.startsWith("/") ? "" : "/"}${result.signedURL}`;
  return { path, evidenceId: inserted.data?.[0]?.id, uploadUrl: objectUrl, token: result.token };
}

async function confirmEvidenceUpload(bookingId, actor, role, path) {
  if (typeof path !== "string" || !path.startsWith(`${bookingId}/${role === "customer" ? "customer/" : `${actor.id}/`}`)) {
    throw Object.assign(new Error("Evidence path does not belong to this booking."), { status: 403 });
  }
  const ownerFilter = role === "customer" ? "submitted_by=is.null" : `submitted_by=eq.${encodeURIComponent(actor.id)}`;
  const result = await supabase(`/rest/v1/booking_evidence?select=id,content_type,upload_state&booking_id=eq.${bookingId}&${ownerFilter}&object_path=eq.${encodeURIComponent(path)}&limit=1`);
  const evidence = result.data?.[0];
  if (!evidence) throw Object.assign(new Error("Evidence upload was not found."), { status: 404 });
  if (evidence.upload_state === "uploaded") return { uploaded: true };
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${base}/storage/v1/object/info/zova-evidence/${safePath(path)}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw Object.assign(new Error("Upload the evidence file before confirming it."), { status: 409 });
  const metadata = await response.json();
  const contentType = metadata.contentType || metadata.mimetype || metadata.metadata?.mimetype;
  if (contentType && contentType !== evidence.content_type) {
    throw Object.assign(new Error("Uploaded file type does not match the declared evidence type."), { status: 400 });
  }
  await supabase(`/rest/v1/booking_evidence?id=eq.${evidence.id}`, {
    method: "PATCH", headers: { Prefer: "return=minimal" }, body: JSON.stringify({ upload_state: "uploaded" }),
  });
  return { uploaded: true };
}

async function createEvidenceDownload(path) {
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${base}/storage/v1/object/sign/zova-evidence/${safePath(path)}`, {
    method: "POST",
    headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: 300 }),
  });
  const result = await response.json();
  if (!response.ok || typeof result.signedURL !== "string") {
    throw Object.assign(new Error("Evidence download could not be prepared."), { status: 502 });
  }
  return result.signedURL.startsWith("http") ? result.signedURL : `${base}${result.signedURL.startsWith("/") ? "" : "/"}${result.signedURL}`;
}

module.exports = {
  CONTENT_TYPES, confirmEvidenceUpload, createEvidenceDownload, createEvidenceUpload,
  creativeIdentity, customerBooking,
};
