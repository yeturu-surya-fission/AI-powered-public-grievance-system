/**
 * Dynamic Priority Score Service
 * Computes: BasePriorityScore + ProblemSeverity + AgingScore + LocationBonus
 * - Base: tier of the complaint (High/Medium/Low)
 * - Problem severity: per-complaint points from what the problem actually is (see classificationRules)
 * - Aging: small per-day increase so old complaints are not forgotten
 * - Location: bonus for sensitive places
 */

const { BASE_SCORES, AGING_POINTS_PER_DAY, AGING_MAX_DAYS, SENSITIVE_LOCATION_BONUS } = require('../config/scoring');
const { problemSeverity } = require('./classificationRules');

/**
 * Problem severity from the complaint text and location (computed here, so existing complaints pick it up too)
 */
function getProblemSeverity(complaint) {
  return problemSeverity(complaint.complaintText || '', complaint.location || '');
}

/**
 * Get base score from basePriority (or legacy priority)
 */
function getBaseScore(complaint) {
  const p = complaint.basePriority || complaint.priority || 'Medium';
  return BASE_SCORES[p] ?? BASE_SCORES.Medium;
}

/**
 * Days since creation (only count unresolved days for aging)
 */
function getDaysPending(complaint) {
  const created = new Date(complaint.createdAt);
  const until = complaint.status === 'Resolved' ? new Date(complaint.updatedAt) : new Date();
  const ms = until - created;
  return Math.max(0, Math.floor(ms / (24 * 60 * 60 * 1000)));
}

/**
 * Aging score: AGING_POINTS_PER_DAY per full day unresolved (capped at AGING_MAX_DAYS).
 */
function getAgingScore(complaint) {
  if (complaint.status === 'Resolved') return 0;
  const days = Math.min(getDaysPending(complaint), AGING_MAX_DAYS);
  return days * AGING_POINTS_PER_DAY;
}

/**
 * Sensitive location bonus: +20 if complaint/location mentions sensitive keywords
 */
function getLocationBonus(complaint) {
  // Set once at classification time (whole-word keyword match), so no re-scanning text here
  return complaint.sensitiveLocation === true ? SENSITIVE_LOCATION_BONUS : 0;
}

/**
 * Calculate final priority score and explanation.
 * Recalculate when: complaint fetched, status changed, or day passed.
 */
function calculatePriorityScore(complaint) {
  const baseScore = getBaseScore(complaint);
  const severity = getProblemSeverity(complaint);
  const agingScore = getAgingScore(complaint);
  const locationBonus = getLocationBonus(complaint);
  const total = Math.max(0, baseScore + severity.points + agingScore + locationBonus);

  const daysPending = getDaysPending(complaint);
  const explanation = {
    aiReason: complaint.priorityReason || 'Classified by system.',
    basePriority: complaint.basePriority || complaint.priority,
    baseScore,
    severityScore: severity.points,
    severitySignals: severity.signals,
    agingScore,
    agingDays: complaint.status === 'Resolved' ? 0 : daysPending,
    locationBonus: locationBonus > 0 ? SENSITIVE_LOCATION_BONUS : 0,
    sensitiveLocation: locationBonus > 0,
    escalatedByRules: complaint.escalatedByRules === true,
    finalScore: total,
    summary: []
  };

  if (explanation.aiReason) explanation.summary.push(explanation.aiReason);
  if (severity.points !== 0) explanation.summary.push(`${severity.points > 0 ? '+' : ''}${severity.points} points (problem severity: ${severity.signals.map((s) => s.label).join(', ') || 'no severity signals'}).`);
  if (agingScore > 0) explanation.summary.push(`+${agingScore} points (${daysPending} day(s) pending${daysPending > AGING_MAX_DAYS ? `, aging capped at ${AGING_MAX_DAYS} days` : ''}).`);
  if (locationBonus > 0) explanation.summary.push(`+${locationBonus} points (sensitive location).`);
  if (explanation.escalatedByRules) explanation.summary.push('Priority increased by rules (safety/duration/location).');

  return {
    priorityScore: total,
    daysPending,
    explanation
  };
}

/**
 * Enrich a single complaint (or plain object) with computed score and explanation.
 * Mutates and returns the same object with priorityScore, daysPending, priorityExplanation.
 */
function enrichComplaint(complaint) {
  const doc = complaint.toObject ? complaint.toObject() : { ...complaint };
  const result = calculatePriorityScore(doc);
  doc.priorityScore = result.priorityScore;
  doc.daysPending = result.daysPending;
  doc.priorityExplanation = result.explanation;
  return doc;
}

/**
 * Sort complaints by final score DESC, then createdAt ASC (older first when tie).
 */
function sortByPriorityScore(complaints) {
  const enriched = complaints.map((c) => enrichComplaint(c));
  enriched.sort((a, b) => {
    if (b.priorityScore !== a.priorityScore) return b.priorityScore - a.priorityScore;
    return new Date(a.createdAt) - new Date(b.createdAt);
  });
  return enriched;
}

module.exports = {
  calculatePriorityScore,
  enrichComplaint,
  sortByPriorityScore,
  getDaysPending,
  BASE_SCORES,
  AGING_POINTS_PER_DAY,
  SENSITIVE_LOCATION_BONUS,
  AGING_MAX_DAYS
};
