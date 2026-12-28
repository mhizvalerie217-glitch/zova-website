"use strict";

const { env, errorResponse, json, method, supabase } = require("../lib/server");
module.exports = async function handler(req, res) {
  if (method(req, res, ["GET"])) return;
  try {
    if (req.headers.authorization !== `Bearer ${env("CRON_SECRET")}`) return json(res, 401, { error: "Unauthorized." });
    if (process.env.PAYOUTS_ENABLED !== "true") return json(res, 200, { processed: 0, payoutsEnabled: false });
    let processed = 0;
    for (let count = 0; count < 25; count++) {
      const candidateResult = await supabase("/rest/v1/rpc/get_payout_candidate", {
        method: "POST", body: JSON.stringify({ p_now: new Date().toISOString() }),
      });
      const payout = candidateResult.data;
      if (!payout?.id) break;
      const bookingResult = await supabase(`/rest/v1/bookings?select=id,reference,customer_email&id=eq.${payout.booking_id}&limit=1`);
      const booking = bookingResult.data?.[0];
      if (!booking || !payout.paystack_recipient_code) {
        await supabase("/rest/v1/rpc/record_payout_transfer", {
          method: "POST",
          body: JSON.stringify({ p_payout_id: payout.id, p_transfer_code: null, p_state: "failed", p_error: "Creative has not completed payout account setup." }),
        });
        processed++;
        continue;
      }
      try {
        const response = await fetch("https://api.paystack.co/transfer", {
          method: "POST",
          headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`, "Content-Type": "application/json" },
          body: JSON.stringify({
            source: "balance",
            amount: Number(payout.creative_net_kobo),
            recipient: payout.paystack_recipient_code,
            reference: payout.paystack_transfer_reference,
            reason: `ZOVA creative payout for booking ${booking.reference}`,
            currency: "NGN",
          }),
        });
        const result = await response.json();
        if (!response.ok || !result.status) {
          await supabase("/rest/v1/rpc/record_payout_transfer", {
            method: "POST",
            body: JSON.stringify({
              p_payout_id: payout.id, p_transfer_code: result.data?.transfer_code || null,
              p_state: "failed", p_error: "Paystack did not accept the transfer. Reconcile this reference before retrying.",
            }),
          });
        } else {
          const providerState = result.data?.status === "otp" ? "otp" : "pending";
          await supabase("/rest/v1/rpc/record_payout_transfer", {
            method: "POST",
            body: JSON.stringify({
              p_payout_id: payout.id, p_transfer_code: result.data?.transfer_code || null,
              p_state: providerState, p_error: null,
            }),
          });
        }
      } catch {
        await supabase("/rest/v1/rpc/record_payout_transfer", {
          method: "POST",
          body: JSON.stringify({
            p_payout_id: payout.id, p_transfer_code: null, p_state: "failed",
            p_error: "Transfer outcome is uncertain. Check Paystack using the unique transfer reference before any retry.",
          }),
        });
      }
      processed++;
    }
    return json(res, 200, { processed, payoutsEnabled: true });
  } catch (error) {
    errorResponse(res, error);
  }
};
