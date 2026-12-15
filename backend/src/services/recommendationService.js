// backend/src/services/recommendationService.js
// GrievanceIQ Phase 3 Task 8 — Deterministic, Auditable Municipal Recommendation Engine
//
// Replaces external Gemini free-text generation with domain-validated municipal rules
// backed by civic_knowledge.json, routing_rules.json, and departmentResolver.js.
// Keeps recommendation generation strictly separate from DB task creation and human approval.

const path = require('path');
const fs = require('fs');
const {
  CATEGORY_TO_DEPARTMENT,
  resolveRecommendedDepartments,
  resolveDisplayDepartment
} = require('../utils/departmentResolver');

const ROUTING_RULES_PATH = path.resolve(__dirname, '../../data/routing_rules.json');
const CIVIC_KNOWLEDGE_PATH = path.resolve(__dirname, '../../data/civic_knowledge.json');

const routingRules = JSON.parse(fs.readFileSync(ROUTING_RULES_PATH, 'utf-8'));
const civicKnowledge = JSON.parse(fs.readFileSync(CIVIC_KNOWLEDGE_PATH, 'utf-8'));

const ISSUE_TYPE_TO_LEGACY_CATEGORY = {
  'Road Damage': 'Roads',
  'Roadside Flooding': 'Drainage',
  'Drainage': 'Drainage',
  'Water Leakage': 'Water Supply',
  'Electric Pole': 'Electricity',
  'Streetlight': 'Electricity',
  'Traffic Signal': 'Traffic Signal',
  'Garbage': 'Waste Management',
  'Tree Hazard': 'Tree Hazard'
};

const HAZARD_PRECAUTIONS = {
  exposed_live_wire: 'Cordon off >= 5m perimeter immediately, treat wires as energized, and coordinate power isolation with Electricity Department before ground crew entry.',
  fire_risk: 'Alert emergency response if active flames/smoke persist, clear flammable debris nearby, and verify feeder shutoff before physical repairs.',
  flooding_risk: 'Deploy warning barricades near submerged spots, inspect hidden open manholes, and divert vehicular flow away from standing water.',
  traffic_obstruction: 'Position reflective traffic cones/diversion signage and dispatch traffic control ahead of road closure.',
  structural_damage: 'Restrict heavy vehicles and pedestrians around unstable structures or deep craters until structural stabilization completes.',
  water_contamination: 'Issue temporary boil/avoid-potable-use advisory to affected blocks, sample supply line, and isolate sewage/water cross-contamination point.',
  public_health_risk: 'Equip field workers with PPE, clear bio/solid waste promptly, and sanitize affected surroundings to prevent vector breeding.',
  fallen_tree: 'Keep pedestrians clear of tensioned limbs and verify absence of entangled overhead power lines before chainsaw clearing.',
  accident_risk: 'Deploy temporary hazard cones, reflective vests, and advance warning signs to mitigate collision/fall risk during inspection.'
};

const LEXICAL_ISSUE_HINTS = [
  { regex: /\b(pothole|crater|asphalt|sinkhole|road|paver)\b/i, issueType: 'Road Damage' },
  { regex: /\b(water pipe|pipeline|water main|tap water|water leak|handpump|drinking water)\b/i, issueType: 'Water Leakage' },
  { regex: /\b(drain|sewer|sewage|manhole|gutter|culvert|stormwater)\b/i, issueType: 'Drainage' },
  { regex: /\b(flood|flooded|flooding|waterlog|underpass|standing water)\b/i, issueType: 'Roadside Flooding' },
  { regex: /\b(electric|pole|wire|cable|transformer|short circuit|sparking)\b/i, issueType: 'Electric Pole' },
  { regex: /\b(streetlight|street light|lamp|bulb|darkness|pitch dark)\b/i, issueType: 'Streetlight' },
  { regex: /\b(traffic signal|red light|intersection signal|crossing signal)\b/i, issueType: 'Traffic Signal' },
  { regex: /\b(garbage|waste|trash|dumpster|bin|litter|carcass)\b/i, issueType: 'Garbage' },
  { regex: /\b(tree|branch|limb|uprooted)\b/i, issueType: 'Tree Hazard' }
];

