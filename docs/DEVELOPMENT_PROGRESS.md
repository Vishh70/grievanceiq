# GrievanceIQ 2.0 — Development Progress Log

This log tracks verified milestones, test outputs, commit checkpoints, and pending approvals across all GrievanceIQ 2.0 development phases.

---

## Phase 1 — Existing Project Audit, Version Control & Baseline Verification

- **Status:** COMPLETED (Awaiting Independent Review)
- **Date:** 2026-12-15
- **Branch:** `feature/grievanceiq-2-0`
- **Baseline Checkpoint:** Tag `baseline-grievanceiq-1-0` at `a04cea5` (`main`)

### Completed Work
1. Verified Git remote (`https://github.com/Vishh70/grievanceiq.git`), `main` at `a04cea5`, and preserved untracked local files (`dump.rdb`, `frontend/debug.log`).
2. Created annotated tag `baseline-grievanceiq-1-0` at `a04cea5` and switched to new development branch `feature/grievanceiq-2-0`.
3. Audited full frontend (`React 19 / Vite 8 / Vercel`), backend (`Express / BullMQ / Supabase / Render`), and Python ML service (`Flask / scikit-learn`).
4. Audited database migrations (`00_initial_schema.sql` through `phase20_gate1_database_permissions.sql`, `supabase/migrations/*`), RLS/Gate 1 permissions, and read-only live cloud endpoints:
   - Vercel (`https://grievanceiq-app.vercel.app`) returned HTTP 200.
   - Render (`https://grievanceiq-gky1.onrender.com/api/health`) spun up from cold start and returned HTTP 200 with `database: "connected"`, `redis: "connected"`, `embedding: "ready"`, `mlInference: "ready"`, `relationshipModel: "ready"`, `mlSupervisor: "external"`.
5. Audited all AI/ML models, datasets, and external inference dependencies:
   - Verified `backend/ml/models/relationship_corrected_rf_10tree.joblib` contains **150 trees** (`max_depth=10`, `min_samples_leaf=2`) and reproduced exact test metrics (`93.3058%` accuracy, `93.1288%` macro F1 on `2,420` test pairs).
   - Verified the older **10-tree** issue-ID-disjoint experiment in `docs/evaluation/relationship_corrected_experiment/relationship_corrected_rf_10tree.joblib` (`93.3014%` accuracy, `89.9875%` macro F1 on `836` test pairs).
   - Identified `issue_id` overlap in the 16k `pair_group` split, Platt calibration gaps (`Similar`/`Independent` uncalibrated; slightly higher ECE than raw on 16k split), external Gemini (`aiService.js`) and HF Router (`embeddingService.js`) dependencies, and `ComplaintDrawer.jsx` image field mismatch (`imageUrl` vs `imageBase64`).
6. Executed baseline tests (no code/model modifications made in Phase 1):
   - Backend unit (`npm.cmd run test:unit`): **26/26 suites, 257/257 tests PASSED** (91.66s)
   - Backend PGlite schema & Gate 1 permissions (`migration.test.js`, `dataApiPermissions.test.js`): **2/2 suites, 17/17 tests PASSED** (39.19s)
   - Backend WICR schema & worker (`wicrQueuePermissionsAndSchema.test.js`, `worker.test.js`): **2/2 suites, 14/14 tests PASSED** (5.74s)
   - Real MiniLM smoke test (`USE_REAL_MODEL=true node scripts/test_real_embedding.js`): **PASSED** (`Similar=0.8307`, `Unrelated=0.1128`)
   - Python ML pytest (`pytest tests/test_inference.py -v`): **8/8 PASSED** (2.60s)
   - Frontend production build (`npm.cmd run build`): **PASSED** (2.43s)
   - Frontend Playwright E2E (`npm.cmd run test:e2e`): **17/17 PASSED** (42.8s)
7. Created Phase 1 documentation:
   - `docs/BASELINE_AUDIT.md`
   - `docs/MODEL_INVENTORY.md`
   - `docs/GRIEVANCEIQ_2_ROADMAP.md`
   - `docs/DEVELOPMENT_PROGRESS.md`

### Limitations & Notes
- Live Supabase integration suites (`supabase.test.js`, `livePostgrestSecurity.test.js`, `true_e2e.test.js`) were intentionally not run against production data in Phase 1.
- No production database writes, migrations, model training, or Phase 2 changes were executed.

### Database / Deployment Changes Requiring Approval
- None in Phase 1.

---

## Phase 2 — Resource Benchmarking & Lightweight Architecture Selection

