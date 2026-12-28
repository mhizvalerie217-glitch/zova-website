"use strict";

const { authenticateAdmin, errorResponse, json, method, rateLimit, supabase } = require("../lib/server");
const { calculateRefundAllocation } = require("../lib/refund-allocation");

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    await authenticateAdmin(req, res);
    if (!(await rateLimit(req, "admin-refund-preview", 60, 900))) return json(res, 429, { error: "Too many requests. Try again later." });
    const { bookingId, refundKobo, responsible } = req.body || {};
    if (typeof bookingId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(bookingId)) {
      return json(res, 400, { error: "Select a valid booking." });
    }
    const [bookings, payments] = await Promise.all([
      supabase(`/rest/v1/bookings?select=price_total_naira,payment_status&id=eq.${encodeURIComponent(bookingId)}&limit=1`),
      supabase(`/rest/v1/payments?select=amount_kobo,status&booking_id=eq.${encodeURIComponent(bookingId)}`),
    ]);
    const booking = bookings.data?.[0];
    if (!booking) return json(res, 404, { error: "Booking not found." });
    const rows = payments.data || [];
    const totalKobo = Number(booking.price_total_naira) * 100;
    if (booking.payment_status !== "paid" || !rows.length
      || rows.some((payment) => !["verified", "failed"].includes(payment.status))
      || rows.filter((payment) => payment.status === "verified").reduce((sum, payment) => sum + Number(payment.amount_kobo), 0) !== totalKobo) {
      return json(res, 409, { error: "Preview requires a fully paid booking with no existing or pending refunds." });
    }
    let allocation;
    try { allocation = calculateRefundAllocation(totalKobo, refundKobo, responsible); }
    catch (error) { return json(res, 400, { error: error.message }); }
    return json(res, 200, allocation);
  } catch (error) {
    errorResponse(res, error);
  }
};
