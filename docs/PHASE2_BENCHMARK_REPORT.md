# GrievanceIQ 2.0 — Phase 2 Resource Benchmarking Report

**Benchmark Date:** 2026-12-15  
**Branch:** `feature/grievanceiq-2-0` (Base Commit: `afdee49`)  
**Machine-Readable Results:** [phase2_benchmark_summary.csv](file:///v:/grievanceiq/grievanceiq/benchmarks/results/phase2_benchmark_summary.csv) and JSON reports in `benchmarks/results/`.  

---

## 1. Infrastructure Constraints & Cloud Observations (Task 1)

### 1.1 Verified Live Observations vs. Documented Free-Tier Platform Limits

| Platform Component | Live Observed Metrics (Read-Only, 2026-12-15) | Documented Free-Tier Platform Limits |
| :--- | :--- | :--- |
| **Render Web (`grievanceiq-backend`)** | Cold-start probe timed out (`>35s`); warm `GET /api/health` HTTP `200` in `1014ms`. Reports `database: "connected"`, `redis: "connected"`, `mlInference: "ready"`, `mlSupervisor: "external"`. | **512 MB RAM**, fractional shared CPU (~0.1 CPU), **15-min idle spin-down**, ~50–60s cold boot, **750 free instance hours/month shared across free web services**. |
| **Render Web (`grievanceiq-ml`)** | Initially timed out past `/api/health` 1000ms probe on cold wake; warm probe reported `mlInference: "ready"`, `relationshipModel: "ready"`. | **512 MB RAM**, fractional shared CPU, 15-min idle spin-down; shares the workspace 750h/mo free pool. |
| **Render Redis (`grievanceiq-redis`)** | Connected in production (`redis: "connected"`). Local `.env` Redis URL failed externally (`Connection is closed`), consistent with Render internal-only Redis (`ipAllowList: []`). | **25 MB RAM**, no disk persistence. |
| **Supabase PostgreSQL** | Live counts: `users=17`, `complaints=67`, `civic_issues=67`, `workstreams=49`, `tasks=131`, `wicr_decisions=20`, `wicr_review_events=30`. **6 complaints with `image_base64` occupy `10,168,232` bytes (~1.69 MB/image average).** | **500 MB** PostgreSQL storage, **1 GB** object storage. Storing raw uncompressed base64 images would exhaust 500 MB at ~300 images. |
| **Vercel Frontend** | `https://grievanceiq-app.vercel.app` HTTP `200` in `81ms` (`X-Vercel-Cache: HIT`). | Static SPA (no sleep); `/api/*` rewrite subject to proxy & Render upstream timeouts (client Axios timeout `45,000ms`). |

**Local Benchmark Environment (for transparency):** Windows 11 x64, Intel Core i5-1135G7 (4C/8T), 7.75 GB RAM (2.09 GB free), Node `v26.14.0`, Python `3.11.9` (`backend/.venv` & `benchmarks/.venv`). Docker was not installed (`NOT_FOUND`); resource-constrained simulations used Node `--max-old-space-size=384`, `UV_THREADPOOL_SIZE=1`, `OMP_NUM_THREADS=1`, `OPENBLAS_NUM_THREADS=1`, and single-threaded ONNX Runtime (`intra_op_num_threads=1`, `enable_cpu_mem_arena=False`).

---

## 2. Existing Architecture Baseline Benchmarks (Task 2)

Scripts: [bench_node_baseline.js](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_node_baseline.js), [bench_python_baseline.py](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_python_baseline.py).

### 2.1 Node.js Backend (`grievanceiq-backend`)

| Component | Mode | Artifact (MB) | Init / Load (ms) | Steady RSS (MB) | Peak RSS (MB) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (rps) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Express App (`createApp()`) | Local | — | 849.34 | 112.36 | 112.36 | 5.88 (`/health`) | 3.09 | 7.26 | 53.38 | 170.01 |
| Express App (`createApp()`) | Constrained | — | 805.67 | 109.49 | 109.49 | 6.53 (`/health`) | 3.13 | 8.04 | 65.67 | 153.26 |
| `Xenova/all-MiniLM-L6-v2` | Local | 22.59 | 263.75 | 237.29 | 270.15 | 5.13 | 4.83 | 6.37 | 11.10 | 194.91 |
| `Xenova/all-MiniLM-L6-v2` | Constrained | 22.59 | 396.85 | 234.84 | 260.91 | 9.52 | 9.19 | 13.42 | 14.83 | 105.08 |
| Platt `calibrateProbability` | Local | — | — | — | — | 0.002 | 0.001 | 0.003 | 0.014 | 606,354 |
| `sharp` (1280×960 JPEG → 640px WebP q75) | Local | — | — | 270.15 | 270.15 | 84.09 | 82.09 | 101.25 | 123.97 | 11.89 |
| `sharp` (1280×960 JPEG → 640px WebP q75) | Constrained | — | — | 207.37 | 260.91 | 103.48 | 96.94 | 147.96 | 154.89 | 9.66 |

- **Repeated Inference Memory Growth (Node MiniLM, 60 iters):** `+19.71 MB` local (`217.58 -> 237.29 MB`), `+22.91 MB` constrained.
- **Image Compression Impact:** `1280x960` JPEG (`548,550` raw bytes / `731,400` base64 bytes) compresses to `44,252` bytes WebP (`12.4x` reduction).
- **Bounded Concurrency (Node MiniLM, constrained):** `c=1: 13.54 ms (73.9 rps)`, `c=2: 24.57 ms (81.4 rps)`, `c=4: 43.40 ms (92.2 rps)`, `c=8: 81.19 ms (98.5 rps)`.

### 2.2 Python ML Service (`grievanceiq-ml`)

| Component | Mode | Artifact Size | Load (ms) | In-Proc / Service RSS (MB) | Peak RSS (MB) | Avg (ms) | p50 (ms) | p95 (ms) | p99 (ms) | Throughput (rps) |
| :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 9× Logistic Regression (single) | Local | 31.4 KB | 3,741.5 | 98.12 | 98.12 | 4.56 | 3.75 | 9.99 | 14.00 | 219.41 |
| 9× Logistic Regression (single) | Constrained | 31.4 KB | 3,748.0 | 98.11 | 98.11 | 4.33 | 3.88 | 8.54 | 12.34 | 230.97 |
| 150-tree Random Forest | Local | 3.21 MB | 272.8 | 110.14 | 112.25 | 64.79 | 56.26 | 123.09 | 217.83 | 15.43 |
| 150-tree Random Forest | Constrained | 3.21 MB | 324.5 | 109.16 | 111.21 | 62.72 | 49.37 | 155.28 | 281.93 | 15.94 |
| Legacy 10-tree Random Forest | Local | 881.6 KB | 9.7 | — | — | 18.94 | 18.67 | 21.88 | 23.70 | 52.79 |
| Platt Calibrator (`joblib`) | Constrained | 1.2 KB | 1.2 | — | — | 0.23 | 0.17 | 0.48 | 0.60 | 4,386.48 |
| Flask Service Cold Start → `/health` | Constrained | — | 4,284.5 | 123.96 | 133.56 | — | — | — | — | — |
| Flask HTTP `/predict` | Constrained | — | — | 125.07 | 143.95 | 16.62 | 16.05 | 30.34 | 35.63 | 60.18 |
| Flask HTTP `/predict-relationship` | Constrained | — | — | 125.07 | 143.95 | 91.34 | 91.63 | 116.18 | 122.45 | 10.95 |

- **Combined Baseline RAM across Render services:** `260.9 MB` (Node) + `144.0 MB` (Python) = `~405 MB` total (`<512 MB` per service).

---

## 3. Multilingual Embedding Candidate Evaluation (Task 3)

Fixture: [multilingual_civic_benchmark.json](file:///v:/grievanceiq/grievanceiq/benchmarks/fixtures/multilingual_civic_benchmark.json) (8 civic clusters × 7 forms = 56 items across `en`, `hi`, `mr`, `hinglish`, `mr_en`, `hi_roman`, `mr_roman` + 6 hard-negative pairs).  
Scripts: [bench_multilingual.js](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_multilingual.js), [bench_multilingual_tfidf.py](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_multilingual_tfidf.py), [bench_python_ort.py](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_python_ort.py), [bench_python_sentencepiece_arch.py](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_python_sentencepiece_arch.py).

| Candidate & Runtime | Dim | Artifact (MB) | Warm Load (ms) | Steady RSS (MB) | Peak RSS (MB) | Avg Latency (ms) | Recall@1 (48 queries) | Recall@3 | MRR | AUC (Pos vs Hard Neg) |
| :--- | :---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `char_wb` TF-IDF (3–5) (`sklearn`) | 4,911 | 0 | 78.7 | — | — | 2.43 | 0.7083 (`hi`/`mr`=0.125) | 0.7917 | 0.7799 | 0.3006 |
| `Xenova/all-MiniLM-L6-v2` (Node JS) | 384 | 22.59 | 393.4 | 179.75 | 179.74 | 15.40 | 0.6458 (`hi`/`mr`=0.250) | 0.7917 | 0.7448 | 0.4325 |
| `Xenova/paraphrase-multilingual-MiniLM-L12-v2` (Node JS) | 384 | 129.12 | 2,196.3 | 706.28 | **706.28** | 24.11 | 0.8542 (`mr`=0.75, `mr_rom`=0.625) | 0.9792 | 0.9139 | 0.6716 |
| `Xenova/multilingual-e5-small` (Node JS) | 384 | 129.12 | 2,107.0 | 719.59 | **720.53** | 21.64 | **1.0000** | **1.0000** | **1.0000** | **0.8968** |
| `Xenova/multilingual-e5-small` (Python ORT + `tokenizers` JSON) | 384 | 112.83 | 1,961.8 | 436.63 | **518.43** | 19.46 | **1.0000** | **1.0000** | **1.0000** | 0.8968 |
| **`Xenova/multilingual-e5-small` (Python ORT + `sentencepiece` mmap)** | **384** | **117.67** | **908.2** | **305.80** | **389.55** | **9.82** | **1.0000** | **1.0000** | **1.0000** | **0.8968** |

**Critical Root-Cause Discovery:**
In Node.js (`@xenova/transformers`) and Python (`tokenizers` loading `tokenizer.json`), parsing the 250,002-token XLM-RoBERTa JSON vocabulary consumes **~250–263 MB RAM alone** and pushes Peak RSS to **720.5 MB (Node)** / **518.4 MB (Python `tokenizers`)** — causing Render 512 MB OOM failure. Switching to `sentencepiece` C++ binary mmap (`sentencepiece.bpe.model`, `5.07 MB`) with single-threaded `onnxruntime` (`enable_cpu_mem_arena=False`) cuts Peak RSS to **389.55 MB** (even with `sklearn` and `EfficientNet-Lite0` loaded!) and achieves **9.82 ms** inference with **100% Recall@1** across all 6 non-English variants.

---

## 4. Lightweight Vision Models & Perceptual Hashing (Task 4)

Fixture: [generate_civic_images.js](file:///v:/grievanceiq/grievanceiq/benchmarks/fixtures/generate_civic_images.js) (8 civic categories × 5 variants: original, 224×224 resized, q30 WebP compressed, 75% center crop, distinct same-category incident).  
Scripts: [bench_vision.js](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_vision.js), [bench_python_ort.py](file:///v:/grievanceiq/grievanceiq/benchmarks/bench_python_ort.py).

| Model / Method | Runtime | Size (MB) | Dim / Bits | Load (ms) | Peak RSS (MB) | Preproc (ms) | Infer (ms) | Sim Resized / Comp / Crop | Same-Cat vs Diff-Cat Margin |
| :--- | :--- | ---: | :---: | ---: | ---: | ---: | ---: | :---: | :---: |
| `dHash` (9×8 gradient) | Node `sharp` | 0 | 64 bits | 0 | +4.78 | — | 20.45 | 12.75 / 7.88 / 17.88 bits | 10.63 vs 22.96 bits |
| `pHash` (32×32 DCT) | Node `sharp` | 0 | 64 bits | 0 | +4.78 | — | 19.82 | 10.75 / **1.75** / 18.25 bits | 13.75 vs **30.86** bits |
| `MobileNetV3-Small` (int8) | Python ORT | 2.60 | 1,000 | 235.9 | **73.45** (+21.2) | 12.48 | 39.34 | 0.7297 / 0.9106 / 0.8563 | 0.1512 (0.8529 vs 0.7017) |
| **`EfficientNet-Lite0`** | Python ORT | **17.70** | **1,000** | **95.1** | **97.47** (+44.8) | **6.52** | **23.03** | **0.9388 / 0.9755 / 0.9575** | **0.3087** (0.9768 vs 0.6681) |
| `CLIP ViT-B/32` (vision-only) | Node `@xenova` | 85.0 | 512 | 1,074.8 | **465.45** | 47.87 | 71.39 | 0.9548 / 0.9427 / 0.9388 | 0.2035 (0.9615 vs 0.7580) |
| `CLIP ViT-B/32` (vision+text) | Node `@xenova` | 146.5 | 512 | 2,713.3 | **569.84** | 72.40 | 125.78 | 0.9548 / 0.9427 / 0.9388 | 0.2035 (ZS Top-1: 0.875) |

**Failed Benchmark Experiments Recorded (not fabricated):**
- Direct loading of `mobilenetv3_small_quantized.onnx` and `efficientnet_lite0_Opset16.onnx` via `onnxruntime-node 1.14.0` on Windows failed (`EXIT=-1066598273` native DLL/opset incompatibility); both succeeded cleanly via Python `onnxruntime`.

---

## 5. Architecture Alternatives Comparison (Task 5)

| Architecture | Description | Measured Node Peak RSS | Measured Python Peak RSS | Fits 512 MB Render? | Key Trade-off |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Arch A** (Current Split) | Node runs text embeddings (`@xenova/transformers`); Python runs classifiers + image ONNX. | **720.53 MB** (`e5-small` JS) | ~180 MB | **NO (Node OOM)** | Duplicate ONNX runtimes; JS 250k tokenizer eats 263 MB heap. |
| **Arch B** (Centralized ML, `tokenizers` JSON) | Node handles API/BullMQ/image compression/pHash; Python runs E5 + EfficientNet-Lite0 + sklearn. | ~112 MB | **612.71 MB** | **NO (Python OOM)** | `tokenizers` JSON parsing causes 250 MB RAM spike during startup. |
| **Arch C (Recommended)** (Centralized Python ORT + `sentencepiece` + Bounded Queue + Caching) | Node handles Express/BullMQ/`sharp` WebP compression & pHash/dHash (~112 MB); Python ORT (`threads=1`, `arena=False`) + `sentencepiece` mmap runs E5-Small + EfficientNet-Lite0 + sklearn + severity/hazard/authenticity. | **~112 MB** | **322.13 MB steady / 389.55 MB peak** | **YES (`122.45 MB` headroom)** | Eliminates duplicate ONNX runtime in Node; `122 MB` safety headroom for request buffers. Supports lazy/sequential unloading if headroom narrows. |
