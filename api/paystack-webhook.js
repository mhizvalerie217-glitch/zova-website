"use strict";

const crypto = require("node:crypto");
const { env, errorResponse, json, method, safeEqualHex, supabase } = require("../lib/server");
const { recordVerifiedPayment } = require("../lib/payments");
const { notifyEmail, notifyWhatsApp } = require("../lib/notifications");

// Vercel reads the body before the handler runs and replays it only through
// "data"/"end" events, so async iteration over `req` would see an empty body.
function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    const raw = await readRawBody(req);
    const expected = crypto.createHmac("sha512", env("PAYSTACK_SECRET_KEY")).update(raw).digest("hex");
    const actual = String(req.headers["x-paystack-signature"] || "");
    if (!safeEqualHex(expected, actual)) return json(res, 401, { error: "Invalid webhook signature." });
    const event = JSON.parse(raw);
    if (["transfer.success", "transfer.failed"].includes(event.event)) {
      const transferReference = event.data?.reference;
      if (!transferReference) return json(res, 200, { received: true });
      const result = await supabase(`/rest/v1/creative_payouts?select=id,booking_id,creative_id,creative_net_kobo,paystack_recipient_code,status&paystack_transfer_reference=eq.${encodeURIComponent(transferReference)}&limit=1`);
      const payout = result.data?.[0];
      if (!payout) return json(res, 200, { received: true });
      const state = event.event === "transfer.success" ? "success" : "failed";
      const verifiedResponse = await fetch(`https://api.paystack.co/transfer/verify/${encodeURIComponent(transferReference)}`, {
        headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` },
      });
      const verifiedTransfer = await verifiedResponse.json();
      const expectedRecipient = payout.paystack_recipient_code;
      const verifiedRecipient = typeof verifiedTransfer.data?.recipient === "object"
        ? verifiedTransfer.data.recipient?.recipient_code : verifiedTransfer.data?.recipient;
      if (!verifiedResponse.ok || !verifiedTransfer.status
        || verifiedTransfer.data?.reference !== transferReference
        || Number(verifiedTransfer.data?.amount) !== Number(payout.creative_net_kobo)
        || verifiedTransfer.data?.currency !== "NGN"
        || !expectedRecipient
        || verifiedRecipient !== expectedRecipient
        || (state === "success" && verifiedTransfer.data?.status !== "success")
        || (state === "failed" && !["failed", "reversed"].includes(verifiedTransfer.data?.status))) {
        return json(res, 502, { error: "Paystack transfer verification is pending." });
      }
      await supabase("/rest/v1/rpc/record_payout_transfer", {
        method: "POST",
        body: JSON.stringify({
          p_payout_id: payout.id,
          p_transfer_code: event.data?.transfer_code || null,
          p_state: state,
          p_error: state === "failed" ? "Paystack transfer failed; administrator review required." : null,
        }),
      });
      if (state === "success" && payout.status !== "released") {
        const bookingResult = await supabase(`/rest/v1/bookings?select=reference,customer_email&id=eq.${payout.booking_id}&limit=1`);
        const creativeResponse = await fetch(`${env("SUPABASE_URL").replace(/\/$/, "")}/auth/v1/admin/users/${encodeURIComponent(payout.creative_id)}`, {
          headers: { apikey: env("SUPABASE_SERVICE_ROLE_KEY"), Authorization: `Bearer ${env("SUPABASE_SERVICE_ROLE_KEY")}` },
        });
        const creative = creativeResponse.ok ? await creativeResponse.json() : null;
        const booking = bookingResult.data?.[0];
        if (booking) await Promise.allSettled([
          notifyEmail(payout.booking_id, "payout_released", booking.customer_email, `Payout released: ${booking.reference}`,
            `The creative payout for booking ${booking.reference} was confirmed by Paystack.`),
          creative?.email
            ? notifyEmail(payout.booking_id, "payout_released_creative", creative.email, `Payout released: ${booking.reference}`,
              `Your ₦${(payout.creative_net_kobo / 100).toLocaleString("en-NG")} payout for booking ${booking.reference} was confirmed by Paystack.`)
            : Promise.resolve({ status: "not_requested" }),
        ]);
      }
      return json(res, 200, { received: true });
    }
    if (["refund.processed", "refund.failed"].includes(event.event)) {
      const refundId = event.data?.id === undefined ? "" : String(event.data.id);
      const refundReference = event.data?.refund_reference || event.data?.reference;
      let bookingRefund = { data: [] };
      if (refundId) {
        bookingRefund = await supabase(`/rest/v1/booking_refunds?select=id,booking_id,complaint_id,paystack_reference,status&paystack_refund_id=eq.${encodeURIComponent(refundId)}&limit=1`);
      }
      if (!bookingRefund.data?.length && refundReference) {
        bookingRefund = await supabase(`/rest/v1/booking_refunds?select=id,booking_id,complaint_id,paystack_reference,status&paystack_reference=eq.${encodeURIComponent(refundReference)}&limit=1`);
      }
      if (!bookingRefund.data?.length) {
        const transactionReference = event.data?.transaction_reference || event.data?.transaction?.reference;
        if (transactionReference) {
          const original = await supabase(`/rest/v1/payments?select=id&reference=eq.${encodeURIComponent(transactionReference)}&limit=1`);
          if (original.data?.[0]) {
            bookingRefund = await supabase(`/rest/v1/booking_refunds?select=id,booking_id,complaint_id,paystack_reference,status&payment_id=eq.${original.data[0].id}&status=in.(pending,processing)&limit=1`);
          }
        }
      }
      if (bookingRefund.data?.[0]) {
        const row = bookingRefund.data[0];
        const state = event.event === "refund.processed" ? "processed" : "failed";
        if (row.status !== state) {
          await supabase("/rest/v1/rpc/finish_booking_refund", {
            method: "POST",
            body: JSON.stringify({ p_paystack_reference: row.paystack_reference, p_paystack_refund_id: refundId, p_state: state }),
          });
          const bookingResult = await supabase(`/rest/v1/bookings?select=reference,customer_email,creative_id&id=eq.${row.booking_id}&limit=1`);
          const booking = bookingResult.data?.[0];
          if (booking) {
            const text = state === "processed"
              ? `The approved refund for booking ${booking.reference} has been processed. The creative payout will be recalculated from the remaining amount.`
              : `The approved refund for booking ${booking.reference} could not be processed. The payout remains held for administrator review.`;
            await Promise.allSettled([
              notifyEmail(row.booking_id, `complaint_refund_${state}`, booking.customer_email, `Refund update: ${booking.reference}`, text),
              notifyEmail(row.booking_id, `complaint_refund_admin_${state}`, env("ADMIN_EMAIL"), `Refund ${state}: ${booking.reference}`, text),
            ]);
          }
        }
        return json(res, 200, { received: true });
      }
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
