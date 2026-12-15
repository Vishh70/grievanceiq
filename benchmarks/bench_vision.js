// benchmarks/bench_vision.js
// Phase 2 Task 4: Evaluate lightweight vision models & perceptual hashing (pHash, dHash)
// Candidates:
//   1. Perceptual Hashing: pHash (64-bit 32x32 DCT) & dHash (64-bit 9x8 gradient) via sharp
//   2. MobileNetV3-Small (onnx-community/mobilenetv3_small_100.lamb_in1k, quantized ONNX)
//   3. EfficientNet-Lite0 (onnxmodelzoo/efficientnet_lite0_Opset16, ONNX)
//   4. Quantized CLIP ViT-B/32 (Xenova/clip-vit-base-patch32, vision + text quantized ONNX)

const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { execFileSync } = require('child_process');

const ROOT_DIR = path.resolve(__dirname, '..');
const BACKEND_DIR = path.join(ROOT_DIR, 'backend');
const RESULTS_DIR = path.join(__dirname, 'results');
const CACHE_DIR = path.join(__dirname, '.cache');
fs.mkdirSync(RESULTS_DIR, { recursive: true });
fs.mkdirSync(CACHE_DIR, { recursive: true });

module.paths.push(path.join(BACKEND_DIR, 'node_modules'));
const sharp = require('sharp');
const ort = require('onnxruntime-node');
const { AutoProcessor, AutoTokenizer, CLIPVisionModelWithProjection, CLIPTextModelWithProjection, RawImage, env } = require('@xenova/transformers');
const { generateFixtures } = require('./fixtures/generate_civic_images');

function mb(bytes) {
  return Number((bytes / (1024 * 1024)).toFixed(2));
}

function stats(samples) {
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

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
}

function l2norm(arr) {
  let norm = 0;
  for (let i = 0; i < arr.length; i++) norm += arr[i] * arr[i];
  norm = Math.sqrt(norm) || 1;
  return Array.from(arr, (v) => v / norm);
}

function hamming64(bitsA, bitsB) {
  let d = 0;
  for (let i = 0; i < 64; i++) {
    if (bitsA[i] !== bitsB[i]) d++;
  }
  return d;
}

// ── Perceptual Hashing (dHash & pHash) ───────────────────────────────────────
async function computeDHash(imgPath) {
  const { data } = await sharp(imgPath).greyscale().resize(9, 8, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const bits = new Uint8Array(64);
  let k = 0;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits[k++] = data[y * 9 + x] > data[y * 9 + x + 1] ? 1 : 0;
    }
  }
  return bits;
}

// Precompute 32x32 1D DCT basis
const COS_32 = Array.from({ length: 32 }, (_, u) =>
  Array.from({ length: 32 }, (_, x) => Math.cos(((2 * x + 1) * u * Math.PI) / 64))
);

async function computePHash(imgPath) {
  const { data } = await sharp(imgPath).greyscale().resize(32, 32, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  // 2D DCT restricted to top-left 8x8 low-frequency block
  const tmp = new Float64Array(32 * 8);
  for (let y = 0; y < 32; y++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let x = 0; x < 32; x++) sum += data[y * 32 + x] * COS_32[u][x];
      tmp[y * 8 + u] = sum;
    }
  }
  const lowFreq = [];
  for (let v = 0; v < 8; v++) {
    for (let u = 0; u < 8; u++) {
      let sum = 0;
      for (let y = 0; y < 32; y++) sum += tmp[y * 8 + u] * COS_32[v][y];
      lowFreq.push(sum);
    }
  }
  // Median excluding DC component [0]
  const ac = lowFreq.slice(1).sort((a, b) => a - b);
  const median = ac[Math.floor(ac.length / 2)];
  const bits = new Uint8Array(64);
  for (let i = 0; i < 64; i++) bits[i] = lowFreq[i] > median ? 1 : 0;
  return bits;
}

