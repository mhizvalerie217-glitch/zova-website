"use strict";

const crypto = require("node:crypto");
const { env, supabase } = require("./server");

function encryptionKey() {
  return crypto.createHash("sha256").update(env("SUPABASE_SERVICE_ROLE_KEY")).digest();
}

function sealPayload(payload) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    encrypted: true,
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    body: encrypted.toString("base64url"),
  };
}

function openPayload(payload) {
  if (!payload?.encrypted) return payload;
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(payload.iv, "base64url"));
  decipher.setAuthTag(Buffer.from(payload.tag, "base64url"));
  const clear = Buffer.concat([
    decipher.update(Buffer.from(payload.body, "base64url")),
    decipher.final(),
  ]).toString("utf8");
  return JSON.parse(clear);
}

async function sendEmail({ to, subject, text, html }) {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.ZOVA_FROM_EMAIL;
  if (!key || !from) return { status: "not_configured" };
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [to], subject, text, ...(html ? { html } : {}) }),
  });
  if (!response.ok) throw new Error(`Email delivery failed with HTTP ${response.status}.`);
  return { status: "sent" };
}

async function sendWhatsApp({ to, templateName, parameters }) {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  const version = process.env.WHATSAPP_GRAPH_VERSION;
  if (!token || !phoneId || !version || !templateName) return { status: "not_configured" };
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to,
      type: "template",
      template: {
        name: templateName,
        language: { code: process.env.WHATSAPP_TEMPLATE_LANGUAGE || "en" },
        components: [{
          type: "body",
          parameters: parameters.map((text) => ({ type: "text", text: String(text) })),
        }],
      },
    }),
  });
  if (!response.ok) throw new Error(`WhatsApp delivery failed with HTTP ${response.status}.`);
  return { status: "sent" };
}

async function enqueue(bookingId, event, channel, recipient, payload) {
  await supabase("/rest/v1/notification_jobs", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ booking_id: bookingId, event, channel, recipient, payload: sealPayload(payload), status: "pending" }),
  });
}

async function notifyEmail(bookingId, event, to, subject, text, html) {
  await enqueue(bookingId, event, "email", to, { subject, text, ...(html ? { html } : {}) });
  try {
    const result = await sendEmail({ to, subject, text, html });
    await supabase(`/rest/v1/notification_jobs?booking_id=eq.${bookingId}&event=eq.${encodeURIComponent(event)}&channel=eq.email&recipient=eq.${encodeURIComponent(to)}&status=eq.pending`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: result.status, attempts: 1, last_attempt_at: new Date().toISOString() }),
    });
    return result;
  } catch (error) {
    await supabase(`/rest/v1/notification_jobs?booking_id=eq.${bookingId}&event=eq.${encodeURIComponent(event)}&channel=eq.email&recipient=eq.${encodeURIComponent(to)}&status=eq.pending`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "failed", attempts: 1, last_error: error.message, last_attempt_at: new Date().toISOString() }),
    });
    return { status: "failed" };
  }
}

async function notifyWhatsApp(bookingId, event, to, templateName, parameters) {
  if (!to) return { status: "not_requested" };
  await enqueue(bookingId, event, "whatsapp", to, { templateName, parameters });
  try {
    const result = await sendWhatsApp({ to, templateName, parameters });
    await supabase(`/rest/v1/notification_jobs?booking_id=eq.${bookingId}&event=eq.${encodeURIComponent(event)}&channel=eq.whatsapp&recipient=eq.${encodeURIComponent(to)}&status=eq.pending`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: result.status, attempts: 1, last_attempt_at: new Date().toISOString() }),
    });
    return result;
  } catch (error) {
    await supabase(`/rest/v1/notification_jobs?booking_id=eq.${bookingId}&event=eq.${encodeURIComponent(event)}&channel=eq.whatsapp&recipient=eq.${encodeURIComponent(to)}&status=eq.pending`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ status: "failed", attempts: 1, last_error: error.message, last_attempt_at: new Date().toISOString() }),
    });
    return { status: "failed" };
  }
}

function appUrl(path) {
  return `${env("APP_URL").replace(/\/$/, "")}${path}`;
}

module.exports = { appUrl, notifyEmail, notifyWhatsApp, openPayload, sendEmail, sendWhatsApp };
