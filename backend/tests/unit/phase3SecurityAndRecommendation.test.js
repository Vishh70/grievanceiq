// tests/unit/phase3SecurityAndRecommendation.test.js
// Phase 3 verification:
//  1. Zero external AI inference SDK or HTTP calls (Gemini & hosted Hugging Face removed)
//  2. Deterministic municipal recommendation engine accuracy across civic hazards & causal DAGs
//  3. Hardened image upload validation (signature/ext/MIME consistency, decode checks, temp cleanup)

const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');

const embeddingService = require('../../src/services/embeddingService');
const { generateMunicipalRecommendation } = require('../../src/services/recommendationService');
const upload = require('../../src/middleware/upload');

describe('Phase 3 External AI Absence & Local Artifact Verification', () => {
  afterEach(() => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.HF_TOKEN;
    delete process.env.HF_API_KEY;
    delete process.env.HUGGINGFACE_API_KEY;
  });

  it('does not retain @google/generative-ai dependency or Gemini references in package.json', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')
    );
    expect(pkg.dependencies['@google/generative-ai']).toBeUndefined();
    expect(embeddingService.DEFAULT_HF_ROUTER_URL).toBeUndefined();
  });

  it('keeps embedding provider local-onnx even when HF_TOKEN or GEMINI_API_KEY are set', async () => {
    process.env.GEMINI_API_KEY = 'injected_external_key';
    process.env.HF_TOKEN = 'hf_injected_token';
    process.env.HUGGINGFACE_API_KEY = 'hf_injected_token_2';

    const origFetch = global.fetch;
    const fetchSpy = jest.fn(() => {
      throw new Error('External network call forbidden during self-hosted embedding inference');
    });
    global.fetch = fetchSpy;

    try {
      const health = embeddingService.checkEmbeddingHealth();
      expect(health.provider).toBe('local-onnx');
      expect(health.model).toBe('Xenova/all-MiniLM-L6-v2');

      const vec = await embeddingService.generateEmbedding('Deep pothole near main college gate');
      expect(vec).toHaveLength(384);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      global.fetch = origFetch;
    }
  });
});

describe('Phase 3 Deterministic Municipal Recommendation Engine', () => {
  it('recommends Road Department inspection, precautions, and resurfacing for pothole with accident risk', () => {
    const rec = generateMunicipalRecommendation({
      text: 'Deep pothole near Main Road bus stop causing two-wheeler accidents.',
      predictedIssueTypes: ['Road Damage'],
      severityScore: 7,
      priority: 'High',
      detectedHazardKeys: ['structural_damage', 'accident_risk'],
      safetyHazards: ['Structural Damage / Collapse Risk', 'Accident Risk']
    });

    expect(rec.category).toBe('Roads');
    expect(rec.recommendedDepartment).toBe('Road Department');
    expect(rec.suggestedAction).toContain('[Road Department - Road Damage]');
    expect(rec.suggestedAction.toLowerCase()).toContain('repair road surface');
    expect(rec.safetyPrecautions.length).toBeGreaterThan(0);
    expect(rec.recommendationEngineVersion).toBe('deterministic_municipal_kb_v1');
  });

  it('recommends Water Department isolation and pipeline repair for water leakage', () => {
    const rec = generateMunicipalRecommendation({
      text: 'Municipal drinking water pipeline leaking near Sector 5.',
      predictedIssueTypes: ['Water Leakage'],
      severityScore: 6,
      priority: 'High',
      detectedHazardKeys: [],
      safetyHazards: []
    });

    expect(rec.category).toBe('Water Supply');
    expect(rec.recommendedDepartment).toBe('Water Department');
    expect(rec.suggestedAction.toLowerCase()).toContain('isolate/repair pipeline');
  });

  it('includes both Water and Road Departments plus causal prerequisite note for burst pipe causing potholes', () => {
    const rec = generateMunicipalRecommendation({
      text: 'Water pipeline burst leaking onto road and causing deep pothole.',
      predictedIssueTypes: ['Water Leakage', 'Road Damage'],
      severityScore: 8,
      priority: 'Critical',
      detectedHazardKeys: ['structural_damage', 'accident_risk'],
      safetyHazards: ['Structural Damage / Collapse Risk', 'Accident Risk']
    });

    expect(rec.recommendedDepartments).toEqual(expect.arrayContaining(['Water Department', 'Road Department']));
    expect(rec.prerequisiteNotes[0]).toContain('Water Leakage -> Road Damage');
    expect(rec.prerequisiteNotes[0]).toContain('Water Department');
    expect(rec.requiresHumanInspection).toBe(true);
  });

  it('flags resolved historical complaints for lightweight verification rather than full emergency crew dispatch', () => {
    const rec = generateMunicipalRecommendation({
      text: 'The fallen tree reported yesterday was already cleared this morning.',
      predictedIssueTypes: ['Tree Hazard'],
      severityScore: 1,
      priority: 'Low',
      detectedHazardKeys: [],
      safetyHazards: [],
      requiresReview: true,
      guardrails: { resolvedHistorical: true, ambiguousInput: false }
    });

    expect(rec.suggestedAction).toContain('lightweight field verification check');
    expect(rec.requiresHumanInspection).toBe(true);
  });
});

describe('Phase 3 Hardened Upload Validation Tests', () => {
  let tmpDir;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'grievanceiq-upload-test-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('accepts a genuinely valid decoded PNG image with matching extension and MIME', async () => {
    const filePath = path.join(tmpDir, 'valid.png');
    await sharp({
      create: { width: 64, height: 64, channels: 3, background: { r: 20, g: 120, b: 220 } }
    }).png().toFile(filePath);

    const res = await upload.validateUploadedImageFile({
      path: filePath,
      originalname: 'valid.png',
      mimetype: 'image/png'
    });
    expect(res.detectedFormat).toBe('png');
    expect(res.width).toBe(64);
    expect(res.height).toBe(64);
  });

  it('rejects a PNG payload disguised with a .jpg extension or mismatched MIME type', async () => {
    const filePath = path.join(tmpDir, 'spoof.jpg');
    await sharp({
      create: { width: 32, height: 32, channels: 3, background: { r: 10, g: 10, b: 10 } }
    }).png().toFile(filePath);

    await expect(upload.validateUploadedImageFile({
      path: filePath,
      originalname: 'spoof.jpg',
      mimetype: 'image/jpeg'
    })).rejects.toThrow(/do not match/i);
  });

  it('rejects a truncated/corrupt PNG stream even with valid magic header', async () => {
    const validPath = path.join(tmpDir, 'source.png');
    const truncPath = path.join(tmpDir, 'truncated.png');
    await sharp({
      create: { width: 128, height: 128, channels: 3, background: { r: 100, g: 50, b: 20 } }
    }).png().toFile(validPath);

    const buf = fs.readFileSync(validPath);
    fs.writeFileSync(truncPath, buf.subarray(0, Math.min(buf.length - 10, 40)));

    await expect(upload.validateUploadedImageFile({
      path: truncPath,
      originalname: 'truncated.png',
      mimetype: 'image/png'
    })).rejects.toThrow();
  });

  it('unlinks temporary files via cleanupUploadedFile', () => {
    const filePath = path.join(tmpDir, 'temp.png');
    fs.writeFileSync(filePath, 'dummy');
    expect(fs.existsSync(filePath)).toBe(true);
    upload.cleanupUploadedFile({ path: filePath });
    expect(fs.existsSync(filePath)).toBe(false);
  });
});
