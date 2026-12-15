# GrievanceIQ 2.0 — Technical Upgrade Roadmap

**Target Architecture:** Self-hosted, multilingual, multimodal, authenticity-aware civic complaint intelligence platform running on existing free-tier cloud infrastructure (Vercel + Render + Supabase + Redis) with **zero external AI inference APIs**.

---

## Phase Overview & Gating Rules

Each phase ends with: unit/integration/ML/regression tests, secret scan, `docs/DEVELOPMENT_PROGRESS.md` update, commit & push to `feature/grievanceiq-2-0`, and independent review before advancing. Database migrations are backward-compatible and additive; production deployment and `main` merge require explicit approval.

---

### Phase 1 — Baseline Audit, Version Control & Verification (COMPLETED)
- Safe Git baseline (`baseline-grievanceiq-1-0` at `a04cea5`) and branch `feature/grievanceiq-2-0`.
- Verified live Render/Vercel/Supabase/Redis connectivity, schema & Gate 1 security posture, all existing ML artifacts (`150-tree RF` vs `10-tree RF`), and baseline test suites.
- Authored `BASELINE_AUDIT.md`, `MODEL_INVENTORY.md`, `GRIEVANCEIQ_2_ROADMAP.md`, and `DEVELOPMENT_PROGRESS.md`.

### Phase 2 — Resource Benchmarking & Lightweight Architecture Selection (COMPLETED)
- Audited live Render/Vercel/Supabase/Redis limits (512 MB Render cap, 25 MB Redis, 500 MB Supabase DB; observed 6 `image_base64` records = 10.17 MB).
- Benchmarked baseline Node & Python services, 4 multilingual embedding candidates, 3 vision encoders, and `pHash`/`dHash`.
- Selected **Architecture C**: centralized Python `onnxruntime` (`threads=1`, `arena=False`) + `sentencepiece` mmap (`Xenova/multilingual-e5-small` + `EfficientNet-Lite0` + sklearn = `322.13 MB` steady / `389.55 MB` peak RSS) paired with Node Express + `sharp` WebP compression & `pHash`/`dHash` (`~112 MB` RSS).
- Implemented Phase 2 security corrections (auth/rate-limit/validation on `/similarity` and `/relationship`, fail-closed `SUPABASE_SERVICE_ROLE_KEY` in production, image magic-byte validation, `.gitignore` hygiene).
- Authored `PHASE2_BENCHMARK_REPORT.md`, `GRIEVANCEIQ_2_ARCHITECTURE.md`, `MODEL_SELECTION_REPORT.md`, and machine-readable benchmark outputs in `benchmarks/results/`.

### Phase 3 — Remove External AI Inference & Build Self-Hosted Triage (COMPLETED)
- Removed `@google/generative-ai`, Gemini runtime calls/variables (`GEMINI_API_KEY`, `GEMINI_MODEL`, `smoke_test_gemini.js`), and hosted Hugging Face Router HTTP inference (`embeddingService.js`), keeping local `Xenova/all-MiniLM-L6-v2` ONNX (`minilm-l6-v2-v1`) compatible during Phase 3.
- Prepared `issue_id`-disjoint severity & hazard dataset (`severity_hazard_dataset_v1.csv`, `1,692` rows) with explicit rubric & provenance disclosure, trained `severity_model_v1.joblib` (`severity_hybrid_ordinal_lr_v1`) and `hazard_classifier_v1.joblib` (`hazard_logreg_v1`), and served them via authenticated `POST /predict-triage` (`ML_SERVICE_SECRET` fail-closed + `hmac.compare_digest`).
- Implemented deterministic municipal `recommendationService.js`, single-embedding worker pipeline (`complaintWorker.js`), hardened full-decode upload validation (`upload.js`), and verified zero external AI calls in `smoke_test_self_hosted_triage.js`.

### Phase 4 — Multilingual Complaint Understanding & Downstream Retraining
- Support English, Hindi, Marathi, Hinglish, mixed Marathi-English, and Roman-transliterated Hindi/Marathi.
- Implement safe embedding versioning (`embedding_model_version`, e.g., additive nullable DB migration + migration/backfill tooling so embeddings from different model spaces are never compared via cosine similarity).
- Retrain the 9-label Logistic Regression classifier and recalibrate thresholds/probabilities on multilingual embeddings; preserve original `description` text untouched.
- Add multilingual evaluation suite covering Devanagari, Roman-transliterated, and code-mixed civic complaints.

### Phase 5 — Self-Hosted Image Intelligence
- Implement image validation, safe decoding, server-side compression, and graceful handling when images are missing.
- Compute perceptual hashes (`dHash`/`pHash`) for exact/near-duplicate & reused image detection.
- Extract compact visual embeddings via the Phase 2 selected quantized ONNX vision encoder, plus visual civic issue & hazard indicators and valid text-image semantic relevance (in a shared/aligned vision-language or trained projection space — never comparing unrelated vector spaces).
- Cache image embeddings and hashes (additive DB columns/table + Redis/in-memory cache) to eliminate redundant inference.

### Phase 6 — Custom Multimodal Relationship Detection & RF Retraining
- Design original multimodal feature vector fusing: multilingual text similarity, image embedding similarity, perceptual hash similarity, text-image relevance, Haversine spatial decay, temporal decay, category overlap, missing-modality indicators, and domain knowledge graph signals.
- Construct leakage-free train/validation/test splits with **zero overlap** on underlying incident/issue IDs and image groups.
- Run and report fair ablation experiments on the held-out test set:
  1. Text-only baseline
  2. Image-only baseline
  3. Text + Image fusion
  4. Full multimodal feature fusion
- Train, calibrate (for all 4 classes with verified ECE/Brier improvement), and deploy the updated Random Forest while preserving legacy baselines for comparison.

### Phase 7 — Custom Complaint Authenticity Scoring & Abuse Detection
- Build multilayer authenticity risk engine combining: gibberish/meaningless text detection, spam indicators, reused image / pHash collision signals, text-image inconsistency, geospatial anomalies, submission velocity / repeated misuse signals, and rate limiting.
- Distinguish legitimate duplicate reports from coordinated/abusive submissions; never auto-reject complaints solely for missing images, regional language, GPS inaccuracy, or high risk score.
- Generate human-readable authenticity explanations and integrate suspicious complaints into the admin human review workflow (`WicrReviewQueue` / authenticity review queue).
- Evaluate precision, recall, F1, false positives, and false negatives.

### Phase 8 — Full Pipeline Integration with Graph Algorithms & Human Review
- Wire Phase 3–7 outputs seamlessly into:
  - WICR expected-loss decision gate & Platt calibration
  - DFS Duplicate-only Civic Issue grouping
  - Multi-department routing & task templates
  - DAG + Kahn's topological sort + cycle prevention
  - Prerequisite recommendation & human verification workflows
- Ensure `ComplaintDrawer.jsx` cleanly displays complaint images (`imageBase64` / `imageUrl`), authenticity explanations, hazard signals, and model versions.
- Secure `POST /api/complaints/similarity` and `POST /api/complaints/relationship` and enforce fail-closed `SUPABASE_SERVICE_ROLE_KEY` in production.

### Phase 9 — End-to-End Verification, Security Hardening & Deployment Readiness
- Full regression across unit, PGlite integration, Python ML, Playwright E2E, load/concurrency, and cold-start benchmarks.
- Security audit (RBAC, rate limits, secret scan, PostgREST Gate 1 checks, input sanitization).
- Prepare incremental DB migration & rollback runbooks for user review and approval prior to any `main` merge or production deployment.
