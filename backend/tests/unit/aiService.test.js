// tests/unit/aiService.test.js
// Self-hosted Phase 3 Triage Orchestrator Tests (zero external AI dependencies).

jest.mock('../../src/services/embeddingService', () => ({
  generateEmbedding: jest.fn()
}));

jest.mock('../../src/services/mlService', () => {
  const actual = jest.requireActual('../../src/services/mlService');
  return {
    ...actual,
    predictTriage: jest.fn()
  };
});

const { analyzeComplaint } = require('../../src/services/aiService');
const { generateEmbedding } = require('../../src/services/embeddingService');
const { predictTriage } = require('../../src/services/mlService');

describe('Self-Hosted AI Triage Service Unit Tests', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.GEMINI_API_KEY;
    delete process.env.GEMINI_MODEL;
    delete process.env.HF_TOKEN;
    delete process.env.HF_API_KEY;
    delete process.env.HUGGINGFACE_API_KEY;
  });

  it('reuses caller-supplied 384-d MiniLM embedding without recomputing it', async () => {
    const precomputed = new Array(384).fill(0.05);
    predictTriage.mockResolvedValue({
      severityScore: 9,
      priority: 'Critical',
      priorityProbabilities: { Low: 0.01, Medium: 0.02, High: 0.07, Critical: 0.9 },
      detectedHazardKeys: ['exposed_live_wire', 'accident_risk'],
      safetyHazards: ['Exposed Live Electrical Wire', 'Accident Risk'],
      issueLabels: ['electric_pole_flag'],
      issueTypes: ['Electric Pole'],
      issueProbabilities: { electric_pole_flag: 0.97 },
      departments: ['Electricity Department'],
      issueFallbackUsed: false,
      confidence: 0.9,
      confidenceMargin: 0.83,
      requiresReview: true,
      reviewReasons: [],
      provisionalRuleFallback: false,
      evidence: ['Exposed Live Electrical Wire (p=0.96)'],
      guardrails: { resolvedHistorical: false, suppressedNegatedHazards: [], ambiguousInput: false },
      imageAnalyzed: false,
      analysisMode: 'text_only_phase3',
      modelVersions: { embedding: 'minilm-l6-v2-v1', severity: 'severity_hybrid_ordinal_lr_v1' }
    });

    const result = await analyzeComplaint(
      'Sparking live wire fallen outside primary school gate.',
      'base64_attached_img',
      'image/jpeg',
      { embedding: precomputed, metadata: { upvotes: 2 } }
    );

    expect(generateEmbedding).not.toHaveBeenCalled();
    expect(predictTriage).toHaveBeenCalledTimes(1);
    expect(predictTriage).toHaveBeenCalledWith(
      'Sparking live wire fallen outside primary school gate.',
      precomputed,
      { hasImage: true, upvotes: 2 }
    );
    expect(result.category).toBe('Electricity');
    expect(result.priority).toBe('Critical');
    expect(result.severityScore).toBe(9);
    expect(result.recommendedDepartment).toBe('Electricity Department');
    expect(result.safetyHazards).toEqual(['Exposed Live Electrical Wire', 'Accident Risk']);
    expect(result.suggestedAction).toContain('[Electricity Department - Electric Pole]');
    expect(result.imageAnalyzed).toBe(false);
    expect(result.hasAttachedImage).toBe(true);
    expect(result.analysisMode).toBe('text_only_phase3');
    expect(result.modelVersions.recommendation).toBe('deterministic_municipal_kb_v1');
    expect(result.mlPrediction.serviceAvailable).toBe(true);
  });

  it('generates local MiniLM embedding once if caller omits precomputed vector', async () => {
    const generated = new Array(384).fill(0.08);
    generateEmbedding.mockResolvedValue(generated);
    predictTriage.mockResolvedValue({
      severityScore: 6,
      priority: 'High',
      detectedHazardKeys: ['structural_damage'],
      safetyHazards: ['Structural Damage / Collapse Risk'],
      issueLabels: ['road_damage_flag'],
      issueTypes: ['Road Damage'],
      departments: ['Road Department'],
      issueProbabilities: { road_damage_flag: 0.94 },
      issueFallbackUsed: false,
      guardrails: { resolvedHistorical: false, suppressedNegatedHazards: [], ambiguousInput: false }
    });

    const result = await analyzeComplaint('Deep pothole near main market road.');
    expect(generateEmbedding).toHaveBeenCalledTimes(1);
    expect(result.category).toBe('Roads');
    expect(result.priority).toBe('High');
    expect(result.recommendedDepartment).toBe('Road Department');
  });

  it('propagates ML triage service unavailability instead of fabricating fallback predictions', async () => {
    const precomputed = new Array(384).fill(0.04);
    predictTriage.mockRejectedValue(new Error('ML Triage Service unavailable: ECONNREFUSED'));

    await expect(
      analyzeComplaint('Broken water main flooding Main Road', null, null, { embedding: precomputed })
    ).rejects.toThrow('ML Triage Service unavailable');
  });

  it('rejects empty complaint text immediately', async () => {
    await expect(analyzeComplaint('   ')).rejects.toThrow('Complaint text is required');
  });
});