const KEYWORD_LEXICON = [
  'pothole', 'road damage', 'sinkhole', 'water leakage', 'pipeline', 'burst',
  'flooding', 'waterlogging', 'drainage', 'sewage', 'manhole', 'contamination',
  'electric pole', 'live wire', 'sparking', 'fire', 'transformer', 'streetlight',
  'traffic signal', 'garbage', 'waste', 'fallen tree', 'school', 'hospital',
  'accident risk', 'collapse', 'resolved', 'inspection'
];

/**
 * Extract up to 6 deterministic domain keywords from complaint text + detected issues/hazards.
 */
function extractKeywords(text, issueTypes = [], safetyHazards = []) {
  const lower = (text || '').toLowerCase();
  const kws = new Set();

  for (const term of KEYWORD_LEXICON) {
    if (lower.includes(term)) {
      kws.add(term);
    }
    if (kws.size >= 6) break;
  }
  for (const it of issueTypes) {
    if (kws.size >= 6) break;
    kws.add(it.toLowerCase());
  }
  for (const hz of safetyHazards) {
    if (kws.size >= 6) break;
    kws.add(hz.toLowerCase());
  }
  if (kws.size === 0) {
    kws.add('civic inspection');
  }
  return Array.from(kws).slice(0, 6);
}

/**
 * Determine relevant issue types from ML classifier predictions with deterministic lexical support
 * when the ML ensemble falls back or returns partial matches.
 */
function resolveIssueTypes(text, predictedIssueTypes = []) {
  const issueSet = new Set();
  const validSet = new Set(routingRules.issueTypes || []);

  if (Array.isArray(predictedIssueTypes)) {
    for (const t of predictedIssueTypes) {
      if (validSet.has(t)) issueSet.add(t);
    }
  }

  // Augment with explicit unambiguous domain nouns if needed (without overriding existing predictions)
  if (issueSet.size === 0) {
    for (const hint of LEXICAL_ISSUE_HINTS) {
      if (hint.regex.test(text || '') && validSet.has(hint.issueType)) {
        issueSet.add(hint.issueType);
      }
    }
  }

  if (issueSet.size === 0) {
    issueSet.add('Road Damage'); // Safe general municipal infrastructure fallback only when wholly ambiguous
  }

  return Array.from(issueSet);
}

/**
 * Order departments/issues using causal `can_cause` edges from civic_knowledge.json
 * (e.g. Water Leakage -> Road Damage means Water Department acts before Road Department).
 */
function buildCausalPrerequisiteNotes(issueTypes = []) {
  const present = new Set(issueTypes);
  const notes = [];
  for (const edge of civicKnowledge) {
    if (edge.relation === 'can_cause' && present.has(edge.source) && present.has(edge.target)) {
      const srcDept = routingRules.departmentMapping[edge.source] || edge.source;
      const tgtDept = routingRules.departmentMapping[edge.target] || edge.target;
      notes.push(
        `Prerequisite sequence (${edge.source} -> ${edge.target}): Complete ${srcDept} mitigation before ${tgtDept} restoration.`
      );
    }
  }
  return notes;
}

/**
 * Generate a deterministic, auditable municipal remediation recommendation object.
 *
 * @param {object} params
 * @param {string} params.text - Raw complaint text
 * @param {string[]} [params.predictedIssueTypes] - Multi-label predicted issue types
 * @param {number} [params.severityScore] - Self-hosted severity (1-10)
 * @param {string} [params.priority] - Low | Medium | High | Critical
 * @param {string[]} [params.detectedHazardKeys] - Internal hazard keys from Phase 3 hazard model
 * @param {string[]} [params.safetyHazards] - Display names of detected hazards
 * @param {boolean} [params.requiresReview] - Upstream ambiguity/confidence review flag
 * @param {object} [params.guardrails] - Guardrail audit flags ({ resolvedHistorical, ambiguousInput })
 */
