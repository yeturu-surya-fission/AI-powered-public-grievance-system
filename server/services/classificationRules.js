/**
 * Rule-based layer applied on top of the AI result, plus a keyword fallback
 * classifier used when the AI service is unavailable.
 * Matching is whole-word / whole-phrase so "firewall" does not match "fire".
 */
const DEPARTMENTS = ['Roads', 'Electricity', 'Drainage', 'Sanitation'];
const PRIORITIES = ['High', 'Medium', 'Low'];

// Words that force High on their own. "fire" and "hospital" are deliberately not here:
// "fire hydrant" or "hospital road" are not emergencies. Fire risk is handled by SEVERITY_SIGNALS.
const HIGH_PRIORITY_KEYWORDS = ['accident', 'accidents', 'emergency', 'collapse', 'collapsed', 'injured', 'electrocution', 'live wire', 'exposed wire', 'open manhole', 'sparking', 'gas leak', 'on fire'];
const SENSITIVE_LOCATION_KEYWORDS = ['school', 'hospital', 'main road', 'market', 'junction', 'highway', 'bus stop', 'college', 'temple', 'mosque', 'church'];
const LONG_DURATION_PATTERNS = [
  /\b(\d+|several|many|few)\s+(weeks?|months?)\b/,
  /\b([5-9]|\d{2,})\s+days\b/,
  /\bsince\s+(last\s+)?(week|month|long)\b/,
  /\b(long time|no one came|nobody came|ignored|not resolved|still not)\b/
];

const DEPT_KEYWORDS = {
  Roads: ['road', 'pothole', 'potholes', 'footpath', 'sidewalk', 'bridge', 'traffic', 'signal', 'speed breaker', 'highway', 'crack', 'asphalt'],
  Electricity: ['electric', 'electricity', 'power', 'street light', 'streetlight', 'light', 'lights', 'transformer', 'wire', 'wires', 'pole', 'voltage', 'outage', 'blackout', 'meter'],
  Drainage: ['drain', 'drainage', 'sewer', 'sewage', 'waterlogging', 'water logging', 'manhole', 'overflow', 'flood', 'flooding', 'clogged'],
  Sanitation: ['garbage', 'waste', 'trash', 'litter', 'dustbin', 'sweeping', 'dump', 'smell', 'stink', 'sanitation', 'toilet', 'mosquito', 'cleanliness']
};

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function hasWord(text, kw) {
  return new RegExp(`(^|[^a-z0-9])${escapeRe(kw)}($|[^a-z0-9])`).test(text);
}
function firstMatch(text, list) {
  return list.find((kw) => hasWord(text, kw)) || null;
}

/**
 * Problem severity: points that depend on WHAT the problem is, so each complaint scores differently.
 * Each category counts at most once (first matching word). Total is clamped to [MIN, MAX].
 */
const SEVERITY_SIGNALS = [
  { label: 'life-safety hazard', points: 40, words: ['electrocution', 'electrocuted', 'live wire', 'exposed wire', 'open manhole', 'collapse', 'collapsed', 'injured', 'injury', 'sparking', 'drowning', 'gas leak', 'short circuit'] },
  { label: 'accident or fire risk', points: 25, words: ['accident', 'accidents', 'on fire', 'catch fire', 'catching fire', 'fire hazard', 'fire risk', 'fire broke', 'burning', 'explosion'] },
  { label: 'people at risk', points: 15, words: ['children', 'child', 'kids', 'elderly', 'senior citizens', 'disabled', 'wheelchair', 'pregnant', 'patients', 'pedestrians'] },
  { label: 'health hazard', points: 10, words: ['sewage', 'stink', 'stench', 'mosquito', 'mosquitoes', 'dengue', 'malaria', 'contaminated', 'infection', 'rats', 'rodents', 'flies'] },
  { label: 'wide impact', points: 10, words: ['whole colony', 'entire colony', 'entire area', 'whole area', 'many houses', 'several houses', 'many families', 'several families', 'whole street', 'locality', 'neighbourhood', 'neighborhood', 'everyone', 'all residents'] },
  { label: 'access blocked', points: 5, words: ['blocked', 'blocking', 'no access', 'traffic jam', 'cannot pass'] },
  { label: 'minor or cosmetic', points: -10, words: ['minor', 'cosmetic', 'aesthetic', 'slightly', 'small crack', 'little'] }
];
const SEVERITY_MIN = -10;
const SEVERITY_MAX = 60;

