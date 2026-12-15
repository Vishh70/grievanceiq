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

**Local Benchmark Environment & Caveats (Phase 3 Audit Clarifications):**
- Measured locally on **Windows 11 x64**, Intel Core i5-1135G7 (4C/8T), 7.75 GB RAM, Node `v26.14.0`, Python `3.11.9` (`backend/.venv`) / `3.12+` (`benchmarks/.venv`, pinned in [benchmarks/requirements.txt](file:///v:/grievanceiq/grievanceiq/benchmarks/requirements.txt)).
- Docker was not installed locally (`NOT_FOUND`); constrained runs used Node `--max-old-space-size=384`, `UV_THREADPOOL_SIZE=1`, `OMP_NUM_THREADS=1`, `OPENBLAS_NUM_THREADS=1`, and single-threaded ONNX Runtime (`intra_op_num_threads=1`, `enable_cpu_mem_arena=False`).
- **Critical Interpretation Caveats (Added in Phase 3):**
  1. **Actual Render free-tier feasibility remains unverified.** The `322.13 MB steady / 389.55 MB peak` Python runtime result was measured in a local Windows process (`WorkingSetSize` / `PeakWorkingSetSize`), not inside a Linux cgroup-limited 512 MB Render container under HTTP/worker load.
  2. **Simulated single-thread execution is not equivalent to Linux CPU/RAM throttling.** Windows local runs with `intra_op_num_threads=1` and `--max-old-space-size=384` do not replicate Render's `~0.1 vCPU` CFS quota, Linux `glibc` allocator arena behavior, or OOM killer behavior. Benchmark scripts now include POSIX `/proc/self/status` + `resource.getrusage()` memory tracking for Linux verification.
  3. **Co-location Exercise vs. Valid Classifier Evaluation:** Passing `E5-Small` embeddings into MiniLM-trained `LogisticRegression` classifiers in `bench_python_sentencepiece_arch.py` was strictly a **process memory and co-location loading exercise**, NOT a valid classification accuracy evaluation (`all-MiniLM-L6-v2` and `multilingual-e5-small` inhabit incompatible vector spaces). Downstream classifier retraining happens in Phase 4.
  4. **Small Multilingual Fixture Caveat:** The `1.0000 Recall@1` result was measured across only **48 synthetic non-English queries spanning 8 incident clusters** (`multilingual_civic_benchmark.json`). It indicates strong cross-lingual capacity rather than general real-world accuracy.
  5. **Preliminary Vision Fixture Caveat:** Vision benchmarks used **synthetic PIL/SVG-style generated civic images** and are preliminary screening results only; real citizen photography varies significantly in lighting, clutter, and camera geometry.

### 1.2 Evaluated Model Provenance, Revisions, Checksums & Tokenizer Parity

| Model / Artifact | Upstream Source & License | Cached Artifact File (`onnx` / `bpe`) | Size (Bytes) | SHA-256 Checksum | Tokenizer / Compatibility Notes |
| :--- | :--- | :--- | ---: | :--- | :--- |
| **`Xenova/all-MiniLM-L6-v2`** (quantized int8) | Hugging Face (`Xenova/all-MiniLM-L6-v2`, `main`, Apache-2.0) | `onnx/model_quantized.onnx` | `22,972,370` | `AFDB6F1A0E45B715D0BB9B11772F032C399BABD23BFC31FED1C170AFC848BDB1` | WordPiece `tokenizer.json` (`DA0E7993...`, `711,661` bytes). Mean pooling + L2 norm (`384-d`). Active in Phase 3. |
| **`Xenova/multilingual-e5-small`** (quantized int8) | Hugging Face (`Xenova/multilingual-e5-small`, `main`, MIT) | `onnx/model_quantized.onnx` | `118,308,185` | `F80102D3F2A1229F387D3C81909990D8945513E347B0EAB049F7DE3C6F98C193` | `sentencepiece.bpe.model` (`CFC8146A...`, `5,069,051` bytes). Fairseq offset mapping (`<s>=0`, `<pad>=1`, `</s>=2`, `<unk>=3`, non-unk `id+1`) verified **4/4 exact token ID parity** against `tokenizer.json` (`0B44A9D7...`). |
| **`Xenova/paraphrase-multilingual-MiniLM-L12-v2`** | Hugging Face (`Xenova/...`, `main`, Apache-2.0) | `onnx/model_quantized.onnx` | `118,308,126` | `66FC00F5F29AFCAFF34092E1BDD20008CA3918265A82FB9695A551E510CC4EBC` | 250k XLM-R SentencePiece (`384-d`). Lower Marathi score (`0.75`) in screening fixture. |
| **`EfficientNet-Lite0`** | ONNX Model Zoo (`efficientnet_lite0_Opset16.onnx`, Apache-2.0) | `efficientnet_lite0_Opset16.onnx` | `18,560,054` | `A47A9C2EA3138AC6E2EAB81BCDAB28F063616034924A882747F1AD8BE7BA6530` | `224×224` NCHW ImageNet-normalized RGB input. |
| **`MobileNetV3-Small`** (int8) | Hugging Face / ONNX export (Apache-2.0) | `mobilenetv3_small_quantized.onnx` | `2,728,398` | `6E575DBE274417C0BE6C0C851B6FD012732D924C3F63A6DFE70F602144783EC8` | `224×224` NCHW input; lower category margin (`0.1512`) on synthetic images. |
| **`Xenova/clip-vit-base-patch32`** | Hugging Face (`Xenova/clip-vit-base-patch32`, `main`, MIT) | `vision_model_quantized.onnx` + `text_model_quantized.onnx` | `89,117,001` + `64,504,507` | `583FD111...` / `73BAAB85...` | Rejected for 512 MB free tier (`569.84 MB` local Peak RSS combined). |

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
- Switching to `sentencepiece` C++ binary mmap (`sentencepiece.bpe.model`, `5.07 MB`) with single-threaded `onnxruntime` (`enable_cpu_mem_arena=False`) reduced local Windows Peak RSS to **`389.55 MB` (`322.13 MB` steady)** while running `E5-Small`, `EfficientNet-Lite0`, and existing `sklearn` models together (`9.82 ms` E5 latency). However:
  - **100% Recall@1 Caveat:** Measured strictly on **48 synthetic non-English queries across 8 incident clusters** (`multilingual_civic_benchmark.json`).
  - **Resource Co-location Caveat:** Passing E5 vectors to MiniLM classifiers inside `bench_python_sentencepiece_arch.py` was a memory co-location check only, **not** a valid classifier accuracy test (incompatible vector spaces).

---

## 4. Lightweight Vision Models & Perceptual Hashing (Task 4)

> [!NOTE]
> **Preliminary Synthetic Vision Caveat:** Images used in Phase 2 (`benchmarks/.cache/civic_images/`) were synthetically generated via SVG/`sharp` for initial model/hashing screening. Real citizen-submitted camera images will be evaluated in Phase 5.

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

| Architecture | Description | Measured Node Peak RSS (Local) | Measured Python Peak RSS (Local) | Actual Render Linux Feasibility | Key Trade-off |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **Arch A** (Current Split) | Node runs text embeddings (`@xenova/transformers`); Python runs classifiers + image ONNX. | **720.53 MB** (`e5-small` JS) | ~180 MB | **Fails (Node OOM >512 MB)** | Duplicate ONNX runtimes; JS 250k tokenizer eats 263 MB heap. |
| **Arch B** (Centralized ML, `tokenizers` JSON) | Node handles API/BullMQ/image compression/pHash; Python runs E5 + EfficientNet-Lite0 + sklearn. | ~112 MB | **612.71 MB** | **Fails (Python OOM >512 MB)** | `tokenizers` JSON parsing causes 250 MB RAM spike during startup. |
| **Arch C (Recommended)** (Centralized Python ORT + `sentencepiece` + Bounded Queue + Caching) | Node handles Express/BullMQ/`sharp` WebP compression & pHash/dHash (~112 MB); Python ORT (`threads=1`, `arena=False`) + `sentencepiece` mmap runs E5-Small + EfficientNet-Lite0 + sklearn + severity/hazard/authenticity. | **~112 MB** | **322.13 MB steady / 389.55 MB peak** | **Unverified on Render Linux** (Local Windows peak has `122.45 MB` margin under 512 MB) | Eliminates duplicate ONNX runtime in Node; supports lazy/sequential unloading if Linux container headroom narrows. |
