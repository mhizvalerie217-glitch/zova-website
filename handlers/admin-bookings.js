"use strict";

const { calculatePrice, DEFAULT_PRICING } = require("../lib/pricing");
const { audit, authenticateAdmin, env, errorResponse, json, method, randomToken, rateLimit, supabase } = require("../lib/server");
const { appUrl, notifyEmail, notifyWhatsApp } = require("../lib/notifications");

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

async function createPaymentLink(bookingId) {
  const { token, digest } = randomToken();
  const link = `${appUrl("/track.html")}#token=${encodeURIComponent(token)}`;
  await supabase("/rest/v1/booking_access_tokens", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ booking_id: bookingId, token_hash: digest, expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString() }),
  });
  return link;
}

const transitions = {
  approve: { from: ["requested"], to: "approved", payment: "deposit_due" },
  decline: { from: ["requested"], to: "declined", payment: "unpaid" },
  cancel: { from: ["requested", "approved", "awaiting_deposit", "awaiting_payment", "confirmed"], to: "cancelled", payment: null },
  complete: { from: ["confirmed"], to: "completed", payment: "balance_due" },
};

async function updateStatus(booking, action, actor, note) {
  const transition = transitions[action];
  if (!transition || !transition.from.includes(booking.status)) {
    throw Object.assign(new Error("That status change is not allowed from the current state."), { status: 409 });
  }
  if (action === "complete") {
    const endsAt = booking.event_start
      ? new Date(booking.event_start).getTime() + Number(booking.duration_hours) * 3600000
      : Infinity;
    if (Date.now() < endsAt) throw Object.assign(new Error("A booking can only be completed after its scheduled event ends."), { status: 409 });
  }
  const nextStatus = transition.to;
  const updates = {
    status: nextStatus,
    updated_at: new Date().toISOString(),
  };
  if (transition.payment && !(action === "complete" && booking.payment_status === "paid")) {
    updates.payment_status = action === "approve" && booking.payment_model === "full" ? "payment_due" : transition.payment;
  }
  if (action === "approve") {
    updates.approved_at = new Date().toISOString();
    updates.approved_by = actor.id;
    updates.deposit_deadline = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    updates.balance_deadline = null;
  }
  if (action === "cancel") updates.cancellation_requested_at = booking.cancellation_requested_at || updates.updated_at;
  await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(updates),
  });
  await supabase("/rest/v1/booking_status_history", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({
      booking_id: booking.id,
      old_status: booking.status,
      new_status: nextStatus,
      actor_user_id: actor.id,
      note: note || `Admin action: ${action}.`,
    }),
  });
  return nextStatus;
}

async function refundEligiblePayments(booking) {
  const requestedAt = booking.cancellation_requested_at
    ? new Date(booking.cancellation_requested_at).getTime()
    : Date.now();
  const eligible = booking.booking_mode !== "editing" && booking.event_start
    && new Date(booking.event_start).getTime() - requestedAt >= 48 * 60 * 60 * 1000;
  if (!eligible) return { initiated: 0, eligible: false };
  const result = await supabase(`/rest/v1/payments?select=id,reference,amount_kobo,status,provider_transaction_id&booking_id=eq.${booking.id}&status=in.(verified,refund_pending,refund_failed)&order=created_at.asc`);
  let initiated = 0;
  let pending = false;
  for (const payment of result.data || []) {
    if (payment.status === "refund_pending") {
      pending = true;
      continue;
    }
    if (payment.status === "refunded") continue;
    let transactionId = payment.provider_transaction_id;
    if (!transactionId) {
      const verified = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.reference)}`, {
        headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` },
      });
      const transaction = await verified.json();
      if (!verified.ok || !transaction.status || transaction.data?.status !== "success") {
        throw Object.assign(new Error(`Could not verify the original payment ${payment.reference} before refund.`), { status: 502 });
      }
      transactionId = String(transaction.data.id);
    }
    const response = await fetch("https://api.paystack.co/refund", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        transaction: transactionId,
        amount: payment.amount_kobo,
        currency: "NGN",
        customer_note: `Refund for ZOVA booking ${booking.reference}`,
      }),
    });
    const refund = await response.json();
    if (!response.ok || !refund.status) {
      throw Object.assign(new Error(`Paystack could not initiate the refund for ${payment.reference}.`), { status: 502 });
    }
    const state = ["processed", "success"].includes(refund.data?.status) ? "refunded" : "refund_pending";
    if (state === "refund_pending") pending = true;
    await supabase(`/rest/v1/payments?id=eq.${payment.id}`, {
      method: "PATCH",
      headers: { Prefer: "return=minimal" },
      body: JSON.stringify({
        status: state,
        refund_reference: refund.data?.id ? String(refund.data.id) : null,
        provider_transaction_id: transactionId,
      }),
    });
    initiated += 1;
  }
  return { initiated, eligible: true, pending };
}