async function benchHashes(manifest) {
  const rssBefore = process.memoryUsage().rss;
  const dLat = [];
  const pLat = [];
  const hashes = {};

  for (const rec of manifest.records) {
    hashes[rec.category] = {};
    for (const variant of ['orig', 'resized', 'compressed', 'cropped', 'distinct_same_cat']) {
      const t0 = performance.now();
      const dh = await computeDHash(rec[variant]);
      dLat.push(performance.now() - t0);

      const t1 = performance.now();
      const ph = await computePHash(rec[variant]);
      pLat.push(performance.now() - t1);

      hashes[rec.category][variant] = { dh, ph };
    }
  }

  const evalPairs = (kind) => {
    const nearDist = { resized: [], compressed: [], cropped: [] };
    const distinctSameCat = [];
    const diffCat = [];
    for (let i = 0; i < manifest.records.length; i++) {
      const ci = manifest.records[i].category;
      const base = hashes[ci].orig[kind];
      nearDist.resized.push(hamming64(base, hashes[ci].resized[kind]));
      nearDist.compressed.push(hamming64(base, hashes[ci].compressed[kind]));
      nearDist.cropped.push(hamming64(base, hashes[ci].cropped[kind]));
      distinctSameCat.push(hamming64(base, hashes[ci].distinct_same_cat[kind]));
      for (let j = i + 1; j < manifest.records.length; j++) {
        const cj = manifest.records[j].category;
        diffCat.push(hamming64(base, hashes[cj].orig[kind]));
      }
    }
    const avg = (a) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(2));
    return {
      mean_hamming_resized: avg(nearDist.resized),
      mean_hamming_compressed: avg(nearDist.compressed),
      mean_hamming_cropped: avg(nearDist.cropped),
      mean_hamming_distinct_same_cat: avg(distinctSameCat),
      mean_hamming_diff_cat: avg(diffCat),
    };
  };

  return {
    rss_delta_mb: Number((mb(process.memoryUsage().rss) - mb(rssBefore)).toFixed(2)),
    dhash: { latency: stats(dLat), distance_summary_bits_of_64: evalPairs('dh') },
    phash: { latency: stats(pLat), distance_summary_bits_of_64: evalPairs('ph') },
  };
}

async function ensureDownloaded(url, destPath) {
  if (fs.existsSync(destPath) && fs.statSync(destPath).size > 1000) return destPath;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  fs.writeFileSync(destPath, buf);
  return destPath;
}

async function preprocessImageTensor(imgPath, layout = 'NCHW', normMode = 'imagenet') {
  const { data } = await sharp(imgPath).removeAlpha().resize(224, 224, { fit: 'fill' }).raw().toBuffer({ resolveWithObject: true });
  const floatData = new Float32Array(1 * 3 * 224 * 224);
  const mean = normMode === 'imagenet' ? [0.485, 0.456, 0.406] : [0.5, 0.5, 0.5];
  const std = normMode === 'imagenet' ? [0.229, 0.224, 0.225] : [0.5, 0.5, 0.5];

  if (layout === 'NCHW') {
    const hw = 224 * 224;
    for (let i = 0; i < hw; i++) {
      floatData[i] = (data[i * 3] / 255.0 - mean[0]) / std[0];
      floatData[hw + i] = (data[i * 3 + 1] / 255.0 - mean[1]) / std[1];
      floatData[2 * hw + i] = (data[i * 3 + 2] / 255.0 - mean[2]) / std[2];
    }
    return new ort.Tensor('float32', floatData, [1, 3, 224, 224]);
  } else {
    // NHWC
    for (let i = 0; i < 224 * 224 * 3; i += 3) {
      floatData[i] = (data[i] / 255.0 - mean[0]) / std[0];
      floatData[i + 1] = (data[i + 1] / 255.0 - mean[1]) / std[1];
      floatData[i + 2] = (data[i + 2] / 255.0 - mean[2]) / std[2];
    }
    return new ort.Tensor('float32', floatData, [1, 224, 224, 3]);
  }
}

