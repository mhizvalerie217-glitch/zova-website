"use strict";

const handlers = {
  auth: require("../handlers/admin-auth"),
  bookings: require("../handlers/admin-bookings"),
  creatives: require("../handlers/admin-creatives"),
  pricing: require("../handlers/admin-pricing"),
  "refund-preview": require("../handlers/admin-refund-preview"),
  users: require("../handlers/admin-users"),
};

module.exports = async function handler(req, res) {
  const route = req.query?.__zova_admin_route
    || new URL(req.url, "http://localhost").searchParams.get("__zova_admin_route");
  if (typeof route !== "string" || !Object.hasOwn(handlers, route)) {
    res.statusCode = 404;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "Not found." }));
    return;
  }
  return handlers[route](req, res);
};
