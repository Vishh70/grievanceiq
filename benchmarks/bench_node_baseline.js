// benchmarks/bench_node_baseline.js
// Phase 2 Task 2: Reproducible benchmark for Node.js Express backend,
// Xenova/all-MiniLM-L6-v2 embeddings, Platt calibration, and Sharp image preprocessing.

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const RESULTS_DIR = path.join(__dirname, 'results');
fs.mkdirSync(RESULTS_DIR, { recursive: true });

// Ensure backend node_modules can be resolved cleanly
module.paths.push(path.join(BACKEND_DIR, 'node_modules'));

const sharp = require('sharp');
const { pipeline, env } = require('@xenova/transformers');
const { calibrateProbability } = require(path.join(BACKEND_DIR, 'src/services/calibrationService'));
const createApp = require(path.join(BACKEND_DIR, 'src/app'));

const CONSTRAINED = process.argv.includes('--constrained');
const ITERATIONS = parseInt(process.env.BENCH_ITERS || '60', 10);

function mb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function stats(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const sum = sorted.reduce((a, b) => a + b, 0);
  const p = (q) => sorted[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  return {
    count: n,
    avg_ms: Number((sum / n).toFixed(3)),
    min_ms: Number(sorted[0].toFixed(3)),
    p50_ms: Number(p(0.50).toFixed(3)),
    p95_ms: Number(p(0.95).toFixed(3)),
    p99_ms: Number(p(0.99).toFixed(3)),
    max_ms: Number(sorted[n - 1].toFixed(3)),
    throughput_rps: Number((1000 / (sum / n)).toFixed(2)),
  };
}

function dirSizeBytes(dirPath) {
  if (!fs.existsSync(dirPath)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) total += dirSizeBytes(full);
    else total += fs.statSync(full).size;
  }
  return total;
}

async function createSyntheticCivicImage(width, height) {
  // Generate realistic noisy RGB gradient simulating street/pothole photo
  const channels = 3;
  const buf = Buffer.alloc(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * channels;
      const noise = ((x * 37 + y * 91) ^ (x * y)) & 0x3f;
      buf[idx] = Math.min(255, Math.floor((x / width) * 140) + noise);
      buf[idx + 1] = Math.min(255, Math.floor((y / height) * 120) + noise);
      buf[idx + 2] = Math.min(255, 90 + noise);
    }
  }
  return sharp(buf, { raw: { width, height, channels } })
    .jpeg({ quality: 90 })
    .toBuffer();
}