async function benchOnnxClassifierAsEmbedder(spec, manifest) {
  const modelPath = path.join(CACHE_DIR, 'onnx_vision', spec.filename);
  await ensureDownloaded(spec.url, modelPath);

  const rssBefore = process.memoryUsage().rss;
  let peakRss = rssBefore;
  const track = () => { const r = process.memoryUsage().rss; if (r > peakRss) peakRss = r; };

  const tLoad0 = performance.now();
  const session = await ort.InferenceSession.create(modelPath, { executionProviders: ['cpu'] });
  const loadMs = performance.now() - tLoad0;
  track();

  const inputName = session.inputNames[0];
  const inputMeta = session.inputMetadata?.[inputName];
  const outputName = session.outputNames[0];

  // Warmup
  const warmTensor = await preprocessImageTensor(manifest.records[0].orig, spec.layout, spec.normMode);
  await session.run({ [inputName]: warmTensor });
  track();

  const preprocLat = [];
  const inferLat = [];
  const embs = {};

  for (const rec of manifest.records) {
    embs[rec.category] = {};
    for (const variant of ['orig', 'resized', 'compressed', 'cropped', 'distinct_same_cat']) {
      const t0 = performance.now();
      const tensor = await preprocessImageTensor(rec[variant], spec.layout, spec.normMode);
      const t1 = performance.now();
      const out = await session.run({ [inputName]: tensor });
      const t2 = performance.now();
      preprocLat.push(t1 - t0);
      inferLat.push(t2 - t1);
      track();
      embs[rec.category][variant] = l2norm(out[outputName].data);
    }
  }

  const simNear = { resized: [], compressed: [], cropped: [] };
  const simDistinctSameCat = [];
  const simDiffCat = [];

  for (let i = 0; i < manifest.records.length; i++) {
    const ci = manifest.records[i].category;
    const base = embs[ci].orig;
    simNear.resized.push(cosine(base, embs[ci].resized));
    simNear.compressed.push(cosine(base, embs[ci].compressed));
    simNear.cropped.push(cosine(base, embs[ci].cropped));
    simDistinctSameCat.push(cosine(base, embs[ci].distinct_same_cat));
    for (let j = i + 1; j < manifest.records.length; j++) {
      const cj = manifest.records[j].category;
      simDiffCat.push(cosine(base, embs[cj].orig));
    }
  }

  const avg = (a) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(4));
  const rssEnd = process.memoryUsage().rss;
  const dim = embs[manifest.records[0].category].orig.length;

  return {
    model_id: spec.id,
    license: spec.license,
    model_size_mb: mb(fs.statSync(modelPath).size),
    input_name: inputName,
    output_name: outputName,
    output_dim: dim,
    load_time_ms: Number(loadMs.toFixed(2)),
    rss_before_mb: mb(rssBefore),
    rss_end_mb: mb(rssEnd),
    peak_rss_mb: mb(peakRss),
    ram_delta_mb: Number((mb(peakRss) - mb(rssBefore)).toFixed(2)),
    preprocessing_latency: stats(preprocLat),
    inference_latency: stats(inferLat),
    similarity_evaluation: {
      mean_sim_resized: avg(simNear.resized),
      mean_sim_compressed: avg(simNear.compressed),
      mean_sim_cropped: avg(simNear.cropped),
      mean_sim_distinct_same_cat: avg(simDistinctSameCat),
      mean_sim_diff_cat: avg(simDiffCat),
      same_cat_vs_diff_cat_margin: Number((avg(simDistinctSameCat) - avg(simDiffCat)).toFixed(4)),
    },
    text_image_alignment: 'NOT_SUPPORTED (image-only space; cannot compare directly to MiniLM text embeddings)',
  };
}

