"use strict";

const { notifyEmail, notifyWhatsApp } = require("./notifications");
const { env, supabase } = require("./server");

async function recordVerifiedPayment(payment, transaction) {
  if (transaction.reference !== payment.reference
    || transaction.amount !== payment.amount_kobo
    || transaction.currency !== "NGN"
    || transaction.status !== "success") {
    throw Object.assign(new Error("Verified payment details do not match the booking."), { status: 409 });
  }
  const rpc = await supabase("/rest/v1/rpc/record_verified_payment", {
    method: "POST",
    body: JSON.stringify({ p_reference: payment.reference, p_transaction_id: String(transaction.id) }),
  });
  const bookingResult = await supabase(`/rest/v1/bookings?select=reference,customer_email,customer_phone,whatsapp_opt_in,status&id=eq.${payment.booking_id}&limit=1`);
  const booking = bookingResult.data?.[0];
  if (rpc.data?.cancelled_booking) {
    const currentPayment = await supabase(`/rest/v1/payments?select=id,status&reference=eq.${encodeURIComponent(payment.reference)}&limit=1`);
    const row = currentPayment.data?.[0];
    let refundState = row?.status || "refund_failed";
    if (row && !["refund_pending", "refunded"].includes(row.status)) {
      try {
        const refundResponse = await fetch("https://api.paystack.co/refund", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            transaction: String(transaction.id),
            amount: payment.amount_kobo,
            currency: "NGN",
            customer_note: `Refund for cancelled ZOVA booking ${booking?.reference || payment.reference}`,
          }),
        });
        const refund = await refundResponse.json();
        if (!refundResponse.ok || !refund.status) throw new Error("Paystack could not initiate the refund.");
        refundState = ["processed", "success"].includes(refund.data?.status) ? "refunded" : "refund_pending";
        await supabase(`/rest/v1/payments?id=eq.${row.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({
            status: refundState,
            refund_reference: refund.data?.id ? String(refund.data.id) : null,
          }),
        });
      } catch {
        refundState = "refund_failed";
        await supabase(`/rest/v1/payments?id=eq.${row.id}`, {
          method: "PATCH",
          headers: { Prefer: "return=minimal" },
          body: JSON.stringify({ status: "refund_failed" }),
        });
      }
      await supabase(`/rest/v1/bookings?id=eq.${payment.booking_id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          payment_status: refundState === "refunded" ? "refunded" : "refund_pending",
          updated_at: new Date().toISOString(),
        }),
      });
    }
    if (booking) {
      const message = refundState === "refunded"
        ? `A payment for cancelled booking ${booking.reference} was received after cancellation and refunded to the original payment source.`
        : refundState === "refund_pending"
          ? `A payment for cancelled booking ${booking.reference} was received after cancellation. A refund to the original payment source is processing.`
          : `A payment for cancelled booking ${booking.reference} was received after cancellation. ZOVA is following up on the refund.`;
      await Promise.allSettled([
        notifyEmail(payment.booking_id, "late_payment_refund", booking.customer_email, `ZOVA refund update: ${booking.reference}`, message),
        booking.status === "cancelled" && process.env.ADMIN_EMAIL
          ? notifyEmail(payment.booking_id, "late_payment_refund_admin", env("ADMIN_EMAIL"), `Late payment on cancelled booking ${booking.reference}`, message)
          : Promise.resolve({ status: "not_requested" }),
        notifyWhatsApp(payment.booking_id, "late_payment_refund", booking.whatsapp_opt_in ? booking.customer_phone : null,
          process.env[refundState === "refunded"
            ? "WHATSAPP_TEMPLATE_REFUND_PROCESSED"
            : refundState === "refund_failed"
              ? "WHATSAPP_TEMPLATE_REFUND_FAILED"
              : "WHATSAPP_TEMPLATE_REFUND_PENDING"], [booking.reference, refundState]),
      ]);
    }
    return { ...rpc.data, refund_status: refundState };
  }
  if (booking && !rpc.data?.already_processed) {
    const message = payment.purpose === "full"
      ? "Your full payment has been received and verified. Your booking is confirmed."
      : payment.purpose === "deposit"
      ? "Your 60% deposit has been received and verified. Your booking is confirmed."
      : "Your remaining 40% balance has been received and verified. Thank you.";
    await Promise.allSettled([
      notifyEmail(payment.booking_id, "payment_received", booking.customer_email, `ZOVA payment received: ${booking.reference}`, `${message}\nPayment reference: ${payment.reference}`),
      notifyWhatsApp(payment.booking_id, "payment_received", booking.whatsapp_opt_in ? booking.customer_phone : null,
        payment.purpose === "full" ? process.env.WHATSAPP_TEMPLATE_FULL_PAYMENT_RECEIVED : process.env.WHATSAPP_TEMPLATE_PAYMENT_RECEIVED,
        [booking.reference, payment.purpose]),
    ]);
  }
  return rpc.data;
}

module.exports = { recordVerifiedPayment };