- **Status:** COMPLETED (Awaiting Independent Review)
- **Date:** 2026-12-15
- **Branch:** `feature/grievanceiq-2-0`
- **Base Commit:** `afdee49b00eed7831abbbc438e7da9c42c2d1e56`

### Completed Work
1. **Infrastructure Audit (Read-Only):**
   - Verified live Supabase row counts (`users=17`, `complaints=67`, `civic_issues=67`, `tasks=131`, `wicr_decisions=20`); observed `6` complaints with `image_base64` consuming `10,168,232` bytes (`~1.69 MB/image` average).
   - Verified Vercel (`81ms` HTTP 200), Render cold-start behavior (`>35s` spin-up timeout, `1014ms` warm `/api/health`), and Render free-tier platform caps (`512 MB` RAM per web service, `25 MB` Redis, `750` free workspace hours/month).
2. **Reproducible Baseline & Candidate Benchmarks (`benchmarks/`):**
   - Created `bench_node_baseline.js`, `bench_python_baseline.py`, `bench_multilingual.js`, `bench_multilingual_tfidf.py`, `bench_vision.js`, `bench_python_ort.py`, `bench_python_sentencepiece_arch.py`, and `export_summary_csv.py`.
   - Created documented synthetic evaluation fixtures: `benchmarks/fixtures/multilingual_civic_benchmark.json` (7 language/script variants × 8 civic clusters + 6 hard negatives) and `benchmarks/fixtures/generate_civic_images.js` (8 civic categories × 5 image variants).
   - Generated machine-readable JSON & CSV results in `benchmarks/results/`.