async function benchClip(manifest, includeText = true) {
  env.cacheDir = CACHE_DIR;
  env.allowRemoteModels = true;

  const rssBefore = process.memoryUsage().rss;
  let peakRss = rssBefore;
  const track = () => { const r = process.memoryUsage().rss; if (r > peakRss) peakRss = r; };

  const modelId = 'Xenova/clip-vit-base-patch32';
  const tLoad0 = performance.now();
  const processor = await AutoProcessor.from_pretrained(modelId);
  const visionModel = await CLIPVisionModelWithProjection.from_pretrained(modelId, { quantized: true });
  let tokenizer = null;
  let textModel = null;
  if (includeText) {
    tokenizer = await AutoTokenizer.from_pretrained(modelId);
    textModel = await CLIPTextModelWithProjection.from_pretrained(modelId, { quantized: true });
  }
  const loadMs = performance.now() - tLoad0;
  track();
  const rssAfterLoad = process.memoryUsage().rss;

  const preprocLat = [];
  const inferLat = [];
  const embs = {};

  for (const rec of manifest.records) {
    embs[rec.category] = {};
    for (const variant of ['orig', 'resized', 'compressed', 'cropped', 'distinct_same_cat']) {
      const t0 = performance.now();
      const image = await RawImage.read(rec[variant]);
      const inputs = await processor(image);
      const t1 = performance.now();
      const { image_embeds } = await visionModel(inputs);
      const t2 = performance.now();
      preprocLat.push(t1 - t0);
      inferLat.push(t2 - t1);
      track();
      embs[rec.category][variant] = l2norm(image_embeds.data);
    }
  }

  const simNear = { resized: [], compressed: [], cropped: [] };
  const simDistinctSameCat = [];
  const simDiffCat = [];

  for (let i = 0; i < manifest.records.length; i++) {
    const ci = manifest.records[i].category;
    const base = embs[ci].orig;
    simNear.resized.push(cosine(base, embs[ci].resized));
    simNear.compressed.push(cosine(base, embs[ci].compressed));
    simNear.cropped.push(cosine(base, embs[ci].cropped));
    simDistinctSameCat.push(cosine(base, embs[ci].distinct_same_cat));
    for (let j = i + 1; j < manifest.records.length; j++) {
      const cj = manifest.records[j].category;
      simDiffCat.push(cosine(base, embs[cj].orig));
    }
  }

  let textImageEval = null;
  if (includeText && textModel && tokenizer) {
    const prompts = {
      pothole: 'a photo of a deep road pothole on asphalt street',
      water_leakage: 'a photo of a leaking broken water pipe flooding the street',
      flooding: 'a photo of a flooded urban road with submerged vehicle',
      garbage: 'a photo of a pile of uncollected garbage waste on street',
      electric_pole: 'a photo of a tilted electric pole with hanging live wire',
      streetlight: 'a photo of a broken dark streetlight pole at night',
      drainage: 'a photo of a blocked street drainage grate overflowing',
      tree_hazard: 'a photo of a fallen tree blocking the road',
    };
    const cats = Object.keys(prompts);
    const textInputs = tokenizer(cats.map((c) => prompts[c]), { padding: true, truncation: true });
    const { text_embeds } = await textModel(textInputs);
    const tDim = 512;
    const textVecs = {};
    cats.forEach((c, idx) => {
      textVecs[c] = l2norm(text_embeds.data.slice(idx * tDim, (idx + 1) * tDim));
    });

    let top1 = 0;
    const matchedSims = [];
    const mismatchedSims = [];
    for (const c of cats) {
      const imgVec = embs[c].orig;
      const scored = cats.map((tc) => ({ cat: tc, sim: cosine(imgVec, textVecs[tc]) })).sort((a, b) => b.sim - a.sim);
      if (scored[0].cat === c) top1++;
      matchedSims.push(cosine(imgVec, textVecs[c]));
      cats.filter((tc) => tc !== c).forEach((tc) => mismatchedSims.push(cosine(imgVec, textVecs[tc])));
    }
    const avg = (a) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(4));
    textImageEval = {
      zero_shot_top1_acc: Number((top1 / cats.length).toFixed(4)),
      mean_matched_text_image_sim: avg(matchedSims),
      mean_mismatched_text_image_sim: avg(mismatchedSims),
      alignment_margin: Number((avg(matchedSims) - avg(mismatchedSims)).toFixed(4)),
    };
  }

  const avg = (a) => Number((a.reduce((x, y) => x + y, 0) / a.length).toFixed(4));
  const rssEnd = process.memoryUsage().rss;

  return {
    model_id: includeText ? 'Xenova/clip-vit-base-patch32 (vision+text)' : 'Xenova/clip-vit-base-patch32 (vision-only)',
    license: 'MIT',
    output_dim: 512,
    load_time_ms: Number(loadMs.toFixed(2)),
    rss_before_mb: mb(rssBefore),
    rss_after_load_mb: mb(rssAfterLoad),
    rss_end_mb: mb(rssEnd),
    peak_rss_mb: mb(peakRss),
    ram_delta_mb: Number((mb(peakRss) - mb(rssBefore)).toFixed(2)),
    preprocessing_latency: stats(preprocLat),
    inference_latency: stats(inferLat),
    similarity_evaluation: {
      mean_sim_resized: avg(simNear.resized),
      mean_sim_compressed: avg(simNear.compressed),
      mean_sim_cropped: avg(simNear.cropped),
      mean_sim_distinct_same_cat: avg(simDistinctSameCat),
      mean_sim_diff_cat: avg(simDiffCat),
      same_cat_vs_diff_cat_margin: Number((avg(simDistinctSameCat) - avg(simDiffCat)).toFixed(4)),
    },
    text_image_alignment: textImageEval || 'vision-only run',
  };
}