async function main() {
  const modeLabel = CONSTRAINED ? 'constrained' : 'local';
  const rssStart = process.memoryUsage().rss;
  const heapStart = process.memoryUsage().heapUsed;
  let peakRss = rssStart;
  const trackPeak = () => {
    const r = process.memoryUsage().rss;
    if (r > peakRss) peakRss = r;
    return r;
  };

  // 1. Express app factory benchmark
  const tApp0 = performance.now();
  const app = createApp();
  const appInitMs = performance.now() - tApp0;
  const rssAfterApp = trackPeak();

  // Start ephemeral HTTP server to benchmark /api/health & concurrent handling
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const port = server.address().port;

  // Benchmark Express /api/health (note: DB/ML unavailable locally, tests HTTP router overhead)
  const httpSamples = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    await fetch(`http://127.0.0.1:${port}/api/health`).catch(() => {});
    httpSamples.push(performance.now() - t0);
  }
  await new Promise((r) => server.close(r));

  // 2. Existing MiniLM embedding model benchmark
  const modelCacheDir = path.join(BACKEND_DIR, 'node_modules/@xenova/transformers/.cache/Xenova/all-MiniLM-L6-v2');
  const modelSizeBytes = dirSizeBytes(modelCacheDir);

  if (CONSTRAINED) {
    env.backends.onnx.wasm.numThreads = 1;
  }

  const tLoad0 = performance.now();
  const extractor = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', {
    local_files_only: fs.existsSync(modelCacheDir),
  });
  const modelInitMs = performance.now() - tLoad0;
  const rssAfterModelLoad = trackPeak();

  const sampleTexts = [
    'Large waterlogged pothole on MG Road near central bus stop causing severe traffic hazard and two-wheeler accidents.',
    'Exposed live electric wire hanging from damaged pole near school gate, sparks observed during rain.',
    'Overflowing sewage drainage line flooding residential street for three days with foul odor.',
    'Uncollected garbage heap blocking footpath outside hospital main entrance.',
    'Fallen tree branch blocking lane and leaning on street light pole after heavy winds.',
  ];

  // Warmup (5 runs)
  for (let i = 0; i < 5; i++) {
    await extractor(sampleTexts[i % sampleTexts.length], { pooling: 'mean', normalize: true });
  }
  const rssAfterWarmup = trackPeak();

  // Sequential repeated inference & memory growth check
  const embLatencies = [];
  const cpuBefore = process.cpuUsage();
  const wallBefore = performance.now();
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now();
    await extractor(sampleTexts[i % sampleTexts.length], { pooling: 'mean', normalize: true });
    embLatencies.push(performance.now() - t0);
    trackPeak();
  }
  const wallAfter = performance.now();
  const cpuDiff = process.cpuUsage(cpuBefore);
  const cpuUtilPct = Number((((cpuDiff.user + cpuDiff.system) / 1000) / (wallAfter - wallBefore) * 100).toFixed(2));
  const rssAfterSeq = trackPeak();

  // Bounded concurrency test (c = 1, 2, 4, 8)
  const concurrencyResults = {};
  for (const c of [1, 2, 4, 8]) {
    const batchLatencies = [];
    const tBatch0 = performance.now();
    await Promise.all(
      Array.from({ length: c }, async (_, idx) => {
        const t0 = performance.now();
        await extractor(sampleTexts[idx % sampleTexts.length], { pooling: 'mean', normalize: true });
        batchLatencies.push(performance.now() - t0);
      })
    );
    const totalMs = performance.now() - tBatch0;
    trackPeak();
    concurrencyResults[`concurrency_${c}`] = {
      wall_ms: Number(totalMs.toFixed(2)),
      per_request_avg_ms: Number((batchLatencies.reduce((a, b) => a + b, 0) / c).toFixed(2)),
      effective_rps: Number(((c * 1000) / totalMs).toFixed(2)),
      rss_mb: mb(process.memoryUsage().rss),
    };
  }

  // 3. Platt calibration micro-benchmark (Node calibrationService)
  const calSamples = [];
  for (let i = 0; i < 1000; i++) {
    const t0 = performance.now();
    calibrateProbability(0.73, i % 2 === 0 ? 'Duplicate' : 'Related');
    calSamples.push(performance.now() - t0);
  }

  // 4. Image decoding, base64 round-trip & Sharp preprocessing benchmark
  const rawImgBuf = await createSyntheticCivicImage(1280, 960);
  const rawBase64 = rawImgBuf.toString('base64');
  const imgSamples = [];
  let compressedBytes = 0;
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    const decoded = Buffer.from(rawBase64, 'base64');
    const out = await sharp(decoded)
      .rotate()
      .resize(640, 640, { fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 75 })
      .toBuffer();
    compressedBytes = out.length;
    imgSamples.push(performance.now() - t0);
    trackPeak();
  }

  const rssEnd = trackPeak();
  const memGrowthMb = Number((mb(rssAfterSeq) - mb(rssAfterWarmup)).toFixed(2));

  const report = {
    mode: modeLabel,
    timestamp: new Date().toISOString(),
    node_version: process.version,
    platform: process.platform,
    arch: process.arch,
    constrained_flags: CONSTRAINED ? {
      uv_threadpool_size: process.env.UV_THREADPOOL_SIZE || 'default',
      omp_num_threads: process.env.OMP_NUM_THREADS || 'default',
      execArgv: process.execArgv,
    } : null,
    express_app: {
      init_ms: Number(appInitMs.toFixed(2)),
      rss_after_init_mb: mb(rssAfterApp),
      health_endpoint_ms: stats(httpSamples),
    },
    minilm_node: {
      model: 'Xenova/all-MiniLM-L6-v2',
      artifact_size_mb: mb(modelSizeBytes),
      model_init_ms: Number(modelInitMs.toFixed(2)),
      rss_before_mb: mb(rssStart),
      heap_before_mb: mb(heapStart),
      rss_after_load_mb: mb(rssAfterModelLoad),
      rss_after_warmup_mb: mb(rssAfterWarmup),
      rss_after_seq_mb: mb(rssAfterSeq),
      peak_rss_mb: mb(peakRss),
      memory_growth_over_iters_mb: memGrowthMb,
      cpu_utilization_pct: cpuUtilPct,
      latency: stats(embLatencies),
      concurrency: concurrencyResults,
    },
    calibration_node: {
      latency: stats(calSamples),
    },
    image_preprocessing_sharp: {
      input_resolution: '1280x960 JPEG (q90)',
      input_raw_bytes: rawImgBuf.length,
      input_base64_bytes: Buffer.byteLength(rawBase64, 'utf8'),
      output_format: 'WebP max 640px (q75)',
      output_bytes: compressedBytes,
      compression_ratio: Number((rawImgBuf.length / compressedBytes).toFixed(2)),
      latency: stats(imgSamples),
      rss_end_mb: mb(rssEnd),
      peak_rss_mb: mb(peakRss),
    },
  };

  if (typeof extractor.dispose === 'function') {
    await extractor.dispose().catch(() => {});
  }

  const outPath = path.join(RESULTS_DIR, `baseline_node_${modeLabel}.json`);
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
