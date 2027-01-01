"use strict";

const { errorResponse, json, method, rateLimit, supabase } = require("../lib/server");
const crypto = require("node:crypto");

function hashToken(token) {
  return crypto.createHash("sha256").update(token).digest("hex");
}

function currentPaymentStatus(booking, nowMs = Date.now()) {
  if (booking.status !== "confirmed" || booking.payment_status !== "deposit_paid" || !booking.event_start) {
    return booking;
  }
  const eventEnd = new Date(booking.event_start).getTime() + Number(booking.duration_hours) * 3600000;
  if (eventEnd > nowMs) return booking;
  return {
    ...booking,
    payment_status: "balance_due",
    balance_deadline: booking.balance_deadline || new Date(eventEnd + 24 * 60 * 60 * 1000).toISOString(),
  };
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    if (!(await rateLimit(req, "booking-track", 30, 900))) return json(res, 429, { error: "Too many tracking attempts. Please try again later." });
    const token = typeof req.body?.token === "string" ? req.body.token : "";
    if (token.length < 40 || token.length > 100) return json(res, 401, { error: "Tracking link is invalid or expired." });
    const digest = hashToken(token);
    const access = await supabase(`/rest/v1/booking_access_tokens?select=booking_id,expires_at,revoked_at&token_hash=eq.${digest}&limit=1`);
    const credential = access.data?.[0];
    if (!credential || credential.revoked_at || new Date(credential.expires_at).getTime() <= Date.now()) {
      return json(res, 401, { error: "Tracking link is invalid or expired. Contact ZOVA to request a new link." });
    }
    const [bookingResult, messagesResult, paymentsResult] = await Promise.all([
      supabase(`/rest/v1/bookings?select=reference,event_type,event_start,location,duration_hours,attendees_count,coverage_count,coverage_category,services,booking_mode,price_total_naira,price_snapshot,status,payment_status,payment_model,deposit_deadline,balance_deadline,created_at,creative:creative_profiles(display_name)&id=eq.${credential.booking_id}&limit=1`),
      supabase(`/rest/v1/booking_messages?select=body,created_at&booking_id=eq.${credential.booking_id}&visibility=eq.customer&order=created_at.desc`),
      supabase(`/rest/v1/payments?select=purpose,amount_kobo,status,authorization_url,created_at&booking_id=eq.${credential.booking_id}&order=created_at.desc`),
    ]);
    const booking = bookingResult.data?.[0];
    if (!booking) return json(res, 404, { error: "Booking not found." });
    const { price_snapshot, ...publicBooking } = booking;
    json(res, 200, {
      booking: currentPaymentStatus({ ...publicBooking, editedPictureCount: price_snapshot?.editedPictureCount ?? 0 }),
      messages: messagesResult.data || [],
      payments: (paymentsResult.data || []).map((payment) => ({
        purpose: payment.purpose,
        amountNaira: payment.amount_kobo / 100,
        status: payment.status,
        paymentLink: payment.status === "pending" ? payment.authorization_url : null,
        createdAt: payment.created_at,
      })),
    });
  } catch (error) {
    errorResponse(res, error);
  }
};

module.exports.currentPaymentStatus = currentPaymentStatus;
