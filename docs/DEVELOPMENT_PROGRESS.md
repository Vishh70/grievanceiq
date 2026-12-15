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