function generateMunicipalRecommendation({
  text = '',
  predictedIssueTypes = [],
  severityScore = 4,
  priority = 'Medium',
  detectedHazardKeys = [],
  safetyHazards = [],
  requiresReview = false,
  guardrails = {}
} = {}) {
  const issueTypes = resolveIssueTypes(text, predictedIssueTypes);
  const primaryIssue = issueTypes[0];
  const category = ISSUE_TYPE_TO_LEGACY_CATEGORY[primaryIssue] || 'Public Infrastructure';

  const mappedDepts = issueTypes
    .map((it) => routingRules.departmentMapping[it])
    .filter(Boolean);

  const recommendedDepartments = resolveRecommendedDepartments({
    mlDepartments: mappedDepts,
    category
  });
  const recommendedDepartment = resolveDisplayDepartment({
    recommendedDepartments,
    category,
    aiRecommendedDepartment: recommendedDepartments[0] || CATEGORY_TO_DEPARTMENT[category] || 'Road Department'
  });

  const keywords = extractKeywords(text, issueTypes, safetyHazards);

  // Build precautions from detected hazard keys
  const safetyPrecautions = [];
  for (const hKey of detectedHazardKeys) {
    if (HAZARD_PRECAUTIONS[hKey]) {
      safetyPrecautions.push(HAZARD_PRECAUTIONS[hKey]);
    }
  }

  // Build deterministic municipal remediation steps from routing_rules.json taskTemplates
  const actionParts = [];
  if (guardrails.resolvedHistorical) {
    actionParts.push(
      'Complaint text indicates issue may already be resolved/cleared; schedule a lightweight field verification check before dispatching full repair crews.'
    );
  } else {
    for (const issue of issueTypes) {
      const dept = routingRules.departmentMapping[issue] || recommendedDepartment;
      const templates = routingRules.taskTemplates[issue] || [];
      if (templates.length > 0) {
        const stepsSummary = templates.map((t) => `${t.title.toLowerCase()} (${t.description.replace(/\.$/, '')})`).join('; then ');
        actionParts.push(`[${dept} - ${issue}] ${stepsSummary}.`);
      }
    }
  }

  const prerequisiteNotes = buildCausalPrerequisiteNotes(issueTypes);
  if (prerequisiteNotes.length > 0) {
    actionParts.push(prerequisiteNotes.join(' '));
  }
  if (safetyPrecautions.length > 0) {
    actionParts.push(`Safety Precautions: ${safetyPrecautions[0]}`);
  }

  const requiresHumanInspection = Boolean(
    requiresReview ||
    severityScore >= 8 ||
    priority === 'Critical' ||
    guardrails.ambiguousInput ||
    guardrails.resolvedHistorical ||
    detectedHazardKeys.includes('exposed_live_wire') ||
    detectedHazardKeys.includes('fire_risk') ||
    detectedHazardKeys.includes('structural_damage') ||
    detectedHazardKeys.includes('water_contamination')
  );

  if (guardrails.ambiguousInput && safetyHazards.length === 0) {
    actionParts.push('Description is underspecified; human triage officer review recommended to confirm exact asset and location.');
  }

  const suggestedAction = actionParts.join(' ');

  return {
    category,
    primaryIssueType: primaryIssue,
    recommendedIssueTypes: issueTypes,
    recommendedDepartment,
    recommendedDepartments,
    keywords,
    suggestedAction,
    safetyPrecautions,
    prerequisiteNotes,
    requiresHumanInspection,
    recommendationEngineVersion: 'deterministic_municipal_kb_v1'
  };
}

module.exports = {
  generateMunicipalRecommendation,
  extractKeywords,
  resolveIssueTypes,
  buildCausalPrerequisiteNotes,
  HAZARD_PRECAUTIONS,
  ISSUE_TYPE_TO_LEGACY_CATEGORY
};
