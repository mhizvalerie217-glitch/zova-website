"use strict";

const { errorResponse, json, method, rateLimit, supabase } = require("../lib/server");
const { creativeIdentity } = require("../lib/booking-workflow");

module.exports = async function handler(req, res) {
  if (method(req, res, ["GET"])) return;
  try {
    const creative = await creativeIdentity(req);
    if (!(await rateLimit(req, "creative-jobs", 60, 900))) return json(res, 429, { error: "Too many requests. Try again later." });
    const result = await supabase(`/rest/v1/bookings?select=id,reference,event_type,event_start,location,duration_hours,services,price_total_naira,price_snapshot,status,payment_status,booking_complaints(id,status,reason,created_at)&creative_id=eq.${encodeURIComponent(creative.id)}&order=created_at.desc&limit=100`);
    json(res, 200, { jobs: (result.data || []).map(({ price_snapshot, ...job }) => ({
      ...job, editedPictureCount: price_snapshot?.editedPictureCount ?? 0,
    })) });
  } catch (error) {
    errorResponse(res, error);
  }
};
