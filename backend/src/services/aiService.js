// backend/src/services/aiService.js
// GrievanceIQ Phase 3 — Self-Hosted AI Triage Orchestrator
//
// Zero external AI APIs (no Gemini, no OpenAI, no hosted Hugging Face Inference).
// Uses:
//   1. Local ONNX Xenova/all-MiniLM-L6-v2 embeddings (reusing caller embedding when supplied)
//   2. Self-hosted Python ML service POST /predict-triage (9x multi-label + severity + 9x hazards + guardrails)
//   3. Deterministic municipal recommendation engine (civic_knowledge.json + routing_rules.json)

const { generateEmbedding } = require('./embeddingService');
const { predictTriage, LABEL_TO_ISSUE_TYPE, LABEL_TO_DEPARTMENT } = require('./mlService');
const { generateMunicipalRecommendation } = require('./recommendationService');

const PRIORITY_VALUES = ['Low', 'Medium', 'High', 'Critical'];

/**
 * Self-hosted complaint triage preserving the backward-compatible analyzeComplaint interface.
 * Throws explicitly if self-hosted inference is unavailable so durable BullMQ / worker
 * retries handle recovery without fabricating fake "PROCESSED" results.
 *
 * @param {string} text - Raw complaint text
 * @param {string|null} imageBase64 - Attached image base64 (not analyzed in Phase 3; marked imageAnalyzed: false)
 * @param {string|null} _mimeType - Unused in Phase 3 text-only triage
 * @param {object} [options]
 * @param {number[]} [options.embedding] - Precomputed 384-d MiniLM embedding to avoid redundant computation
 * @param {object} [options.metadata] - Optional complaint metadata ({ upvotes })
 */
async function analyzeComplaint(text, imageBase64 = null, _mimeType = null, options = {}) {
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('Complaint text is required for self-hosted AI triage.');
  }

  const trimmed = text.trim();
  const hasImage = Boolean(imageBase64);

  // Reuse precomputed 384-d MiniLM vector when supplied by complaintWorker.js
  let embedding = options.embedding;
  if (!Array.isArray(embedding) || embedding.length !== 384) {
    embedding = await generateEmbedding(trimmed);
  }
  if (!Array.isArray(embedding) || embedding.length !== 384) {
    throw new Error('Failed to generate valid 384-dimensional MiniLM embedding for triage.');
  }

  const metadata = {
    hasImage,
    upvotes: Number(options.metadata?.upvotes || 0)
  };

  // Call self-hosted Python triage inference (/predict-triage)
  const triage = await predictTriage(trimmed, embedding, metadata);

  const issueLabels = Array.isArray(triage.issueLabels) ? triage.issueLabels : [];
  const predictedIssueTypes =
    Array.isArray(triage.issueTypes) && triage.issueTypes.length > 0
      ? triage.issueTypes
      : [...new Set(issueLabels.map((l) => LABEL_TO_ISSUE_TYPE[l]).filter(Boolean))];

  const mlDepartments =
    Array.isArray(triage.departments) && triage.departments.length > 0
      ? triage.departments
      : [...new Set(issueLabels.map((l) => LABEL_TO_DEPARTMENT[l]).filter(Boolean))];

  const severityScore = Math.max(1, Math.min(10, Math.round(Number(triage.severityScore) || 4)));
  const priority = PRIORITY_VALUES.includes(triage.priority)
    ? triage.priority
    : (severityScore >= 8 ? 'Critical' : severityScore >= 6 ? 'High' : severityScore >= 4 ? 'Medium' : 'Low');

  const detectedHazardKeys = Array.isArray(triage.detectedHazardKeys) ? triage.detectedHazardKeys : [];
  const safetyHazards = Array.isArray(triage.safetyHazards) ? triage.safetyHazards : [];

  // Deterministic municipal recommendation synthesis
  const recommendation = generateMunicipalRecommendation({
    text: trimmed,
    predictedIssueTypes,
    severityScore,
    priority,
    detectedHazardKeys,
    safetyHazards,
    requiresReview: Boolean(triage.requiresReview),
    guardrails: triage.guardrails || {}
  });

  return {
    // Backward-compatible Stage 1 fields
    category: recommendation.category,
    priority,
    recommendedDepartment: recommendation.recommendedDepartment,
    keywords: recommendation.keywords,
    severityScore,
    safetyHazards,
    suggestedAction: recommendation.suggestedAction,

    // Phase 3 self-hosted provenance, uncertainty, and reusable ML output
    embedding,
    recommendedDepartments: recommendation.recommendedDepartments,
    safetyPrecautions: recommendation.safetyPrecautions,
    prerequisiteNotes: recommendation.prerequisiteNotes,
    requiresReview: Boolean(triage.requiresReview || recommendation.requiresHumanInspection),
    requiresHumanInspection: recommendation.requiresHumanInspection,
    reviewReasons: Array.isArray(triage.reviewReasons) ? triage.reviewReasons : [],
    confidence: triage.confidence ?? null,
    confidenceMargin: triage.confidenceMargin ?? null,
    provisionalRuleFallback: Boolean(triage.provisionalRuleFallback),
    evidence: Array.isArray(triage.evidence) ? triage.evidence : [],
    guardrails: triage.guardrails || {},
    imageAnalyzed: false,
    hasAttachedImage: hasImage,
    analysisMode: triage.analysisMode || 'text_only_phase3',
    modelVersions: {
      ...(triage.modelVersions || {}),
      recommendation: recommendation.recommendationEngineVersion
    },
    mlPrediction: {
      labels: issueLabels,
      issueTypes: predictedIssueTypes,
      probabilities: triage.issueProbabilities || {},
      departments: mlDepartments.length > 0 ? mlDepartments : recommendation.recommendedDepartments,
      fallbackUsed: Boolean(triage.issueFallbackUsed),
      fallbackMetadata: triage.issueFallbackMetadata || null,
      serviceAvailable: true
    }
  };
}

module.exports = {
  analyzeComplaint
};