async function main() {
  const manifest = await generateFixtures();
  const singleIdx = process.argv.indexOf('--single');

  if (singleIdx !== -1) {
    const mode = process.argv[singleIdx + 1];
    let out;
    if (mode === 'hashes') out = await benchHashes(manifest);
    else if (mode === 'mobilenetv3') {
      out = await benchOnnxClassifierAsEmbedder({
        id: 'onnx-community/mobilenetv3_small_100.lamb_in1k (quantized int8)',
        license: 'Apache-2.0 (timm/PyTorch weights)',
        filename: 'mobilenetv3_small_quantized.onnx',
        url: 'https://huggingface.co/onnx-community/mobilenetv3_small_100.lamb_in1k/resolve/main/onnx/model_quantized.onnx',
        layout: 'NCHW',
        normMode: 'imagenet',
      }, manifest);
    } else if (mode === 'efficientnet_lite0') {
      out = await benchOnnxClassifierAsEmbedder({
        id: 'onnxmodelzoo/efficientnet_lite0_Opset16',
        license: 'Apache-2.0',
        filename: 'efficientnet_lite0_Opset16.onnx',
        url: 'https://huggingface.co/onnxmodelzoo/efficientnet_lite0_Opset16/resolve/main/efficientnet_lite0_Opset16.onnx',
        layout: 'NHWC',
        normMode: 'imagenet',
      }, manifest);
    } else if (mode === 'clip_vision') {
      out = await benchClip(manifest, false);
    } else if (mode === 'clip_both') {
      out = await benchClip(manifest, true);
    } else {
      throw new Error(`Unknown mode: ${mode}`);
    }
    console.log(JSON.stringify(out));
    return;
  }

  const results = {};
  for (const mode of ['hashes', 'mobilenetv3', 'efficientnet_lite0', 'clip_vision', 'clip_both']) {
    console.error(`[Vision Bench] Running ${mode} in isolated Node process...`);
    try {
      const stdout = execFileSync(process.execPath, [__filename, '--single', mode], {
        maxBuffer: 10 * 1024 * 1024,
        encoding: 'utf8',
      });
      const parsed = JSON.parse(stdout.trim().split(/\r?\n/).pop());
      results[mode] = parsed;
      console.error(`  -> Done ${mode}: PeakRSS=${parsed.peak_rss_mb ?? parsed.rss_delta_mb}MB`);
    } catch (err) {
      console.error(`  -> Failed ${mode}: ${err.message}`);
      results[mode] = { status: 'failed', error: err.message };
    }
  }

  const outPath = path.join(RESULTS_DIR, 'vision_benchmark.json');
  fs.writeFileSync(outPath, JSON.stringify({ timestamp: new Date().toISOString(), results }, null, 2));
  console.log(JSON.stringify(results, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