async function assignCreative(booking, creativeId, user) {
  if (!["requested", "approved", "awaiting_deposit", "awaiting_payment", "confirmed"].includes(booking.status)) {
    throw Object.assign(new Error("A creative can no longer be assigned to this booking."), { status: 409 });
  }
  if (typeof creativeId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(creativeId)) {
    throw Object.assign(new Error("Select an approved creative."), { status: 400 });
  }
  if (booking.price_snapshot?.creativeRates && booking.creative_id !== creativeId) {
    throw Object.assign(new Error("This booking was quoted using another creative's rates. Request a new booking to change creative."), { status: 409 });
  }
  const profile = await supabase(`/rest/v1/creative_profiles?select=services,status&user_id=eq.${encodeURIComponent(creativeId)}&limit=1`);
  const creative = profile.data?.[0];
  if (!creative || creative.status !== "approved" || booking.services.some((service) => !creative.services.includes(service))) {
    throw Object.assign(new Error("The creative must be approved and offer all booked services."), { status: 409 });
  }
  await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify({ creative_id: creativeId, updated_at: new Date().toISOString() }),
  });
  await audit("booking_creative_assigned", "booking", booking.id, user, { previous: booking.creative_id || null, next: creativeId });
}

async function updateDetails(booking, changes) {
  const allowed = new Set([
    "customer_name", "customer_email", "customer_phone", "event_type", "event_start",
    "location", "duration_hours", "attendees_count", "coverage_preference",
    "coverage_count", "services", "package_type", "edit_type", "details",
    "deposit_deadline", "balance_deadline", "cancellation_requested_at",
  ]);
  if (!changes || typeof changes !== "object" || Object.keys(changes).some((key) => !allowed.has(key))) {
    throw Object.assign(new Error("Booking detail changes contain unsupported fields."), { status: 400 });
  }
  const next = { ...booking, ...changes };
  const priceFields = [
    "duration_hours", "attendees_count", "coverage_preference", "coverage_count",
    "services", "package_type", "edit_type",
  ];
  const affectsPrice = Object.keys(changes).some((key) => priceFields.includes(key));
  if (booking.creative_id && changes.services !== undefined) {
    const profile = await supabase(`/rest/v1/creative_profiles?select=services,status&user_id=eq.${encodeURIComponent(booking.creative_id)}&limit=1`);
    const creative = profile.data?.[0];
    if (!creative || creative.status !== "approved" || !Array.isArray(changes.services)
      || changes.services.some((service) => !creative.services.includes(service))) {
      throw Object.assign(new Error("The assigned creative must be approved and offer all selected services."), { status: 409 });
    }
  }
  if (affectsPrice && !["requested", "approved", "awaiting_deposit", "awaiting_payment"].includes(booking.status)) {
    throw Object.assign(new Error("Pricing details cannot be changed after the booking is confirmed."), { status: 409 });
  }
  if (!next.customer_name?.trim() || !next.event_type?.trim() || !next.location?.trim()) {
    throw Object.assign(new Error("Customer name, event type and location are required."), { status: 400 });
  }
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.customer_email || "")) {
    throw Object.assign(new Error("Enter a valid customer email address."), { status: 400 });
  }
  if (String(next.customer_phone || "").replace(/\D/g, "").length < 7) {
    throw Object.assign(new Error("Enter a valid customer phone number."), { status: 400 });
  }
  if (next.booking_mode === "package"
    && ((next.package_type === "event" && !["Birthday", "Wedding"].includes(next.event_type))
      || (next.package_type === "romantic" && !["Proposal", "Romantic date"].includes(next.event_type)))) {
    throw Object.assign(new Error("The special package must match a supported event type."), { status: 400 });
  }
  if (!Number.isInteger(Number(next.attendees_count)) || Number(next.attendees_count) < 1) {
    throw Object.assign(new Error("Event attendee count must be a positive whole number."), { status: 400 });
  }
  const updates = {};
  for (const key of Object.keys(changes)) {
    if (key === "event_start") {
      const date = new Date(changes[key]);
      if (!Number.isFinite(date.getTime())) throw Object.assign(new Error("Enter a valid event date and time."), { status: 400 });
      updates.event_start = date.toISOString();
    } else if (key === "duration_hours") {
      const duration = Number(changes[key]);
      if (!Number.isFinite(duration) || duration <= 0 || duration > 48) throw Object.assign(new Error("Duration must be between 0 and 48 hours."), { status: 400 });
      updates.duration_hours = Math.ceil(duration);
    } else if (key === "attendees_count" || key === "coverage_count") {
      const count = Number(changes[key]);
      if (!Number.isInteger(count) || count < 0 || count > 10000) throw Object.assign(new Error("People counts must be whole numbers."), { status: 400 });
      updates[key] = count;
    } else if (key === "customer_email") {
      updates[key] = changes[key].trim().toLowerCase();
    } else if (key === "services") {
      if (!Array.isArray(changes[key]) || changes[key].some((service) => !["photography", "videography"].includes(service))) {
        throw Object.assign(new Error("Standard bookings may use photography, videography, or both."), { status: 400 });
      }
      updates[key] = [...new Set(changes[key])];
    } else if (key === "details") {
      updates[key] = String(changes[key] || "").trim().slice(0, 6000);
    } else if (key === "coverage_preference" && !["selected_people", "everyone", "package"].includes(changes[key])) {
      throw Object.assign(new Error("Select a valid coverage preference."), { status: 400 });
    } else {
      updates[key] = changes[key];
    }
    if (next.booking_mode === "standard" && (!Array.isArray(next.services) || next.services.length < 1)) {
      throw Object.assign(new Error("A standard booking needs at least one selected service."), { status: 400 });
    }
  }
  if (next.coverage_preference === "selected_people" && Number(next.coverage_count) > Number(next.attendees_count)) {
    throw Object.assign(new Error("Captured people cannot exceed the number of attendees."), { status: 400 });
  }
  if (next.coverage_preference === "everyone" || next.booking_mode === "package") {
    updates.coverage_count = Number(next.attendees_count);
  }
  for (const key of ["deposit_deadline", "balance_deadline", "cancellation_requested_at"]) {
    if (changes[key] !== undefined) {
      const deadline = changes[key] ? new Date(changes[key]) : null;
      if (deadline && !Number.isFinite(deadline.getTime())) throw Object.assign(new Error("Enter a valid payment deadline."), { status: 400 });
      updates[key] = deadline?.toISOString() || null;
    }
  }
  if (affectsPrice) {
    if (booking.payment_status === "deposit_paid" || booking.payment_status === "balance_due" || booking.payment_status === "paid") {
      throw Object.assign(new Error("A price-affecting change cannot be made after a payment."), { status: 409 });
    }
    const outstandingAttempts = await supabase(`/rest/v1/payments?select=id&booking_id=eq.${booking.id}&status=in.(pending,verified,refund_pending)&limit=1`);
    if (outstandingAttempts.data?.length) {
      throw Object.assign(new Error("A payment attempt already exists. Resolve it before changing price-affecting details."), { status: 409 });
    }
    const configResult = await supabase("/rest/v1/pricing_config?select=rates,version&id=eq.1&limit=1");
    const config = configResult.data?.[0];
    const rates = booking.price_snapshot?.creativeRates
      ? booking.price_snapshot.rates : {
        ...(config?.rates || DEFAULT_PRICING),
        photographyEditedPicture: booking.price_snapshot?.rates?.photographyEditedPicture ?? DEFAULT_PRICING.photographyEditedPicture,
      };
    const amount = calculatePrice({
      bookingMode: next.booking_mode,
      packageType: next.package_type,
      durationHours: next.duration_hours,
      attendeeCount: next.attendees_count,
      coverageCount: next.coverage_preference === "everyone" || next.booking_mode === "package"
        ? next.attendees_count
        : next.coverage_count,
      coveragePreference: next.coverage_preference,
      services: next.services,
      editType: next.edit_type,
      editedPictureCount: next.services.includes("photography") ? (booking.price_snapshot?.editedPictureCount ?? 0) : 0,
    }, { ...DEFAULT_PRICING, ...rates });
    Object.assign(updates, {
      price_total_naira: amount.total,
      price_service_naira: amount.serviceAmount,
      price_transport_naira: amount.transportation,
      coverage_category: amount.coverageLabel,
      price_snapshot: { ...amount, rates, creativeRates: booking.price_snapshot?.creativeRates || null, adminEditedAt: new Date().toISOString() },
      pricing_version: config?.version || booking.pricing_version,
    });
  }
  if (updates.event_start && booking.payment_status === "balance_due") {
    const end = new Date(new Date(updates.event_start).getTime() + Number(updates.duration_hours || booking.duration_hours) * 3600000);
    updates.balance_deadline = new Date(end.getTime() + 24 * 3600000).toISOString();
  }
  updates.updated_at = new Date().toISOString();
  await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(updates),
  });
  return updates;
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET", "PATCH"])) return;
  try {
    const { user } = await authenticateAdmin(req, res);
    if (!(await rateLimit(req, "admin-booking-management", 120, 60))) return json(res, 429, { error: "Too many dashboard actions. Please try again shortly." });
    if (req.method === "GET") {
      const params = new URL(req.url, "http://localhost").searchParams;
      const status = params.get("status");
      const search = params.get("q");
      const from = params.get("from");
      const to = params.get("to");
      const page = Math.max(0, Number(params.get("page") || 0));
      const filters = ["select=*,creative:creative_profiles(display_name)", `order=created_at.desc,id.desc`, `limit=50`, `offset=${page * 50}`];
      if (status) filters.push(`status=eq.${encodeURIComponent(status)}`);
      if (from) filters.push(`event_start=gte.${encodeURIComponent(from)}`);
      if (to) filters.push(`event_start=lte.${encodeURIComponent(to)}`);
      if (search) {
        const escaped = search.replace(/[(),]/g, " ");
        filters.push(`or=(customer_name.ilike.*${encodeURIComponent(escaped)}*,customer_email.ilike.*${encodeURIComponent(escaped)}*,reference.ilike.*${encodeURIComponent(escaped)}*)`);
      }
      const [bookings, payments, summary, messages, notifications, history] = await Promise.all([
        supabase(`/rest/v1/bookings?${filters.join("&")}`),
        supabase("/rest/v1/payments?select=booking_id,purpose,amount_kobo,status,reference,refund_reference,created_at&order=created_at.desc"),
        supabase("/rest/v1/bookings?select=id,status,payment_status,price_total_naira"),
        supabase("/rest/v1/booking_messages?select=booking_id,body,visibility,created_at&order=created_at.desc&limit=1000"),
        supabase("/rest/v1/notification_jobs?select=id,booking_id,event,channel,recipient,status,attempts,last_error,last_attempt_at,created_at&order=created_at.desc&limit=200"),
        supabase("/rest/v1/booking_status_history?select=booking_id,old_status,new_status,note,created_at&order=created_at.desc&limit=1000"),
      ]);
      const paymentByBooking = new Map();
      for (const payment of payments.data || []) {
        const list = paymentByBooking.get(payment.booking_id) || [];
        list.push(payment);
        paymentByBooking.set(payment.booking_id, list);
      }
      const totalBookings = summary.data?.length || 0;
      const revenueReceived = (payments.data || []).filter((p) => p.status === "verified").reduce((sum, p) => sum + p.amount_kobo / 100, 0);
      const paidByBooking = new Map();
      for (const payment of payments.data || []) {
        if (payment.status !== "verified") continue;
        paidByBooking.set(payment.booking_id, (paidByBooking.get(payment.booking_id) || 0) + payment.amount_kobo / 100);
      }
      const activeStatuses = new Set(["requested", "approved", "awaiting_deposit", "awaiting_payment", "confirmed", "completed"]);
      const outstandingNaira = (summary.data || [])
        .filter((booking) => activeStatuses.has(booking.status))
        .reduce((sum, booking) => sum + Math.max(0, Number(booking.price_total_naira) - (paidByBooking.get(booking.id) || 0)), 0);
      return json(res, 200, {
        bookings: (bookings.data || []).map((item) => ({
          ...item,
          payments: paymentByBooking.get(item.id) || [],
          messages: (messages.data || []).filter((message) => message.booking_id === item.id),
          statusHistory: (history.data || []).filter((entry) => entry.booking_id === item.id),
        })),
        summary: {
          totalBookings,
          requested: (summary.data || []).filter((b) => b.status === "requested").length,
          confirmed: (summary.data || []).filter((b) => b.status === "confirmed").length,
          revenueReceived,
          outstandingNaira,
        },
        notifications: notifications.data || [],
        page,
      });
    }
    const { bookingId, action, note, approvedPriceNaira, customerMessage, internalNote, changes, assignCreativeId } = req.body || {};
    if (!bookingId) return json(res, 400, { error: "Booking ID is required." });
    const result = await supabase(`/rest/v1/bookings?select=*&id=eq.${encodeURIComponent(bookingId)}&limit=1`);
    const booking = result.data?.[0];
    if (!booking) return json(res, 404, { error: "Booking not found." });
    if (assignCreativeId !== undefined) await assignCreative(booking, assignCreativeId, user);
    if (changes) {
      const updates = await updateDetails(booking, changes);
      await audit("booking_details_updated", "booking", booking.id, user, { fields: Object.keys(changes), recalculatedTotal: updates.price_total_naira });
    }
    if (approvedPriceNaira !== undefined) {
      if (!["requested", "approved", "awaiting_deposit", "awaiting_payment"].includes(booking.status)
        || !["unpaid", "deposit_due", "payment_due"].includes(booking.payment_status)) {
        return json(res, 409, { error: "A price can only be edited before payment has been received." });
      }
      const price = Number(approvedPriceNaira);
      if (!Number.isSafeInteger(price) || price < 0 || price > 1000000000) return json(res, 400, { error: "Enter a valid whole-naira price." });
      const transport = Number(booking.price_transport_naira);
      if (price < transport) return json(res, 400, { error: "The approved price cannot be lower than the internal transport allowance." });
      const attempts = await supabase(`/rest/v1/payments?select=id&booking_id=eq.${booking.id}&status=in.(pending,verified,refund_pending)&limit=1`);
      if (attempts.data?.length) return json(res, 409, { error: "A payment attempt already exists. Resolve it before changing the approved price." });
      await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          price_total_naira: price,
          price_service_naira: Math.max(0, price - transport),
          price_snapshot: { ...booking.price_snapshot, total: price, adminApprovedTotal: price, adminPriceOverride: true },
          updated_at: new Date().toISOString(),
        }),
      });
      await audit("booking_price_updated", "booking", booking.id, user, { previous: booking.price_total_naira, next: price });
    }
    let status = booking.status;
    let refundResult = null;
    if (action === "cancel" || action === "retry_refund") {
      if (action === "retry_refund" && booking.status !== "cancelled") {
        return json(res, 409, { error: "Refund retries are available only for cancelled bookings." });
      }
      refundResult = await refundEligiblePayments(booking);
    }
    if (action && action !== "retry_refund") status = await updateStatus(booking, action, user,
      refundResult?.initiated ? `${note || "Admin cancelled the booking."} Paystack refund initiated for ${refundResult.initiated} payment(s).` : note);
    if ((action === "cancel" || action === "retry_refund") && (refundResult?.initiated || refundResult?.pending)) {
      await supabase(`/rest/v1/bookings?id=eq.${booking.id}`, {
        method: "PATCH",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({
          payment_status: refundResult.pending ? "refund_pending" : "refunded",
          updated_at: new Date().toISOString(),
        }),
      });
    }
    if (customerMessage && typeof customerMessage === "string" && customerMessage.trim()) {
      const message = customerMessage.trim().slice(0, 4000);
      await supabase("/rest/v1/booking_messages", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ booking_id: booking.id, body: message, visibility: "customer", author_user_id: user.id }),
      });
    }
    if (internalNote && typeof internalNote === "string" && internalNote.trim()) {
      await supabase("/rest/v1/booking_messages", {
        method: "POST",
        headers: { Prefer: "return=minimal" },
        body: JSON.stringify({ booking_id: booking.id, body: internalNote.trim().slice(0, 4000), visibility: "internal", author_user_id: user.id }),
      });
    }
    if (action || approvedPriceNaira !== undefined || customerMessage || internalNote) {
      await audit("booking_updated", "booking", booking.id, user, {
        action: action || null,
        approvedPriceNaira: approvedPriceNaira ?? null,
        customerMessageAdded: Boolean(customerMessage),
        internalNoteAdded: Boolean(internalNote),
      });
    }
    const noteText = action === "approve"
        ? booking.payment_model === "full"
          ? `Your request ${booking.reference} has been approved. Full payment is due within 24 hours. Use your secure tracking link to pay.`
          : `Your request ${booking.reference} has been approved. A 60% deposit is due within 24 hours. Use your secure tracking link to pay.`
        : action === "decline"
          ? `Your request ${booking.reference} was declined. Contact ZOVA if you have questions.`
          : action === "retry_refund"
            ? `ZOVA has retried the eligible refund for booking ${booking.reference}. It will be returned to the original payment source.`
          : action === "cancel"
              ? refundResult?.initiated
                ? `Your booking ${booking.reference} was cancelled. A refund to the original payment source has been ${refundResult.pending ? "requested and is processing" : "processed"}.`
                : `Your booking ${booking.reference} was cancelled. Refund eligibility follows ZOVA's 48-hour cancellation policy. Contact ZOVA if you have questions.`
            : action === "complete"
              ? booking.payment_status === "paid"
                ? `Your booking ${booking.reference} is complete.`
                : `Your booking ${booking.reference} is complete. The remaining 40% balance is due within 24 hours after the event.`
              : `There is an update to your ZOVA booking ${booking.reference}.`;
    // Only token hashes are stored, so approval needs a fresh link rather than the original one.
    let paymentLink;
    if (action === "approve") {
      try {
        paymentLink = await createPaymentLink(booking.id);
      } catch (error) {
        console.error("Could not create the approval payment link:", error.message);
      }
    }
    let emailText = customerMessage ? `${noteText}\n\nMessage from ZOVA: ${customerMessage}` : noteText;
    let emailHtml;
    if (paymentLink) {
      const href = escapeHtml(paymentLink);
      emailHtml = `<p>${escapeHtml(emailText).replace(escapeHtml(booking.reference), `<a href="${href}">${escapeHtml(booking.reference)}</a>`).replace(/\n/g, "<br>")}</p><p><a href="${href}">Pay for your booking</a></p><p>This link is private. Please do not share it.</p>`;
      emailText += `\n\nPay here (private link, do not share): ${paymentLink}`;
    }
    const notificationResults = action || customerMessage || changes || approvedPriceNaira !== undefined
      ? await Promise.all([
          notifyEmail(booking.id, `booking_${action || "message"}`, booking.customer_email, `ZOVA booking update: ${booking.reference}`, emailText, emailHtml),
          notifyWhatsApp(booking.id, `booking_${action || "message"}`, booking.whatsapp_opt_in ? booking.customer_phone : null,
            booking.payment_model === "full" && ["approve", "complete"].includes(action)
              ? process.env[`WHATSAPP_TEMPLATE_${action.toUpperCase()}_FULL_PAYMENT`]
              : process.env[`WHATSAPP_TEMPLATE_${String(action || "MESSAGE").toUpperCase()}`], [booking.reference, status]),
        ].map((promise) => promise.catch(() => ({ status: "failed" }))))
      : [];
    json(res, 200, { bookingId: booking.id, status, refund: refundResult || undefined, paymentLink, notifications: notificationResults.map((item) => item.status) });
  } catch (error) {
    errorResponse(res, error);
  }
};