3. **Architecture & Model Selection (`PHASE2_BENCHMARK_REPORT.md`, `GRIEVANCEIQ_2_ARCHITECTURE.md`, `MODEL_SELECTION_REPORT.md`):**
   - Selected **Architecture C**: Node.js backend handles Express/BullMQ/`sharp` WebP compression (`12.4x` ratio) + 64-bit `pHash`/`dHash` (`~112 MB` RSS), while centralized Python `onnxruntime` (`intra_op_num_threads=1`, `enable_cpu_mem_arena=False`) + **`sentencepiece` C++ mmap** runs `Xenova/multilingual-e5-small` (`100%` Recall@1, `9.82 ms` avg), `EfficientNet-Lite0` (`23.03 ms` avg, `0.3087` margin), 9× Logistic Regression, and Random Forest in **`322.13 MB` steady / `389.55 MB` peak RSS** (`122.45 MB` headroom under Render's `512 MB` limit).
   - Rejected Node `@xenova/transformers` (`720.5 MB` Peak RSS) and Python `tokenizers` JSON (`612.7 MB` Peak RSS) as well as `CLIP ViT-B/32` (`569.8 MB` Peak RSS) due to 512 MB OOM risk.
4. **Phase 2 Security Corrections:**
   - Added JWT auth (`protect`), rate limiting (`mlInferenceLimiter`), and Zod validation (`similaritySchema`, `relationshipSchema`) to `POST /api/complaints/similarity` and `POST /api/complaints/relationship`.
   - Enforced fail-closed `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_SECRET_KEY` check in `backend/src/config/supabase.js` (`resolveSupabaseConfig`) when `NODE_ENV=production`.
   - Hardened `backend/src/middleware/upload.js` with anchored extension/MIME checks and `detectImageSignature()` magic-byte verification (JPEG/PNG/WebP).
   - Excluded `dump.rdb`, `*.log`, `benchmarks/.cache/`, and `benchmarks/.venv/` in `.gitignore` without deleting local files.
   - Added regression tests in `backend/tests/unit/phase2Security.test.js` and updated `backend/tests/embedding.test.js`.

### Limitations & Notes
- Docker was not installed locally; constrained runs simulated single-thread execution and V8 heap limits (`--max-old-space-size=384`) rather than container cgroups.
- Direct Node `onnxruntime-node 1.14.0` loading of `mobilenetv3_small_quantized.onnx` and `efficientnet_lite0_Opset16.onnx` failed (`EXIT=-1066598273`); both succeeded via Python `onnxruntime`.
- Live cloud Supabase integration suites (`supabase.test.js`, `livePostgrestSecurity.test.js`, `true_e2e.test.js`) were not executed to avoid modifying production data.

### Database / Deployment Changes Requiring Approval
- No database migrations executed in Phase 2.
- **Render deployment note for future approval:** Production Render must have `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) set (already declared in `render.yaml`); deploying the fail-closed `supabase.js` guard will refuse startup if only `SUPABASE_ANON_KEY` is present.

---

## Phase 3 — Complete Removal of External AI Inference & Self-Hosted Triage

- **Status:** COMPLETED (Awaiting Independent Review)
- **Date:** 2026-12-15
- **Branch:** `feature/grievanceiq-2-0`
- **Base Commit:** `0a53810a4316778a7931f834ed5eb36aa16fa5b1`

### Completed Work
1. **Phase 2 Benchmark Caveats & Tooling (Task 1):** Updated `PHASE2_BENCHMARK_REPORT.md`, `GRIEVANCEIQ_2_ARCHITECTURE.md`, and `MODEL_SELECTION_REPORT.md` with Windows-vs-Linux caveats, invalid E5->MiniLM classifier clarification, 48-query/synthetic vision caveats, pinned `benchmarks/requirements.txt`, SHA-256 checksums, `SentencePiece` parity (`4/4`), and POSIX memory helpers.
2. **Removed Gemini & Hosted Hugging Face (Tasks 2–4):** Uninstalled `@google/generative-ai`, removed `GEMINI_*` & `HF_TOKEN`/`HF_API_KEY`/`HUGGINGFACE_API_KEY`/`DEFAULT_HF_ROUTER_URL` runtime dependencies, replaced `smoke_test_gemini.js` with `smoke_test_self_hosted_triage.js`, pinned local `Xenova/all-MiniLM-L6-v2` ONNX (`minilm-l6-v2-v1`), and updated UI/app metadata copy.
3. **Self-Hosted Severity, Hazard & Recommendation Models (Tasks 5–8):**
   - Constructed `issue_id`-disjoint dataset (`severity_hazard_dataset_v1.csv`, `1,692` rows: `1,500` rubric-annotated 6k samples + `192` curated edge cases) paired with real `384-d` MiniLM vectors (`0` Phase 2 fixture overlap).
   - Trained `severity_model_v1.joblib` (`severity_hybrid_ordinal_lr_v1`, `40.62 KB`; guardrailed test MAE `0.3410`, Priority Acc `87.74%`, Macro F1 `0.8494`, Critical Recall `91.18%`, Severe Underestimation `1.61%`) and `hazard_classifier_v1.joblib` (`hazard_logreg_v1`, `28.45 KB`; Macro F1 `0.9565`, Micro F1 `0.9630` + negation/resolved/ambiguity guardrails).
   - Built deterministic municipal `recommendationService.js` backed by `civic_knowledge.json` & `routing_rules.json`.
4. **Integration & Security Hardening (Tasks 9–10):**
   - Added authenticated `POST /predict-triage` with fail-closed `ML_SERVICE_SECRET` (`hmac.compare_digest`), 1 MB limit, and concurrency semaphore (`grievanceiq_inference.py`).
   - Refactored `complaintWorker.js` to compute MiniLM embeddings once in Stage 1, reuse `/predict-triage` outputs, fail loudly without fabricating predictions, and mark `imageAnalyzed: false`.
   - Hardened `upload.js` with extension/MIME/magic-byte consistency, full `sharp` decode checks (`<= 8192px`, `<= 25 MP`), and guaranteed temp file cleanup.
5. **Phase 3 Benchmarks & Verification (Tasks 11–13):**
   - Python ML service: `124.75 MB` idle / `153.75 MB` peak RSS (local Windows), `/predict-triage` `p50=26.66ms` / `p95=37.28ms`; Node E2E `p50=30.36ms` / `p95=34.28ms` (`189.94 MB` RSS) with explicit fail & `4,750ms` restart recovery verified.
   - Regression suite: Unit `28/28 (272/272)`, offline PGlite/worker integration `4/4 (31/31)`, Python pytest `10/10`, real MiniLM smoke test `PASSED`, self-hosted triage smoke test `PASSED`, frontend Vite build `PASSED`, Playwright E2E `17/17 PASSED`.
   - Added `PHASE3_SELF_HOSTED_TRIAGE_REPORT.md`, `SEVERITY_MODEL_CARD.md`, `HAZARD_MODEL_CARD.md`, `RECOMMENDATION_ENGINE.md`, and updated inventory/roadmap docs.

### Database / Deployment Changes Requiring Approval
- Render production deployment will require `ML_SERVICE_SECRET` configured on both `grievanceiq-backend` and `grievanceiq-ml` (already defined in `render.yaml`) because `grievanceiq_inference.py` now fails closed (`503`) if `ML_SERVICE_SECRET` is missing. `GEMINI_API_KEY` is no longer needed at runtime and may be retired after production sign-off. No database migrations executed in Phase 3.

