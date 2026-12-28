"use strict";

const crypto = require("node:crypto");
const { appUrl } = require("../lib/notifications");
const { recordVerifiedPayment } = require("../lib/payments");
const { env, errorResponse, json, method, rateLimit, supabase } = require("../lib/server");

async function findBookingForToken(token) {
  if (typeof token !== "string" || token.length < 40 || token.length > 100) {
    throw Object.assign(new Error("Secure tracking link is required."), { status: 401 });
  }
  const digest = crypto.createHash("sha256").update(token).digest("hex");
  const access = await supabase(`/rest/v1/booking_access_tokens?select=booking_id,expires_at,revoked_at&token_hash=eq.${digest}&limit=1`);
  const credential = access.data?.[0];
  if (!credential || credential.revoked_at || new Date(credential.expires_at).getTime() <= Date.now()) {
    throw Object.assign(new Error("Tracking link is invalid or expired."), { status: 401 });
  }
  const result = await supabase(`/rest/v1/bookings?select=*&id=eq.${credential.booking_id}&limit=1`);
  if (!result.data?.[0]) throw Object.assign(new Error("Booking not found."), { status: 404 });
  return result.data[0];
}

async function verifiedTransaction(reference) {
  const response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` },
  });
  const result = await response.json();
  if (!response.ok || !result.status || result.data?.status !== "success") {
    throw Object.assign(new Error("Paystack has not verified a successful payment."), { status: 409 });
  }
  return result.data;
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    if (!(await rateLimit(req, "paystack-action", 10, 900))) return json(res, 429, { error: "Too many payment attempts. Please try again later." });
    const body = req.body || {};
    if (body.action === "verify") {
      const reference = typeof body.reference === "string" ? body.reference : "";
      if (reference.length < 20 || reference.length > 120) {
        return json(res, 400, { error: "Enter a valid payment reference." });
      }
      let paymentPath = `/rest/v1/payments?select=*&reference=eq.${encodeURIComponent(reference)}&limit=1`;
      if (body.token) {
        const booking = await findBookingForToken(body.token);
        paymentPath = `/rest/v1/payments?select=*&reference=eq.${encodeURIComponent(reference)}&booking_id=eq.${encodeURIComponent(booking.id)}&limit=1`;
      }
      const result = await supabase(paymentPath);
      const payment = result.data?.[0];
      if (!payment) return json(res, 404, { error: "Payment reference does not belong to this booking." });
      if (payment.status === "verified") return json(res, 200, { status: "verified" });
      const transaction = await verifiedTransaction(reference);
      const recorded = await recordVerifiedPayment(payment, transaction);
      return json(res, 200, {
        status: recorded?.cancelled_booking ? recorded.refund_status : "verified",
      });
    }

    const booking = await findBookingForToken(body.token);
    const purpose = body.purpose;
    if (!["full", "deposit", "balance"].includes(purpose)) return json(res, 400, { error: "Select a valid payment." });
    if ((booking.payment_model === "full") !== (purpose === "full")) {
      return json(res, 409, { error: "This payment option is not available for this booking." });
    }
    if (purpose === "deposit" && !(booking.status === "approved" || booking.status === "awaiting_deposit")) {
      return json(res, 409, { error: "A deposit is available only after ZOVA approves the request." });
    }
    if (purpose === "balance") {
      const eventEnd = booking.event_start ? new Date(new Date(booking.event_start).getTime() + Number(booking.duration_hours) * 3600000) : new Date(0);
      if (!["confirmed", "completed"].includes(booking.status) || Date.now() < eventEnd.getTime()
        || !["deposit_paid", "balance_due"].includes(booking.payment_status)) {
        return json(res, 409, { error: "The remaining balance is payable after the event." });
      }
      if (booking.payment_status === "deposit_paid") {
        await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            payment_status: "balance_due",
            balance_deadline: new Date(eventEnd.getTime() + 24 * 60 * 60 * 1000).toISOString(),
            updated_at: new Date().toISOString(),
          }),
        });
      }
    }
    let reference = `zv_${crypto.randomUUID().replace(/-/g, "")}`;
    let amountKobo;
    if (purpose === "full") {
      let prepared;
      try {
        prepared = await supabase("/rest/v1/rpc/prepare_full_payment", {
          method: "POST", body: JSON.stringify({ p_booking_id: booking.id, p_reference: reference }),
        });
      } catch (error) {
        if (error.providerCode === "P0001") throw Object.assign(new Error("This booking is not available for payment. Contact ZOVA."), { status: 409 });
        throw error;
      }
      const attempt = prepared.data?.payment;
      if (!attempt) throw new Error("Payment attempt could not be prepared.");
      if (!prepared.data.created) {
        if (attempt.authorization_url) return json(res, 200, { paymentUrl: attempt.authorization_url, reference: attempt.reference });
        return json(res, 409, { error: "A payment link is being prepared or requires review. Contact ZOVA if this persists." });
      }
      reference = attempt.reference;
      amountKobo = Number(attempt.amount_kobo);
    } else {
      const prior = await supabase(`/rest/v1/payments?select=reference,amount_kobo,authorization_url,status&booking_id=eq.${booking.id}&purpose=eq.${purpose}&status=eq.pending&order=created_at.desc&limit=1`);
      if (prior.data?.[0]?.authorization_url) return json(res, 200, { paymentUrl: prior.data[0].authorization_url, reference: prior.data[0].reference });
      amountKobo = purpose === "deposit"
        ? Math.round(Number(booking.price_total_naira) * 100 * 0.6)
        : Number(booking.price_total_naira) * 100 - Math.round(Number(booking.price_total_naira) * 100 * 0.6);
      if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) return json(res, 409, { error: "The payable amount is invalid. Contact ZOVA." });
      try {
        await supabase("/rest/v1/payments", {
          method: "POST", headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ booking_id: booking.id, reference, purpose, amount_kobo: amountKobo }),
        });
      } catch (error) {
        if (error.status === 409) throw Object.assign(new Error("A payment link is being prepared. Refresh this page and try again shortly."), { status: 409 });
        throw error;
      }
    }
    if (!Number.isSafeInteger(amountKobo) || amountKobo <= 0) throw new Error("The payable amount is invalid.");
    const response = await fetch("https://api.paystack.co/transaction/initialize", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        email: booking.customer_email,
        amount: amountKobo,
        currency: "NGN",
        reference,
        callback_url: `${appUrl("/track.html")}?reference=${encodeURIComponent(reference)}#token=${encodeURIComponent(body.token)}`,
        metadata: { booking_reference: booking.reference, purpose },
      }),
    });
    const initialized = await response.json();
    if (!response.ok || !initialized.status || !initialized.data?.authorization_url) {
      await supabase(`/rest/v1/payments?reference=eq.${encodeURIComponent(reference)}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "failed" }),
      });
      throw new Error("Paystack could not create the payment link.");
    }
    await supabase(`/rest/v1/payments?reference=eq.${encodeURIComponent(reference)}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({ authorization_url: initialized.data.authorization_url }),
    });
    if (purpose === "deposit" && booking.status === "approved") {
      await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ status: "awaiting_deposit", updated_at: new Date().toISOString() }),
      });
      await supabase("/rest/v1/booking_status_history", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ booking_id: booking.id, old_status: "approved", new_status: "awaiting_deposit", note: "Deposit payment link created." }),
      });
    }
    json(res, 200, { paymentUrl: initialized.data.authorization_url, reference });
  } catch (error) {
    errorResponse(res, error);
  }
};
