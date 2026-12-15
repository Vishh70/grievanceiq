// backend/scripts/smoke_test_self_hosted_triage.js
// Self-hosted Phase 3 smoke test replacing smoke_test_gemini.js.
// Verifies end-to-end complaint triage with ZERO external AI inference dependencies:
//   - No GEMINI_API_KEY, no HF_TOKEN/HF_API_KEY/HUGGINGFACE_API_KEY
//   - Local ONNX Xenova/all-MiniLM-L6-v2 embeddings
//   - Self-hosted Python /predict-triage (severity + 9 hazards + 9 issue labels)
//   - Deterministic municipal recommendation synthesis
require('dotenv').config();

delete process.env.GEMINI_API_KEY;
delete process.env.GEMINI_MODEL;
delete process.env.GEMINI_FALLBACK_MODEL;
delete process.env.HF_TOKEN;
delete process.env.HF_API_KEY;
delete process.env.HUGGINGFACE_API_KEY;

process.env.USE_REAL_MODEL = 'true';

const { analyzeComplaint } = require('../src/services/aiService');
const { disposeExtractor, checkEmbeddingHealth } = require('../src/services/embeddingService');

async function runSelfHostedSmokeTest() {
  console.log('=== GrievanceIQ Phase 3 Self-Hosted Triage Smoke Test ===');
  const embHealth = checkEmbeddingHealth();
  console.log('[Embedding Health]:', embHealth);

  const testCases = [
    'Exposed live electric wires sparking beside flooded road outside government school.',
    'Municipal drinking water main burst leaking onto Main Road and washing away asphalt.',
    'Streetlight fused near garden corner, no exposed wires and no sparking.'
  ];

  for (const text of testCases) {
    const res = await analyzeComplaint(text, null, null, { metadata: { upvotes: 0 } });
    console.log('\n[Input]:', text);
    console.log(' -> Category:', res.category, '| Priority:', res.priority, '| Severity:', res.severityScore);
    console.log(' -> Department(s):', res.recommendedDepartments);
    console.log(' -> Hazards:', res.safetyHazards);
    console.log(' -> Suggested Action:', res.suggestedAction.slice(0, 140) + '...');
    console.log(' -> imageAnalyzed:', res.imageAnalyzed, '| Models:', JSON.stringify(res.modelVersions));

    if (!res.category || !res.priority || !res.suggestedAction || res.imageAnalyzed !== false) {
      throw new Error('Smoke test schema validation failed');
    }
  }

  await disposeExtractor();
  console.log('\n[SUCCESS] Self-hosted triage pipeline verified without external AI APIs.');
}

runSelfHostedSmokeTest().catch(async (err) => {
  console.error('[FAILED] Self-hosted triage smoke test error:', err.message);
  try { await disposeExtractor(); } catch (_) {}
  process.exit(1);
});
