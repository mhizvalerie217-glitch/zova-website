"use strict";

const { calculatePrice, DEFAULT_PRICING } = require("../lib/pricing");
const { bookingRates } = require("../lib/creative-rates");
const { appUrl, notifyEmail, notifyWhatsApp } = require("../lib/notifications");
const { env, errorResponse, json, method, randomToken, rateLimit, supabase } = require("../lib/server");

const MAX_BODY_LENGTH = 6000;

function cleanText(value, maxLength) {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function validEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function escapeHtml(value) {
  return value.replace(/[&<>"']/g, (char) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    if (!(await rateLimit(req, "booking-submit", 8, 3600))) return json(res, 429, { error: "Too many booking attempts. Please try again later." });
    const body = req.body || {};
    const name = cleanText(body.name, 120);
    const email = cleanText(body.email, 254).toLowerCase();
    const phone = cleanText(body.phone, 32);
    const eventType = cleanText(body.eventType, 100);
    const location = cleanText(body.location, 300);
    const details = cleanText(body.details, MAX_BODY_LENGTH);
    const bookingMode = body.bookingMode === "package" || body.bookingMode === "editing"
      ? body.bookingMode
      : "standard";
    const isEditing = bookingMode === "editing";
    const start = isEditing ? null : new Date(body.eventStart);
    const duration = Number(body.durationHours);
    const services = Array.isArray(body.services) ? body.services : [];
    const isContent = bookingMode === "standard" && services.length === 1 && services[0] === "content_creation";
    const attendees = isContent ? 1 : Number(body.attendeesCount);
    const coverage = isContent ? "selected_people" : body.coveragePreference;
    const selectedCount = isContent ? 1 : Number(body.coverageCount);

    const creativeId = body.creativeId || null;
    if (creativeId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(creativeId)) {
      return json(res, 400, { error: "Select an available creative." });
    }
    if (!name || !validEmail(email) || !phone || !eventType) {
      return json(res, 400, { error: "Enter your name, a valid email, phone number and event type." });
    }
    if (phone.replace(/\D/g, "").length < 7) return json(res, 400, { error: "Enter a valid phone number." });
    if (!isEditing && (!Number.isFinite(start?.getTime()) || !location)) {
      return json(res, 400, { error: "Enter an event date, start time and location." });
    }
    if (start && start.getTime() < Date.now()) return json(res, 400, { error: "The event start time must be in the future." });
    if (!isEditing && (!Number.isFinite(duration) || duration <= 0 || duration > 48 || !Number.isInteger(attendees) || attendees < 1 || attendees > 10000)) {
      return json(res, 400, { error: "Enter a valid duration and attendee count." });
    }
    if (!isEditing && bookingMode === "standard" && !["selected_people", "everyone"].includes(coverage)) {
      return json(res, 400, { error: "Select who should be captured." });
    }
    if (coverage === "selected_people" && (!Number.isInteger(selectedCount) || selectedCount < 1 || selectedCount > attendees)) {
      return json(res, 400, { error: "The number of people to capture must be between 1 and the event attendance." });
    }
    if (bookingMode === "standard" && !services.length) return json(res, 400, { error: "Select photography, videography, or both." });
    if (bookingMode === "standard" && !isContent && services.some((service) => !["photography", "videography"].includes(service))) {
      return json(res, 400, { error: "Select photography, videography, or both." });
    }
    if (isContent && !["short", "long"].includes(body.editType)) {
      return json(res, 400, { error: "Select two short videos or two long videos." });
    }
    if (isContent && duration > 2) {
      return json(res, 400, { error: "Content creation packages include up to 2 hours." });
    }
    if (bookingMode === "package" && (!Number.isInteger(attendees) || attendees < 1 || attendees > 10000)) {
      return json(res, 400, { error: "Enter a valid event attendee count." });
    }
    if (bookingMode === "package" && !["event", "romantic"].includes(body.packageType)) {
      return json(res, 400, { error: "Select a valid special full-event package." });
    }
    if (bookingMode === "package"
      && ((body.packageType === "event" && !["Birthday", "Wedding"].includes(eventType))
        || (body.packageType === "romantic" && !["Proposal", "Romantic date"].includes(eventType)))) {
      return json(res, 400, { error: "Choose an occasion that matches the selected full-event package." });
    }
    if (isEditing && !["short", "long"].includes(body.editType)) {
      return json(res, 400, { error: "Select short or long video editing." });
    }
    if (body.editedPictureCount !== undefined
      && (!Number.isSafeInteger(body.editedPictureCount) || body.editedPictureCount < 0 || body.editedPictureCount > 10000
        || (body.editedPictureCount > 0 && (isEditing || (bookingMode === "standard" && !services.includes("photography")))))) {
      return json(res, 400, { error: "Enter a whole number of edited pictures between 0 and 10,000 for a photography booking." });
    }

    const configResult = await supabase("/rest/v1/pricing_config?select=rates,version&id=eq.1&limit=1");
    const config = configResult.data?.[0];
    if (!config) throw new Error("Pricing configuration is not installed.");
    const selectedRates = await bookingRates(creativeId, config, isEditing ? ["editing"] : bookingMode === "package" ? ["photography", "videography"] : services, body.editedPictureCount);
    const attendeeCount = Number.isInteger(attendees) && attendees > 0 ? attendees : 1;
    const calculated = calculatePrice({
      bookingMode,
      packageType: body.packageType,
      durationHours: duration,
      attendeeCount,
      coverageCount: coverage === "everyone" || bookingMode === "package" ? attendeeCount : selectedCount,
      coveragePreference: bookingMode === "package" ? "package" : coverage,
      services: bookingMode === "package" ? ["photography", "videography"] : services,
      editType: body.editType,
      editedPictureCount: body.editedPictureCount,
    }, { ...DEFAULT_PRICING, ...selectedRates.rates });
    if (creativeId && (!Number.isSafeInteger(body.quotedTotal) || body.quotedTotal !== calculated.total)) {
      return json(res, 409, { error: "The creative's price has changed. Refresh the estimate and try again." });
    }

    const { token, digest } = randomToken();
    const reference = `ZV-${Date.now().toString(36).toUpperCase()}-${require("node:crypto").randomBytes(3).toString("hex").toUpperCase()}`;
    const booking = {
      reference,
      customer_name: name,
      customer_email: email,
      customer_phone: phone,
      whatsapp_opt_in: body.whatsappOptIn === true,
      event_type: eventType,
      event_start: start?.toISOString() || null,
      location: location || "Remote video editing",
      duration_hours: isEditing ? 0 : Math.ceil(duration),
      attendees_count: attendeeCount,
      coverage_preference: bookingMode === "package" ? "package" : isEditing ? "selected_people" : coverage,
      coverage_count: isEditing ? 0 : coverage === "everyone" || bookingMode === "package" ? attendeeCount : selectedCount,
      coverage_category: calculated.coverageLabel,
      booking_mode: bookingMode,
      package_type: bookingMode === "package" ? body.packageType : null,
      services: bookingMode === "package" ? ["photography", "videography"] : isEditing ? ["editing"] : [...new Set(services)],
      edit_type: isEditing || isContent ? body.editType : null,
      details,
      price_total_naira: calculated.total,
      price_service_naira: calculated.serviceAmount,
      price_transport_naira: calculated.transportation,
      price_snapshot: { ...calculated, total: calculated.total, rates: { ...DEFAULT_PRICING, ...selectedRates.rates }, creativeRates: selectedRates.creativeRates },
      pricing_version: config.version,
      creative_id: creativeId,
    };
    let saved;
    try {
      saved = await supabase("/rest/v1/rpc/create_booking_request", {
        method: "POST",
        body: JSON.stringify({
          p_booking: booking,
          p_token_hash: digest,
          p_expires_at: new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
        }),
      });
    } catch (error) {
      if (creativeId && error.providerCode === "P0001" && ["Creative is not available", "Creative does not offer the selected services", "Creative rates have changed"].includes(error.message)) {
        throw Object.assign(new Error("This creative is no longer available for the selected services. Please choose another."), { status: 409 });
      }
      throw error;
    }
    const row = saved.data;
    if (!row) throw new Error("The booking request was not saved.");

    const trackingLink = `${appUrl("/track.html")}#token=${encodeURIComponent(token)}`;
    const customerNotice = `We received your ZOVA request ${reference}. It is pending review and is not confirmed. Open your private booking link to track it and pay after ZOVA approves: ${trackingLink}`;
    const customerNoticeHtml = `<p>We received your ZOVA request <a href="${escapeHtml(trackingLink)}">${escapeHtml(reference)}</a>. It is pending review and is not confirmed.</p><p>Open your private booking link to track it and pay after ZOVA approves. Please do not share this link.</p>`;
    const adminNotice = `New booking request ${reference} from ${name} (${email}, ${phone}). ${eventType}; ${start ? start.toISOString() : "video editing"}; ${calculated.serviceLabel}; ${calculated.coverageLabel}; ${calculated.hours || "—"} hour(s); estimated total ₦${calculated.total.toLocaleString("en-NG")}.`;
    const delivery = async (send) => {
      try { return await send(); } catch { return { status: "failed" }; }
    };
    const [customerEmail, adminEmail, adminWhatsApp] = await Promise.all([
      delivery(() => notifyEmail(row.id, "booking_requested", email, `ZOVA received your request ${reference}`, customerNotice, customerNoticeHtml)),
      delivery(() => notifyEmail(row.id, "booking_requested_admin", env("ADMIN_EMAIL"), `New ZOVA request ${reference}`, adminNotice)),
      delivery(() => notifyWhatsApp(row.id, "booking_requested_admin", process.env.ZOVA_WHATSAPP_NUMBER || "+2348123555812",
        process.env.WHATSAPP_TEMPLATE_BOOKING_REQUESTED, [reference, name, eventType])),
    ]);

    json(res, 201, {
      reference,
      status: "requested",
      message: "Your request was received. It is not confirmed until ZOVA approves it and verifies full payment.",
      trackingLink,
      price: {
        totalNaira: calculated.total,
        service: calculated.serviceLabel,
        coverage: calculated.coverageLabel,
        people: calculated.coveredPeople,
        hours: calculated.hours,
        editedPictureCount: calculated.editedPictureCount || 0,
        editedPictureAmount: calculated.editedPictureAmount || 0,
      },
      notifications: { customerEmail: customerEmail.status, adminEmail: adminEmail.status, adminWhatsApp: adminWhatsApp.status },
    });
  } catch (error) {
    errorResponse(res, error);
  }
};