/** Returns { points, signals: [{ label, keyword, points }] } for the problem described in the complaint. */
function problemSeverity(complaintText, location = '') {
  const text = `${(complaintText || '').toLowerCase()} ${(location || '').toLowerCase()}`;
  const signals = [];
  let points = 0;
  for (const s of SEVERITY_SIGNALS) {
    const keyword = firstMatch(text, s.words);
    if (keyword) {
      points += s.points;
      signals.push({ label: s.label, keyword, points: s.points });
    }
  }
  return { points: Math.max(SEVERITY_MIN, Math.min(SEVERITY_MAX, points)), signals };
}

function applyRuleOverrides(complaintText, location, aiResult) {
  const text = `${(complaintText || '').toLowerCase()} ${(location || '').toLowerCase()}`;
  let basePriority = aiResult.basePriority || 'Medium';
  let reason = aiResult.reason || '';
  let escalatedByRules = false;
  let sensitiveLocation = false;
  const add = (msg) => { reason = reason ? `${reason} ${msg}` : msg; };

  const safetyKw = firstMatch(text, HIGH_PRIORITY_KEYWORDS);
  let safetyEscalated = false;
  if (safetyKw && basePriority !== 'High') {
    basePriority = 'High';
    escalatedByRules = true;
    safetyEscalated = true;
    add(`[Rule: "${safetyKw}" detected - escalated to High.]`);
  }

  const locKw = firstMatch(text, SENSITIVE_LOCATION_KEYWORDS);
  if (locKw) {
    sensitiveLocation = true;
    if (basePriority === 'Low') {
      basePriority = 'Medium';
      escalatedByRules = true;
      add(`[Sensitive location: "${locKw}" - priority increased.]`);
    } else {
      add(`[Sensitive location: "${locKw}".]`);
    }
  }

  // Duration rule runs unless a safety rule already set High; a sensitive-location promotion does not block it
  if (!safetyEscalated && LONG_DURATION_PATTERNS.some((re) => re.test(text))) {
    if (basePriority === 'Low') {
      basePriority = 'Medium';
      escalatedByRules = true;
      add('[Long-standing issue - priority increased.]');
    } else if (basePriority === 'Medium') {
      basePriority = 'High';
      escalatedByRules = true;
      add('[Long-standing issue - escalated to High.]');
    }
  }

  return { basePriority, reason, escalatedByRules, sensitiveLocation };
}

/** Keyword fallback: returns { department|null, basePriority, reason, confidence } */
function fallbackClassify(complaintText, location = '') {
  const text = `${(complaintText || '').toLowerCase()} ${(location || '').toLowerCase()}`;
  let best = null;
  let bestScore = 0;
  for (const dept of DEPARTMENTS) {
    const score = DEPT_KEYWORDS[dept].filter((kw) => hasWord(text, kw)).length;
    if (score > bestScore) { best = dept; bestScore = score; }
  }
  return {
    department: best,
    basePriority: 'Medium',
    reason: best
      ? 'AI service unavailable - classified using keyword matching. Please review.'
      : 'AI service unavailable and no keywords matched - needs manual review.',
    confidence: best ? Math.min(0.6, 0.3 + bestScore * 0.1) : 0
  };
}

module.exports = { DEPARTMENTS, PRIORITIES, applyRuleOverrides, fallbackClassify, problemSeverity };
