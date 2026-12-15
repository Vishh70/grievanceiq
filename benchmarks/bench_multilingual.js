// benchmarks/bench_multilingual.js
// Phase 2 Task 3: Evaluate multilingual embedding candidates locally
// Candidates:
//   1. Xenova/all-MiniLM-L6-v2 (current baseline)
//   2. Xenova/paraphrase-multilingual-MiniLM-L12-v2 (quantized ONNX)
//   3. Xenova/multilingual-e5-small (quantized ONNX, requires "query: " / "passage: " prefix)

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');

const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const RESULTS_DIR = path.join(__dirname, 'results');
const CACHE_DIR = path.join(__dirname, '.cache');
fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

module.paths.push(path.join(BACKEND_DIR, 'node_modules'));
const { pipeline, env } = require('@xenova/transformers');

const FIXTURE_PATH = path.join(__dirname, 'fixtures', 'multilingual_civic_benchmark.json');

const CANDIDATES = [
  {
    id: 'Xenova/all-MiniLM-L6-v2',
    shortName: 'all-MiniLM-L6-v2',
    license: 'Apache-2.0',
    dim: 384,
    quantization: 'ONNX int8/quantized (model_quantized.onnx)',
    queryPrefix: '',
    passagePrefix: '',
    // If already cached in backend node_modules, copy/use from there or download to benchmarks/.cache
  },
  {
    id: 'Xenova/paraphrase-multilingual-MiniLM-L12-v2',
    shortName: 'paraphrase-multilingual-MiniLM-L12-v2',
    license: 'Apache-2.0',
    dim: 384,
    quantization: 'ONNX quantized (Xenova default quantized=true)',
    queryPrefix: '',
    passagePrefix: '',
  },
  {
    id: 'Xenova/multilingual-e5-small',
    shortName: 'multilingual-e5-small',
    license: 'MIT',
    dim: 384,
    quantization: 'ONNX quantized (Xenova default quantized=true)',
    queryPrefix: 'query: ',
    passagePrefix: 'passage: ',
  },
];

function mb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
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

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

function computeStats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  const n = s.length;
  const avg = s.reduce((a, b) => a + b, 0) / n;
  const p = (q) => s[Math.min(n - 1, Math.max(0, Math.ceil(q * n) - 1))];
  return {
    count: n,
    avg_ms: Number(avg.toFixed(2)),
    p50_ms: Number(p(0.50).toFixed(2)),
    p95_ms: Number(p(0.95).toFixed(2)),
    p99_ms: Number(p(0.99).toFixed(2)),
    throughput_rps: Number((1000 / avg).toFixed(2)),
  };
}

function computeAuc(posScores, negScores) {
  let wins = 0;
  let total = 0;
  for (const p of posScores) {
    for (const n of negScores) {
      total++;
      if (p > n) wins += 1;
      else if (p === n) wins += 0.5;
    }
  }
  return total > 0 ? Number((wins / total).toFixed(4)) : 0;
}

