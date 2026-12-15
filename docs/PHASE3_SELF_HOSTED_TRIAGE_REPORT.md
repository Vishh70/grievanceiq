# GrievanceIQ 2.0 — Phase 3 Self-Hosted Complaint Triage Report

**Phase:** Phase 3 — Complete Removal of External AI Inference Dependencies & Self-Hosted Triage  
**Branch:** `feature/grievanceiq-2-0` (Base Phase 2 Commit: `0a53810a4316778a7931f834ed5eb36aa16fa5b1`)  
**Date:** 2026-12-15

---

## 1. Phase 2 Benchmark Interpretation Corrections (Task 1)

Updated [PHASE2_BENCHMARK_REPORT.md](file:///v:/grievanceiq/grievanceiq/docs/PHASE2_BENCHMARK_REPORT.md), [GRIEVANCEIQ_2_ARCHITECTURE.md](file:///v:/grievanceiq/grievanceiq/docs/GRIEVANCEIQ_2_ARCHITECTURE.md), and [MODEL_SELECTION_REPORT.md](file:///v:/grievanceiq/grievanceiq/docs/MODEL_SELECTION_REPORT.md), pinned Python benchmark dependencies in [benchmarks/requirements.txt](file:///v:/grievanceiq/grievanceiq/benchmarks/requirements.txt), and added Linux `/proc` + `resource.getrusage()` memory helpers to Python benchmark scripts:
- Explicitly qualified `322.13 MB steady / 389.55 MB peak` as local Windows measurements (actual Render Linux free-tier cgroup feasibility remains unverified until container/cloud testing).
- Clarified that passing E5 embeddings to MiniLM-trained classifiers in `bench_python_sentencepiece_arch.py` was a co-location memory exercise, not a valid accuracy test.
- Qualified `100% Recall@1` (`48` synthetic non-English queries across `8` clusters) and synthetic SVG vision screening metrics.
- Documented exact SHA-256 checksums, upstream licenses, and verified `SentencePiece` fairseq-offset token ID parity (`4/4` exact match with `tokenizer.json`).

---

## 2. Removal of Gemini & Hosted Hugging Face Inference (Tasks 2–4)

- **Gemini Removed Completely:** Uninstalled `@google/generative-ai` (`package.json` & `package-lock.json`), deleted `backend/scripts/smoke_test_gemini.js`, removed `GEMINI_API_KEY`/`GEMINI_MODEL` dependencies from [aiService.js](file:///v:/grievanceiq/grievanceiq/backend/src/services/aiService.js), [backend/.env.example](file:///v:/grievanceiq/grievanceiq/backend/.env.example), and [render.yaml](file:///v:/grievanceiq/grievanceiq/render.yaml), and updated startup/health metadata in [app.js](file:///v:/grievanceiq/grievanceiq/backend/src/app.js) (`ai: 'self-hosted'`) plus frontend labels in [AiSafetyIntelligence.jsx](file:///v:/grievanceiq/grievanceiq/frontend/src/components/admin/AiSafetyIntelligence.jsx), [ComplaintDrawer.jsx](file:///v:/grievanceiq/grievanceiq/frontend/src/components/admin/ComplaintDrawer.jsx), and [Landing.jsx](file:///v:/grievanceiq/grievanceiq/frontend/src/pages/Landing.jsx).
- **Hosted Hugging Face Removed Completely:** Refactored [embeddingService.js](file:///v:/grievanceiq/grievanceiq/backend/src/services/embeddingService.js) to eliminate `DEFAULT_HF_ROUTER_URL`, `HF_TOKEN`, `HUGGINGFACE_API_KEY`, and `HF_API_KEY`. Local `Xenova/all-MiniLM-L6-v2` (`minilm-l6-v2-v1`, quantized ONNX SHA-256 `AFDB6F1A0E45B715D0BB9B11772F032C399BABD23BFC31FED1C170AFC848BDB1`) remains active throughout Phase 3 for full backward compatibility with the 9-label and 150-tree RF models until Phase 4 retraining.

---

## 3. Self-Hosted Triage Models & Recommendation Engine (Tasks 5–8)

1. **Dataset (`severity_hazard_dataset_v1.csv`, `1,692` rows, `issue_id`-disjoint `1,176 / 255 / 261`):** Combines 1-per-`issue_id` sampled complaints from `grievanceiq_complaints_multilabel_6000.csv` (labeled with a transparent 1–10 severity & 9-hazard rubric after verifying raw `csv.urgency` contained label noise yielding `0.427` Macro F1) and `192` author-curated synthetic challenge complaints embedded via real Node MiniLM. Zero overlap with the Phase 2 multilingual fixture.
2. **Severity & Priority Model ([SEVERITY_MODEL_CARD.md](file:///v:/grievanceiq/grievanceiq/docs/SEVERITY_MODEL_CARD.md)):** Selected `ordinal_multinomial_hybrid` (`severity_model_v1.joblib`, `40.62 KB`), achieving **MAE `0.3410` (`0.3027` raw), RMSE `0.7350`, Priority Accuracy `87.74%`, Macro F1 `0.8494`, Critical Recall `91.18%`, and Severe Underestimation Rate `1.61%`** on held-out test complaints (`N=261`), with `0` false High/Critical alerts across negated, resolved, and ambiguous test slices.
3. **Safety Hazard Detector ([HAZARD_MODEL_CARD.md](file:///v:/grievanceiq/grievanceiq/docs/HAZARD_MODEL_CARD.md)):** Trained 9 independent balanced Logistic Regression classifiers (`hazard_classifier_v1.joblib`, `28.45 KB`) + clause-level negation/resolved/ambiguity guardrails, achieving **Macro F1 `0.9565` and Micro F1 `0.9630`**.
4. **Deterministic Municipal Recommendation Engine ([RECOMMENDATION_ENGINE.md](file:///v:/grievanceiq/grievanceiq/docs/RECOMMENDATION_ENGINE.md)):** Synthesizes `category`, multi-department routing, safety precautions, causal `can_cause` prerequisite ordering, keywords, and `suggestedAction` strictly from `civic_knowledge.json`, `routing_rules.json`, and `departmentResolver.js`.

---

## 4. Worker Integration, Security & Resource Benchmarks (Tasks 9–11)

- **Single-Embedding Worker Pipeline (`complaintWorker.js`):** Computes the 384-d MiniLM embedding **once** in Stage 1, passes it into `POST /predict-triage` via `analyzeComplaint`, reuses returned 9-label ML probabilities in Stage 3 without duplicate HTTP inference, marks `imageAnalyzed: false` (`analysisMode: 'text_only_phase3'`), and fails loudly if the ML service is unreachable (`ai_processed: false`, `processing_status: 'FAILED'`) so complaints remain retryable.
- **Security Hardening (`grievanceiq_inference.py`, `mlSupervisor.js`, `upload.js`):** Fail-closed `ML_SERVICE_SECRET` verification via `hmac.compare_digest`, clean `/health`, `1 MB` body limit, `MAX_CONCURRENCY=4` semaphore, `sharp` full image decode + extension/MIME/magic-byte consistency + `8192px` / `25 MP` limits + guaranteed temp upload cleanup.
- **Measured Local Windows Benchmarks ([phase3_benchmark_summary.csv](file:///v:/grievanceiq/grievanceiq/benchmarks/results/phase3_benchmark_summary.csv)):**
  - Combined Phase 3 Python ML service (`9-label + 150-tree RF + severity + hazard`): `4,874.6 ms` cold start, `124.75 MB` idle RSS, **`153.75 MB` peak RSS**, `POST /predict-triage` `p50 = 26.66 ms`, `p95 = 37.28 ms` (`42.33 rps` at `c=4`).
  - End-to-End Node + MiniLM ONNX + Python `/predict-triage` + Recommendation Engine: **`189.94 MB` Node RSS**, `p50 = 30.36 ms`, `p95 = 34.28 ms` (`N=25`), `c=2 p95 = 75.38 ms`, clean failure & `4,750 ms` recovery verified.

---

## 5. Regression Test Results (Task 12)

- Backend Unit Tests (`npm.cmd run test:unit`): **28/28 suites, 272/272 tests PASSED** (`66.95 s`).
- Offline PGlite & Worker Integration (`migration`, `dataApiPermissions`, `worker`, `wicrQueuePermissionsAndSchema`): **4/4 suites, 31/31 tests PASSED** (`53.84 s`). Live Supabase suites (`supabase.test.js`, `livePostgrestSecurity.test.js`, `true_e2e.test.js`) were intentionally skipped to preserve production data.
- Python ML Pytest (`pytest backend/ml/tests/test_inference.py -v`): **10/10 PASSED** (`6.17 s`).
- Real MiniLM Smoke Test (`USE_REAL_MODEL=true node scripts/test_real_embedding.js`): **PASSED** (`Similar=0.8307`, `Unrelated=0.1128`).
- End-to-End Self-Hosted Smoke Test (`ci_smoke_test.py` + `smoke_test_self_hosted_triage.js`, external keys deleted): **PASSED**.
- Frontend Vite Production Build (`npm.cmd run build`): **PASSED** (`2.06 s`).
- Frontend Playwright E2E (`npm.cmd run test:e2e`): **17/17 PASSED** (`59.2 s`).

---

## 6. Remaining Limitations & Phase 4 Entry Criteria

1. Severity/hazard models are trained on synthetic/rubric-annotated English data in the `all-MiniLM-L6-v2` vector space; real citizen-labeled evaluation and `multilingual-e5-small` migration + classifier retraining remain scheduled for Phase 4.
2. Render 512 MB Linux container cgroup headroom remains unverified locally (Windows local peak measured only).
3. Attached images are validated cleanly at upload (`imageAnalyzed: false`) and stored safely pending Phase 5 image intelligence.
