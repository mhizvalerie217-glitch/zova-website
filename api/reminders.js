"use strict";

const { notifyEmail, notifyWhatsApp, openPayload, sendEmail, sendWhatsApp } = require("../lib/notifications");
const { env, errorResponse, json, method, supabase } = require("../lib/server");

async function alreadyQueued(bookingId, event) {
  const result = await supabase(`/rest/v1/notification_jobs?select=id&booking_id=eq.${bookingId}&event=eq.${event}&limit=1`);
  return Boolean(result.data?.length);
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET"])) return;
  try {
    if (req.headers.authorization !== `Bearer ${env("CRON_SECRET")}`) {
      return json(res, 401, { error: "Unauthorized." });
    }
    let retried = 0;
    const retryJobs = await supabase("/rest/v1/notification_jobs?select=id,channel,recipient,payload,attempts&status=in.(pending,failed,not_configured)&attempts=lt.5&order=created_at.asc&limit=25");
    for (const job of retryJobs.data || []) {
      try {
        const payload = openPayload(job.payload);
        const result = job.channel === "email"
          ? await sendEmail({ to: job.recipient, subject: payload.subject, text: payload.text })
          : await sendWhatsApp({ to: job.recipient, templateName: payload.templateName, parameters: payload.parameters || [] });
        await supabase(`/rest/v1/notification_jobs?id=eq.${job.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            status: result.status,
            attempts: result.status === "not_configured" ? job.attempts : job.attempts + 1,
            last_error: null,
            last_attempt_at: new Date().toISOString(),
          }),
        });
      } catch (error) {
        await supabase(`/rest/v1/notification_jobs?id=eq.${job.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            status: "failed",
            attempts: job.attempts + 1,
            last_error: error.message,
            last_attempt_at: new Date().toISOString(),
          }),
        });
      }
      retried += 1;
    }
    const result = await supabase("/rest/v1/bookings?select=id,reference,customer_name,customer_email,customer_phone,whatsapp_opt_in,status,payment_status,event_start,duration_hours,deposit_deadline,balance_deadline&status=in.(approved,awaiting_deposit,confirmed)&order=event_start.asc&limit=500");
    let notified = 0;
    for (const booking of result.data || []) {
      const now = Date.now();
      if (booking.payment_status === "deposit_due" && booking.deposit_deadline) {
        const remaining = new Date(booking.deposit_deadline).getTime() - now;
        if (remaining <= 6 * 60 * 60 * 1000 && remaining > -24 * 60 * 60 * 1000
          && !(await alreadyQueued(booking.id, "deposit_due_reminder"))) {
          await notifyEmail(booking.id, "deposit_due_reminder", booking.customer_email,
            `ZOVA deposit deadline: ${booking.reference}`,
            `Your 60% deposit is due soon for booking ${booking.reference}. Contact ZOVA if you need help.`);
          notified += 1;
        }
        await supabase(`/rest/v1/api_rate_limits?window_start=lt.${encodeURIComponent(new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString())}`, {
          method: "DELETE",
          headers: { Prefer: "return=minimal" },
        });
      }
      if (booking.payment_status === "deposit_paid" && booking.event_start) {
        const eventEnd = new Date(booking.event_start).getTime() + Number(booking.duration_hours) * 3600000;
        if (eventEnd <= now) {
          await supabase(`/rest/v1/bookings?id=eq.${booking.id}&payment_status=eq.deposit_paid`, {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({
              payment_status: "balance_due",
              balance_deadline: new Date(eventEnd + 24 * 3600000).toISOString(),
              updated_at: new Date().toISOString(),
            }),
          });
          booking.payment_status = "balance_due";
        }
      }
      if (booking.payment_status === "balance_due" && booking.event_start) {
        const eventEnd = new Date(booking.event_start).getTime() + Number(booking.duration_hours) * 3600000;
        if (eventEnd <= now && !(await alreadyQueued(booking.id, "balance_due"))) {
          await Promise.all([
            notifyEmail(booking.id, "balance_due", booking.customer_email,
              `ZOVA balance due: ${booking.reference}`,
              `Your remaining 40% balance for booking ${booking.reference} is due within 24 hours after the event.`),
            notifyWhatsApp(booking.id, "balance_due", booking.whatsapp_opt_in ? booking.customer_phone : null,
              process.env.WHATSAPP_TEMPLATE_BALANCE_DUE, [booking.reference]),
          ]);
          notified += 1;
        }
      }
    }
    json(res, 200, { processed: (result.data || []).length, notificationsCreated: notified, notificationRetries: retried });
  } catch (error) {
    errorResponse(res, error);
  }
};