async function evalOne(candidate) {
  // Run in isolated child process if invoked with --single <id> for clean RSS measurement
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_PATH, 'utf8'));

  env.cacheDir = CACHE_DIR;
  env.allowRemoteModels = true;

  const rssBefore = process.memoryUsage().rss;
  let peakRss = rssBefore;
  const trackPeak = () => {
    const r = process.memoryUsage().rss;
    if (r > peakRss) peakRss = r;
  };

  const tLoad0 = performance.now();
  const extractor = await pipeline('feature-extraction', candidate.id, { quantized: true });
  const loadMs = performance.now() - tLoad0;
  trackPeak();
  const rssAfterLoad = process.memoryUsage().rss;

  const modelCachePath = path.join(CACHE_DIR, ...candidate.id.split('/'));
  const artifactSizeMb = mb(dirSizeBytes(modelCachePath));

  // Warmup
  for (let i = 0; i < 3; i++) {
    await extractor(`${candidate.queryPrefix}Pothole on main street near bus stand`, { pooling: 'mean', normalize: true });
    trackPeak();
  }

  // Embed all cluster items (both as passage and query when prefix differs)
  const items = [];
  const latencies = [];

  for (const cluster of fixture.clusters) {
    for (const item of cluster.items) {
      const textIn = `${candidate.passagePrefix}${item.text}`;
      const t0 = performance.now();
      const out = await extractor(textIn, { pooling: 'mean', normalize: true });
      latencies.push(performance.now() - t0);
      trackPeak();
      const passageVec = Array.from(out.data);

      let queryVec = passageVec;
      if (candidate.queryPrefix !== candidate.passagePrefix) {
        const outQ = await extractor(`${candidate.queryPrefix}${item.text}`, { pooling: 'mean', normalize: true });
        queryVec = Array.from(outQ.data);
        trackPeak();
      }

      items.push({
        id: item.id,
        cluster_id: cluster.cluster_id,
        lang: item.lang,
        text: item.text,
        passageVec,
        queryVec,
      });
    }
  }

  // 1. Cross-lingual retrieval: non-English query -> English corpus (8 English docs)
  const englishDocs = items.filter((it) => it.lang === 'en');
  const nonEnglishQueries = items.filter((it) => it.lang !== 'en');

  const perLang = {};
  let r1 = 0, r3 = 0, r5 = 0, mrrSum = 0;

  for (const q of nonEnglishQueries) {
    const ranked = englishDocs
      .map((doc) => ({ cluster_id: doc.cluster_id, sim: cosine(q.queryVec, doc.passageVec) }))
      .sort((a, b) => b.sim - a.sim);

    const rankIdx = ranked.findIndex((r) => r.cluster_id === q.cluster_id);
    const rank = rankIdx + 1;
    if (!perLang[q.lang]) perLang[q.lang] = { count: 0, r1: 0, r3: 0, mrr: 0, sims_pos: [] };
    perLang[q.lang].count++;
    perLang[q.lang].sims_pos.push(ranked[rankIdx].sim);

    if (rank === 1) { r1++; perLang[q.lang].r1++; }
    if (rank <= 3) { r3++; perLang[q.lang].r3++; }
    if (rank <= 5) { r5++; }
    mrrSum += 1 / rank;
    perLang[q.lang].mrr += 1 / rank;
  }

  const perLangSummary = {};
  for (const [lang, d] of Object.entries(perLang)) {
    perLangSummary[lang] = {
      queries: d.count,
      recall_at_1: Number((d.r1 / d.count).toFixed(4)),
      recall_at_3: Number((d.r3 / d.count).toFixed(4)),
      mrr: Number((d.mrr / d.count).toFixed(4)),
      mean_pos_sim: Number((d.sims_pos.reduce((a, b) => a + b, 0) / d.count).toFixed(4)),
    };
  }

  // 2. All-to-all cluster semantic separation & hard negatives
  const posSims = [];
  const crossClusterNegSims = [];
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const sim = cosine(items[i].passageVec, items[j].passageVec);
      if (items[i].cluster_id === items[j].cluster_id) posSims.push(sim);
      else crossClusterNegSims.push(sim);
    }
  }

  const hardNegSims = [];
  for (const hn of fixture.hard_negatives) {
    const outA = await extractor(`${candidate.queryPrefix}${hn.text_a}`, { pooling: 'mean', normalize: true });
    const outB = await extractor(`${candidate.passagePrefix}${hn.text_b}`, { pooling: 'mean', normalize: true });
    hardNegSims.push(cosine(Array.from(outA.data), Array.from(outB.data)));
    trackPeak();
  }

  const meanPos = posSims.reduce((a, b) => a + b, 0) / posSims.length;
  const meanNeg = crossClusterNegSims.reduce((a, b) => a + b, 0) / crossClusterNegSims.length;
  const meanHardNeg = hardNegSims.reduce((a, b) => a + b, 0) / hardNegSims.length;

  const rssEnd = process.memoryUsage().rss;
  if (typeof extractor.dispose === 'function') {
    await extractor.dispose().catch(() => {});
  }

  return {
    model_id: candidate.id,
    short_name: candidate.shortName,
    license: candidate.license,
    embedding_dim: items[0].passageVec.length,
    quantization: candidate.quantization,
    preprocessing: candidate.queryPrefix ? `query_prefix="${candidate.queryPrefix}", passage_prefix="${candidate.passagePrefix}"` : 'none (mean pooling, L2 normalize)',
    artifact_size_mb: artifactSizeMb,
    load_time_ms: Number(loadMs.toFixed(2)),
    rss_before_mb: mb(rssBefore),
    rss_after_load_mb: mb(rssAfterLoad),
    rss_end_mb: mb(rssEnd),
    peak_rss_mb: mb(peakRss),
    ram_delta_mb: Number((mb(peakRss) - mb(rssBefore)).toFixed(2)),
    latency: computeStats(latencies),
    cross_lingual_en_retrieval: {
      total_queries: nonEnglishQueries.length,
      recall_at_1: Number((r1 / nonEnglishQueries.length).toFixed(4)),
      recall_at_3: Number((r3 / nonEnglishQueries.length).toFixed(4)),
      recall_at_5: Number((r5 / nonEnglishQueries.length).toFixed(4)),
      mrr: Number((mrrSum / nonEnglishQueries.length).toFixed(4)),
      per_language: perLangSummary,
    },
    pair_discrimination: {
      mean_positive_sim: Number(meanPos.toFixed(4)),
      mean_cross_cluster_neg_sim: Number(meanNeg.toFixed(4)),
      mean_hard_neg_sim: Number(meanHardNeg.toFixed(4)),
      pos_minus_hard_neg_margin: Number((meanPos - meanHardNeg).toFixed(4)),
      auc_pos_vs_all_neg: computeAuc(posSims, crossClusterNegSims),
      auc_pos_vs_hard_neg: computeAuc(posSims, hardNegSims),
      hard_negative_scores: fixture.hard_negatives.map((hn, idx) => ({
        id: hn.id,
        sim: Number(hardNegSims[idx].toFixed(4)),
      })),
    },
  };
}

async function main() {
  const singleArgIdx = process.argv.indexOf('--single');
  if (singleArgIdx !== -1) {
    const targetId = process.argv[singleArgIdx + 1];
    const cand = CANDIDATES.find((c) => c.id === targetId || c.shortName === targetId);
    if (!cand) throw new Error(`Unknown candidate: ${targetId}`);
    const res = await evalOne(cand);
    console.log(JSON.stringify(res));
    return;
  }

  // Spawn each candidate in a fresh Node process so RAM measurements are completely uncontaminated
  const { execFileSync } = require('child_process');
  const results = [];
  for (const cand of CANDIDATES) {
    console.error(`[Multilingual Bench] Evaluating ${cand.id} in isolated process...`);
    const stdout = execFileSync(process.execPath, [__filename, '--single', cand.id], {
      maxBuffer: 10 * 1024 * 1024,
      encoding: 'utf8',
    });
    const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop());
    results.push(parsed);
    console.error(`  -> Recall@1=${parsed.cross_lingual_en_retrieval.recall_at_1}, MRR=${parsed.cross_lingual_en_retrieval.mrr}, PeakRSS=${parsed.peak_rss_mb}MB, AvgLatency=${parsed.latency.avg_ms}ms`);
  }

  const outPath = path.join(RESULTS_DIR, 'multilingual_neural_benchmark.json');
  fs.writeFileSync(outPath, JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
