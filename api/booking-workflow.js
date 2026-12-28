"use strict";

const crypto = require("node:crypto");
const { appUrl, notifyEmail } = require("../lib/notifications");
const {
  assertSameOrigin, audit, authenticateAdmin, env, errorResponse, json, method, rateLimit, supabase,
} = require("../lib/server");
const {
  confirmEvidenceUpload, createEvidenceDownload, createEvidenceUpload, creativeIdentity, customerBooking,
} = require("../lib/booking-workflow");

function rpcError(error) {
  if (error.providerCode === "P0001") throw Object.assign(new Error(error.message), { status: 409 });
  throw error;
}

async function emailCreative(creativeId, bookingId, subject, text) {
  const base = env("SUPABASE_URL").replace(/\/$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(`${base}/auth/v1/admin/users/${encodeURIComponent(creativeId)}`, {
    headers: { apikey: key, Authorization: `Bearer ${key}` },
  });
  if (!response.ok) throw new Error("Creative notification recipient could not be resolved.");
  const user = await response.json();
  if (!user.email) throw new Error("Creative account has no notification email.");
  return notifyEmail(bookingId, "booking_workflow_update", user.email, subject, text);
}

module.exports = async function handler(req, res) {
  if (method(req, res, ["POST"])) return;
  try {
    assertSameOrigin(req);
    if (!(await rateLimit(req, "booking-workflow", 40, 900))) return json(res, 429, { error: "Too many workflow requests. Try again later." });
    const body = req.body || {};
    const adminAction = ["admin_evidence", "admin_complaints", "admin_payouts", "admin_decide", "admin_finalize_transfer", "admin_retry_payout"].includes(body.action);
    if (adminAction) {
      const { user } = await authenticateAdmin(req, res);
      if (body.action === "admin_retry_payout") {
        const payoutId = body.payoutId;
        if (typeof payoutId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payoutId)) {
          return json(res, 400, { error: "Select a valid payout." });
        }
        const result = await supabase(`/rest/v1/creative_payouts?select=id,status,paystack_transfer_reference,paystack_transfer_code,paystack_recipient_code,creative_net_kobo&id=eq.${encodeURIComponent(payoutId)}&limit=1`);
        const payout = result.data?.[0];
        if (!payout || payout.status !== "manual_review") return json(res, 409, { error: "Payout is not awaiting manual review." });
        if (payout.paystack_transfer_reference) {
          const response = await fetch(`https://api.paystack.co/transfer/verify/${encodeURIComponent(payout.paystack_transfer_reference)}`, {
            headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}` },
          });
          const transfer = await response.json();
          if (response.ok && transfer.status && transfer.data && typeof transfer.data.status === "string") {
            if (transfer.data.reference !== payout.paystack_transfer_reference
              || Number(transfer.data.amount) !== Number(payout.creative_net_kobo)
              || transfer.data.currency !== "NGN") {
              return json(res, 409, { error: "Paystack transfer details do not match this payout. Keep it in manual review." });
            }
            if (transfer.data.status === "success") {
              const verifiedRecipient = typeof transfer.data.recipient === "object"
                ? transfer.data.recipient?.recipient_code : transfer.data.recipient;
              if (!payout.paystack_recipient_code || verifiedRecipient !== payout.paystack_recipient_code) {
                return json(res, 409, { error: "The payout destination does not match. Keep it in manual review." });
              }
              await supabase("/rest/v1/rpc/record_payout_transfer", {
                method: "POST",
                body: JSON.stringify({ p_payout_id: payout.id, p_transfer_code: payout.paystack_transfer_code, p_state: "success", p_error: null }),
              });
              return json(res, 200, { status: "released" });
            }
            if (["pending", "otp", "in_progress"].includes(transfer.data.status)) {
              await supabase("/rest/v1/rpc/record_payout_transfer", {
                method: "POST",
                body: JSON.stringify({
                  p_payout_id: payout.id, p_transfer_code: transfer.data.transfer_code || payout.paystack_transfer_code,
                  p_state: transfer.data.status === "otp" ? "otp" : "pending", p_error: null,
                }),
              });
              return json(res, 200, { status: transfer.data.status });
            }
            if (!["failed", "reversed"].includes(transfer.data.status)) {
              return json(res, 409, { error: "Paystack transfer state needs manual investigation; no retry was made." });
            }
          } else if (response.status !== 404) {
            return json(res, 502, { error: "Paystack transfer status could not be verified; no retry was made." });
          }
        }
        await supabase("/rest/v1/rpc/admin_retry_payout", {
          method: "POST",
          body: JSON.stringify({ p_payout_id: payout.id, p_actor_id: user.id, p_actor_email: user.email }),
        });
        return json(res, 200, { status: "eligible", message: "Payout safely re-queued. The server will send it only if PAYOUTS_ENABLED is true." });
      }
          if (body.action === "admin_finalize_transfer") {
            const { payoutId, otp } = body;
            if (typeof payoutId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(payoutId)
              || typeof otp !== "string" || !/^[0-9]{4,10}$/.test(otp)) {
              return json(res, 400, { error: "Enter the payout ID and a valid Paystack OTP." });
            }
            const payouts = await supabase(`/rest/v1/creative_payouts?select=id,status,paystack_transfer_code,paystack_transfer_reference&id=eq.${encodeURIComponent(payoutId)}&limit=1`);
            const payout = payouts.data?.[0];
            if (!payout || payout.status !== "transferring" || !payout.paystack_transfer_code) {
              return json(res, 409, { error: "This payout is not awaiting Paystack OTP." });
            }
            const response = await fetch("https://api.paystack.co/transfer/finalize_transfer", {
              method: "POST",
              headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`, "Content-Type": "application/json" },
              body: JSON.stringify({ transfer_code: payout.paystack_transfer_code, otp }),
            });
            const finalized = await response.json();
            if (!response.ok || !finalized.status) return json(res, 502, { error: "Paystack could not finalize this transfer. Check its status before retrying." });
            const status = "pending";
            const record = await supabase("/rest/v1/rpc/record_payout_transfer", {
              method: "POST",
              body: JSON.stringify({ p_payout_id: payout.id, p_transfer_code: payout.paystack_transfer_code, p_state: status, p_error: null }),
            });
            await audit("payout_transfer_finalized", "creative_payout", payout.id, user, { status });
            return json(res, 200, { status: record.data?.status || status });
          }
          if (body.action === "admin_decide") {
            const { complaintId, resolution, responsible, refundKobo, note } = body;
            if (typeof complaintId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(complaintId)) {
              return json(res, 400, { error: "Select a valid complaint." });
            }
            if (!["no_refund", "partial_refund", "full_refund"].includes(resolution)
              || !["creative", "zova"].includes(responsible)
              || typeof note !== "string" || note.trim().length < 5 || note.length > 4000
              || !Number.isSafeInteger(refundKobo) || refundKobo < 0 || refundKobo > 100_000_000_000
              || (resolution !== "no_refund" && refundKobo <= 0)) {
              return json(res, 400, { error: "Enter a valid decision, responsible party, rationale and refund amount." });
            }
            const refundReference = `zova_refund_${crypto.randomUUID().replace(/-/g, "")}`;
            let decision;
            try {
              decision = await supabase("/rest/v1/rpc/admin_decide_complaint", {
                method: "POST",
                body: JSON.stringify({
                  p_complaint_id: complaintId, p_actor_id: user.id, p_resolution: resolution,
                  p_responsible: responsible, p_refund_kobo: refundKobo,
                  p_note: note, p_refund_reference: refundReference,
                }),
              });
            } catch (error) { rpcError(error); }
            if (decision.data?.status === "manual_review") return json(res, 200, decision.data);
            const complaint = await supabase(`/rest/v1/booking_complaints?select=booking_id&id=eq.${encodeURIComponent(complaintId)}&limit=1`);
            const bookingId = complaint.data?.[0]?.booking_id;
            if (!bookingId) throw new Error("Resolved complaint booking could not be loaded.");
            if (decision.data?.status === "payout_eligible") {
              const bookingResult = await supabase(`/rest/v1/bookings?select=reference,customer_email,creative_id&id=eq.${bookingId}&limit=1`);
              const booking = bookingResult.data?.[0];
              await Promise.allSettled([
                notifyEmail(bookingId, "complaint_resolved_no_refund", booking.customer_email, `Complaint decision: ${booking.reference}`,
                  `ZOVA resolved the complaint for ${booking.reference} with no refund. The creative payout is eligible for release.`),
                emailCreative(booking.creative_id, bookingId, `Complaint resolved: ${booking.reference}`,
                  `ZOVA resolved the complaint for ${booking.reference} with no refund. Your payout is eligible for release.`),
              ]);
              return json(res, 200, decision.data);
            }
            try {
              const response = await fetch("https://api.paystack.co/refund", {
                method: "POST",
                headers: { Authorization: `Bearer ${env("PAYSTACK_SECRET_KEY")}`, "Content-Type": "application/json" },
                body: JSON.stringify({
                  transaction: decision.data.transaction_id,
                  amount: decision.data.refund_kobo,
                  reference: refundReference,
                  currency: "NGN",
                  customer_note: `Refund for ZOVA complaint on booking ${bookingId}`,
                }),
              });
              const refund = await response.json();
              if (!response.ok || !refund.status) throw new Error("Paystack could not initiate the approved refund.");
              const providerState = refund.data?.status === "processed" ? "processed" : "processing";
              await supabase(`/rest/v1/booking_refunds?paystack_reference=eq.${encodeURIComponent(refundReference)}`, {
                method: "PATCH",
                headers: { Prefer: "return=minimal" },
                body: JSON.stringify({ status: providerState, paystack_refund_id: refund.data?.id ? String(refund.data.id) : null, updated_at: new Date().toISOString() }),
              });
              if (providerState === "processed") {
                await supabase("/rest/v1/rpc/finish_booking_refund", {
                  method: "POST",
                  body: JSON.stringify({ p_paystack_reference: refundReference, p_paystack_refund_id: String(refund.data?.id || ""), p_state: "processed" }),
                });
              }
              await audit("complaint_refund_initiated", "booking_complaint", complaintId, user, {
                resolution, refundKobo: decision.data.refund_kobo, providerState,
              });
              return json(res, 200, { ...decision.data, status: providerState === "processed" ? "processed" : "refund_processing" });
            } catch (error) {
              await supabase("/rest/v1/rpc/finish_booking_refund", {
                method: "POST",
                body: JSON.stringify({ p_paystack_reference: refundReference, p_paystack_refund_id: null, p_state: "failed" }),
              });
              throw Object.assign(new Error("The decision was recorded, but Paystack could not process the refund. It is held for administrator review."), { status: 502 });
            }
          }
      if (body.action === "admin_evidence") {
        const evidence = await supabase(`/rest/v1/booking_evidence?select=id,booking_id,submitted_as,evidence_type,object_path,content_type,created_at&booking_id=eq.${encodeURIComponent(body.bookingId)}&upload_state=eq.uploaded&order=created_at.asc`);
        const items = await Promise.all((evidence.data || []).map(async (item) => ({
          ...item, downloadUrl: await createEvidenceDownload(item.object_path),
        })));
        return json(res, 200, { evidence: items });
      }
      if (body.action === "admin_payouts") {
        const payouts = await supabase("/rest/v1/creative_payouts?select=*,booking:bookings(reference,status),creative:creative_profiles(display_name,payout_bank_name,payout_account_last4)&order=created_at.desc&limit=500");
        return json(res, 200, { payouts: payouts.data || [] });
      }
      const result = await supabase("/rest/v1/booking_complaints?select=*,booking:bookings(id,reference,customer_name,customer_email,creative_id,status,price_total_naira),messages:booking_complaint_messages(id,author_role,body,evidence_ids,created_at)&status=neq.resolved&order=created_at.asc");
      const complaints = await Promise.all((result.data || []).map(async (item) => {
        const evidence = await supabase(`/rest/v1/booking_evidence?select=id,submitted_as,evidence_type,object_path,content_type,created_at&booking_id=eq.${item.booking_id}&upload_state=eq.uploaded&order=created_at.asc`);
        return {
          ...item,
          evidence: await Promise.all((evidence.data || []).map(async (file) => ({
            ...file, downloadUrl: await createEvidenceDownload(file.object_path),
          }))),
        };
      }));
      return json(res, 200, { complaints, adminId: user.id });
    }

    let booking;
    let actor;
    let role;
    if (body.token) {
      booking = await customerBooking(body.token);
      actor = null;
      role = "customer";
    } else {
      actor = await creativeIdentity(req);
      role = "creative";
      if (typeof body.bookingId !== "string") return json(res, 400, { error: "Booking ID is required." });
      const result = await supabase(`/rest/v1/bookings?select=*&id=eq.${encodeURIComponent(body.bookingId)}&creative_id=eq.${encodeURIComponent(actor.id)}&limit=1`);
      booking = result.data?.[0];
      if (!booking) return json(res, 404, { error: "Assigned booking not found." });
    }

    if (body.action === "upload_url") {
      if (role === "creative") {
        const profile = await supabase(`/rest/v1/creative_profiles?select=status&user_id=eq.${encodeURIComponent(actor.id)}&limit=1`);
        if (profile.data?.[0]?.status !== "approved") return json(res, 403, { error: "Only an approved assigned creative can submit evidence." });
      }
      if (role === "customer" && (booking.payment_status !== "paid" || !["confirmed", "awaiting_customer_confirmation", "disputed", "under_admin_review"].includes(booking.status))) {
        return json(res, 409, { error: "This booking is not eligible for customer evidence." });
      }
      if (role === "creative" && !["confirmed", "disputed", "under_admin_review"].includes(booking.status)) {
        return json(res, 409, { error: "This booking is not eligible for creative evidence." });
      }
      const uploaded = await createEvidenceUpload(booking.id, actor, role, body.evidenceType, body.contentType);
      return json(res, 201, uploaded);
    }
    if (body.action === "customer_evidence") {
      if (role !== "customer") return json(res, 403, { error: "Customer tracking access is required." });
      const evidence = await supabase(`/rest/v1/booking_evidence?select=id,evidence_type,object_path,content_type,created_at&booking_id=eq.${booking.id}&submitted_as=eq.creative&upload_state=eq.uploaded&evidence_type=in.(delivery,handover,completion)&order=created_at.asc`);
      return json(res, 200, { evidence: await Promise.all((evidence.data || []).map(async (item) => ({
        ...item, downloadUrl: await createEvidenceDownload(item.object_path),
      }))) });
    }
    if (body.action === "confirm_upload") {
      return json(res, 200, await confirmEvidenceUpload(booking.id, actor, role, body.path));
    }
    if (body.action === "complete") {
      if (role !== "creative" || actor.creativeStatus !== "approved") return json(res, 403, { error: "Only an approved assigned creative can submit completion." });
      try {
        await supabase("/rest/v1/rpc/creative_submit_delivery", {
          method: "POST",
          body: JSON.stringify({ p_booking_id: booking.id, p_actor_id: actor.id, p_items: body.evidence }),
        });
      } catch (error) { rpcError(error); }
      await Promise.allSettled([
        notifyEmail(booking.id, "delivery_submitted", booking.customer_email, `Please confirm receipt: ${booking.reference}`,
          `Your creative submitted delivery evidence for booking ${booking.reference}. Review the delivery in your secure tracker and confirm receipt or report a problem: ${appUrl("/track.html")}`),
        notifyEmail(booking.id, "delivery_submitted_admin", env("ADMIN_EMAIL"), `Delivery submitted: ${booking.reference}`,
          `The assigned creative submitted delivery evidence for ${booking.reference}.`),
      ]);
      return json(res, 200, { status: "awaiting_customer_confirmation" });
    }
    if (body.action === "confirm_receipt") {
      if (role !== "customer") return json(res, 403, { error: "Customer tracking access is required." });
      let result;
      try {
        result = await supabase("/rest/v1/rpc/customer_confirm_receipt", {
          method: "POST", body: JSON.stringify({ p_booking_id: booking.id }),
        });
      } catch (error) { rpcError(error); }
      const payout = result.data;
      const creative = await supabase(`/rest/v1/bookings?select=creative_id&id=eq.${booking.id}&limit=1`);
      await Promise.allSettled([
        notifyEmail(booking.id, "receipt_confirmed", booking.customer_email, `Receipt confirmed: ${booking.reference}`,
          `You confirmed receipt for booking ${booking.reference}. The creative payout is now eligible for release.`),
        emailCreative(creative.data?.[0]?.creative_id, booking.id, `Customer confirmed receipt: ${booking.reference}`,
          `The customer confirmed receipt for ${booking.reference}. Your payout of ₦${(payout.creative_net_kobo / 100).toLocaleString("en-NG")} is eligible for release.`),
        notifyEmail(booking.id, "payout_eligible_admin", env("ADMIN_EMAIL"), `Payout eligible: ${booking.reference}`,
          `Customer receipt is confirmed for ${booking.reference}; the creative payout is eligible for release.`),
      ]);
      return json(res, 200, { status: "payout_eligible" });
    }
    if (body.action === "complaint") {
      if (role !== "customer") return json(res, 403, { error: "Customer tracking access is required." });
      let result;
      try {
        result = await supabase("/rest/v1/rpc/customer_open_complaint", {
          method: "POST",
          body: JSON.stringify({ p_booking_id: booking.id, p_customer_user_id: null, p_reason: body.reason, p_evidence: body.evidence || [] }),
        });
      } catch (error) { rpcError(error); }
      await Promise.allSettled([
        notifyEmail(booking.id, "complaint_opened_admin", env("ADMIN_EMAIL"), `Customer complaint: ${booking.reference}`,
          `A customer reported a problem with ${booking.reference}. Complaint ID: ${result.data}`),
        emailCreative(booking.creative_id, booking.id, `Customer reported a problem: ${booking.reference}`,
          `A customer reported a problem with booking ${booking.reference}. Sign in to your ZOVA creative account to review and respond.`),
      ]);
      return json(res, 201, { complaintId: result.data, status: "disputed" });
    }
    if (body.action === "complaint_reply") {
      if (role !== "creative" || actor.creativeStatus !== "approved") return json(res, 403, { error: "Only the approved assigned creative can respond." });
      try {
        await supabase("/rest/v1/rpc/creative_reply_to_complaint", {
          method: "POST",
          body: JSON.stringify({ p_complaint_id: body.complaintId, p_actor_id: actor.id, p_body: body.message, p_items: body.evidence || [] }),
        });
      } catch (error) { rpcError(error); }
      await Promise.allSettled([
        notifyEmail(booking.id, "complaint_response_admin", env("ADMIN_EMAIL"),
          `Creative responded to complaint: ${booking.reference}`, `The creative responded to the complaint for ${booking.reference}.`),
        notifyEmail(booking.id, "complaint_response_customer", booking.customer_email,
          `Creative responded: ${booking.reference}`, `The creative has responded to your complaint for ${booking.reference}. ZOVA is reviewing the evidence.`),
      ]);
      return json(res, 200, { status: "under_admin_review" });
    }
    return json(res, 400, { error: "Invalid workflow action." });
  } catch (error) {
    errorResponse(res, error);
  }
};
