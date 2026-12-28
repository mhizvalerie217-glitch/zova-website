"use strict";

function roundPercent(amount, percent) {
  return Math.floor((amount * percent + 50) / 100);
}

function calculateRefundAllocation(totalKobo, refundKobo, responsible) {
  if (!Number.isSafeInteger(totalKobo) || totalKobo <= 0
    || !Number.isSafeInteger(refundKobo) || refundKobo <= 0 || refundKobo >= totalKobo
    || !["creative", "zova"].includes(responsible)
    || totalKobo > 100_000_000_000) {
    throw new Error("Enter a valid partial refund and select the responsible party.");
  }
  const commissionKobo = roundPercent(totalKobo, 15);
  const creativeGrossKobo = totalKobo - commissionKobo;
  const zovaRefundShareKobo = roundPercent(refundKobo, responsible === "zova" ? 60 : 40);
  const creativeRefundShareKobo = refundKobo - zovaRefundShareKobo;
  if (zovaRefundShareKobo > commissionKobo || creativeRefundShareKobo > creativeGrossKobo) {
    return { manualSettlementRequired: true };
  }
  return {
    manualSettlementRequired: false,
    commissionKobo,
    zovaRefundShareKobo,
    creativeRefundShareKobo,
    zovaRemainingKobo: commissionKobo - zovaRefundShareKobo,
    creativeRemainingKobo: creativeGrossKobo - creativeRefundShareKobo,
  };
}

module.exports = { calculateRefundAllocation };
