// benchmarks/bench_phase3_e2e.js
// Phase 3 Task 11 — End-to-End Node Self-Hosted Complaint Triage Benchmark & Failure Recovery Test
// Spawns Python ML service on ephemeral port, exercises real local Xenova/all-MiniLM-L6-v2
// + /predict-triage + deterministic municipal recommendation engine, measures RSS, p50/p95,
// concurrency=2 behavior, and verifies failure detection & recovery when ML service stops/restarts.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const http = require('http');

const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const RESULTS_DIR = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

const PORT = 5014;
const SECRET = 'phase3_node_e2e_bench_secret';
process.env.ML_SERVICE_URL = `http://127.0.0.1:${PORT}`;
process.env.ML_SERVICE_SECRET = SECRET;
process.env.USE_REAL_MODEL = 'true';

const { analyzeComplaint } = require(path.join(BACKEND_DIR, 'src', 'services', 'aiService'));
const { disposeExtractor } = require(path.join(BACKEND_DIR, 'src', 'services', 'embeddingService'));

function pct(sorted, q) {
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

function summarize(arr) {
  const s = [...arr].sort((a, b) => a - b);
  const avg = s.reduce((a, b) => a + b, 0) / s.length;
  return {
    count: s.length,
    avg_ms: Number(avg.toFixed(2)),
    p50_ms: pct(s, 0.5),
    p95_ms: pct(s, 0.95),
    throughput_rps: Number((1000 / avg).toFixed(2))
  };
}

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; });
      res.on('end', () => {
        try {
          resolve({ status: res.statusCode, data: JSON.parse(body) });
        } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

function startPythonMl() {
  const py = process.platform === 'win32'
    ? path.join(BACKEND_DIR, '.venv', 'Scripts', 'python.exe')
    : path.join(BACKEND_DIR, '.venv', 'bin', 'python');
  const script = path.join(BACKEND_DIR, 'ml', 'inference', 'grievanceiq_inference.py');
  return spawn(py, [script], {
    env: { ...process.env, PORT: String(PORT), ML_SERVICE_SECRET: SECRET, OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
    stdio: 'ignore'
  });
}

async function waitHealthy(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await httpGetJson(`http://127.0.0.1:${PORT}/health`);
      if (r.status === 200 && r.data.triage_models_loaded) return Date.now() - start;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('Python ML server health check timed out');
}

async function main() {
  let proc = startPythonMl();
  try {
    const mlStartupMs = await waitHealthy();
    const cases = [
      'Exposed high-tension live cable sparking outside school gate after heavy rain.',
      'Municipal water main burst washing away road asphalt and flooding lane.',
      'Deep sharp pothole on outer curve near petrol pump damaging bike rims.',
      'Overflowing sewer manhole flooding street behind market clinic.',
      'Single streetlight fused near garden; no exposed wires and no sparking.'
    ];

    // Cold/warmup first call
    const tWarm0 = performance.now();
    await analyzeComplaint(cases[0]);
    const coldNodeE2eMs = Number((performance.now() - tWarm0).toFixed(2));
    const peakRssInit = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

    // Sequential 25 real end-to-end triages (local MiniLM + Python /predict-triage + Recommendation Engine)
    const seqLats = [];
    for (let i = 0; i < 25; i++) {
      const t0 = performance.now();
      const out = await analyzeComplaint(cases[i % cases.length]);
      seqLats.push(performance.now() - t0);
      if (!out.category || !out.suggestedAction || out.imageAnalyzed !== false) {
        throw new Error('Unexpected triage output structure');
      }
    }

    // Bounded concurrency c=2 (10 calls)
    const concLats = [];
    const runBatch = async (startIdx) => {
      for (let k = 0; k < 5; k++) {
        const t0 = performance.now();
        await analyzeComplaint(cases[(startIdx + k) % cases.length]);
        concLats.push(performance.now() - t0);
      }
    };
    await Promise.all([runBatch(0), runBatch(2)]);

    const steadyRssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(2));

    // Recovery test: kill Python -> verify explicit error -> restart Python -> verify recovery
    proc.kill();
    await new Promise((r) => setTimeout(r, 600));
    let failedExplicitly = false;
    try {
      await analyzeComplaint(cases[0]);
    } catch (err) {
      failedExplicitly = err.message.includes('ML Triage Service unavailable');
    }

    proc = startPythonMl();
    const recoveryRestartMs = await waitHealthy();
    const recoveredOut = await analyzeComplaint(cases[0]);
    const recoveredOk = recoveredOut.severityScore >= 8 && recoveredOut.priority === 'Critical';

    const report = {
      benchmark: 'phase3_node_e2e_self_hosted_triage',
      platform: process.platform,
      render_linux_cgroup_verified: false,
      ml_cold_start_ms: mlStartupMs,
      node_first_e2e_ms: coldNodeE2eMs,
      node_rss_mb: { after_init: peakRssInit, after_load: steadyRssMb },
      e2e_sequential_ms: summarize(seqLats),
      e2e_concurrency_2_ms: summarize(concLats),
      failure_recovery: {
        failed_explicitly_without_fake_fallback: failedExplicitly,
        restart_healthy_ms: recoveryRestartMs,
        recovered_critical_prediction_ok: recoveredOk
      }
    };

    const outPath = path.join(RESULTS_DIR, 'phase3_e2e_benchmark.json');
    fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    try { proc.kill(); } catch (_) {}
    await disposeExtractor();
  }
}

main().catch(async (err) => {
  console.error(err);
  try { await disposeExtractor(); } catch (_) {}
  process.exit(1);
});
