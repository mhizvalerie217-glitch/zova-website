"use strict";

const crypto = require("node:crypto");
const { env, errorResponse, json, method, safeEqualHex, supabase } = require("../lib/server");
const { recordVerifiedPayment } = require("../lib/payments");
const { notifyEmail, notifyWhatsApp } = require("../lib/notifications");

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const raw = Buffer.concat(chunks).toString("utf8");
    const expected = crypto.createHmac("sha512", env("PAYSTACK_SECRET_KEY")).update(raw).digest("hex");
    const actual = String(req.headers["x-paystack-signature"] || "");
    if (!safeEqualHex(expected, actual)) return json(res, 401, { error: "Invalid webhook signature." });
    const event = JSON.parse(raw);
    if (["refund.processed", "refund.failed"].includes(event.event)) {
      const refundId = event.data?.id === undefined ? "" : String(event.data.id);
      const transactionReference = event.data?.transaction_reference
        || event.data?.transaction?.reference
        || event.data?.reference;
      let found = { data: [] };
      if (refundId) {
        found = await supabase(`/rest/v1/payments?select=id,booking_id,reference,refund_reference,status&refund_reference=eq.${encodeURIComponent(refundId)}&limit=1`);
      }
      if (!found.data?.length && transactionReference) {
        found = await supabase(`/rest/v1/payments?select=id,booking_id,reference,refund_reference,status&reference=eq.${encodeURIComponent(transactionReference)}&limit=1`);
      }
      const payment = found.data?.[0];
      if (!payment) return json(res, 200, { received: true });
      const state = event.event === "refund.processed" ? "refunded" : "refund_failed";
      if (payment.status === state) return json(res, 200, { received: true });
      await supabase(`/rest/v1/payments?id=eq.${payment.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: state }),
      });
      const bookingResult = await supabase(`/rest/v1/bookings?select=reference,customer_email,customer_phone,whatsapp_opt_in&id=eq.${payment.booking_id}&limit=1`);
      const booking = bookingResult.data?.[0];
      if (booking) {
        const message = state === "refunded"
          ? `The refund for payment ${payment.reference} on booking ${booking.reference} has been processed to the original payment source.`
          : `The refund for payment ${payment.reference} on booking ${booking.reference} could not be completed automatically. ZOVA will follow up.`;
        await Promise.allSettled([
          notifyEmail(payment.booking_id, `payment_${state}`, booking.customer_email, `ZOVA refund update: ${booking.reference}`, message),
          notifyWhatsApp(payment.booking_id, `payment_${state}`, booking.whatsapp_opt_in ? booking.customer_phone : null,
            process.env[state === "refunded" ? "WHATSAPP_TEMPLATE_REFUND_PROCESSED" : "WHATSAPP_TEMPLATE_REFUND_FAILED"], [booking.reference, state]),
        ]);
      }
      if (state === "refunded") {
        const remaining = await supabase(`/rest/v1/payments?select=id&booking_id=eq.${payment.booking_id}&status=not.eq.refunded&limit=1`);
        if (!remaining.data?.length) {
          await supabase(`/rest/v1/bookings?id=eq.${payment.booking_id}`, {
            method: "PATCH",
            headers: { Prefer: "return=minimal" },
            body: JSON.stringify({ payment_status: "refunded", updated_at: new Date().toISOString() }),
          });
        }
      }
      return json(res, 200, { received: true });
    }
    if (event.event !== "charge.success" || !event.data?.reference) return json(res, 200, { received: true });
    const rows = await supabase(`/rest/v1/payments?select=*&reference=eq.${encodeURIComponent(event.data.reference)}&limit=1`);
    const payment = rows.data?.[0];
    if (!payment) return json(res, 200, { received: true });
    const verification = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.reference)}`, {
      headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` },
    });
    const result = await verification.json();
    if (!verification.ok || !result.status || result.data?.status !== "success"
      || result.data.reference !== payment.reference
      || result.data.amount !== payment.amount_kobo
      || result.data.currency !== "NGN") {
      return json(res, 400, { error: "Paystack transaction verification failed." });
    }
    await recordVerifiedPayment(payment, result.data);
    json(res, 200, { received: true });
  } catch (error) {
    errorResponse(res, error);
  }
};

module.exports.config = { api: { bodyParser: false } };
