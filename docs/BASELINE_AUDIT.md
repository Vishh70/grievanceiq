# GrievanceIQ 2.0 — Phase 1 Baseline Audit

**Audit Date:** 2026-12-15  
**Base Commit:** `a04cea5` (`main`)  
**Baseline Tag:** `baseline-grievanceiq-1-0`  
**Development Branch:** `feature/grievanceiq-2-0`  
**Repository:** `https://github.com/Vishh70/grievanceiq.git`  
**Production Frontend:** `https://grievanceiq-app.vercel.app`  
**Production Backend:** `https://grievanceiq-gky1.onrender.com`  

---

## 1. Git Baseline & Working Tree State

- **Remote (`origin`):** `https://github.com/Vishh70/grievanceiq.git`
- **Base Branch:** `main` at commit `a04cea5` (`chore: normalize warning logs and remove inline UI warning icons`), synced with `origin/main`.
- **Safe Checkpoint:** Annotated Git tag `baseline-grievanceiq-1-0` created at `a04cea5`; development branch `feature/grievanceiq-2-0` created from `a04cea5`.
- **Preserved Untracked Workspace Artifacts:**
  - `dump.rdb` (578,483 bytes — local Redis dump, left untouched and untracked)
  - `frontend/debug.log` (left untouched and untracked)
- **Secret Hygiene:** Local `.env` files exist in the workspace and were inspected by key names only (no secret values logged or committed).

---

## 2. Existing System Architecture

### 2.1 Frontend (`frontend/`)
- **Stack:** React 19 (`react` ^19.2.8), Vite 8 (`vite` ^8.2.0), React Router v7, Axios, Leaflet + `react-leaflet`, Recharts, Framer Motion, `lucide-react`, `@react-oauth/google`, `vite-plugin-pwa`.
- **Hosting & Proxy (`vercel.json`, `frontend/vercel.json`):** Deployed on Vercel; `/api/(.*)` rewrites to `https://grievanceiq-gky1.onrender.com/api/$1` and SPA routes fall back to `/index.html`.
- **Routes (`frontend/src/App.jsx`):**
  - Public: `/`, `/login`, `/register`, `/feed`, `/complaints/:id`
  - Citizen (protected): `/profile`, `/complaints/new` (`/submit`, `/report`), `/complaints` (`/track`)
  - Admin (protected, `adminOnly`): `/admin/login`, `/admin` (with tab aliases `/admin/complaints`, `/admin/issues`, `/admin/reviews`, `/admin/wicr`)
- **AI/ML UI Surfaces Observed:**
  - `frontend/src/components/admin/AiSafetyIntelligence.jsx` currently displays static architecture cards describing a "10-tree Random Forest" and "Model D: Google Gemini Triage" (`gemini-3.8-flash` / `gemini-3.5-flash-lite`).
  - `frontend/src/components/admin/ComplaintDrawer.jsx` renders Gemini triage fields (`severityScore`, `safetyHazards`, `suggestedAction`, `keywords`), 9-label Logistic Regression probabilities, and checks `complaint.imageUrl` (note: citizen uploads currently populate `image_base64` / `imageBase64`, not `imageUrl`).
  - `frontend/src/components/admin/WicrReviewQueue.jsx` and `MunicipalDagViewer.jsx` surface human-in-the-loop WICR review and DAG task execution.

### 2.2 Backend (`backend/`)
- **Stack:** Node.js (`>=22.0.0`; local `v26.14.0`), Express 4.19, `@supabase/supabase-js`, BullMQ + `ioredis`, `@xenova/transformers` 2.17.2 + `onnxruntime-node` 1.14.0, `@google/generative-ai` 0.24.1, `multer` 2.4.0, `zod` 4.4.3, `bcryptjs`, `jsonwebtoken`, `google-auth-library`, `express-rate-limit`.
- **HTTP API (`backend/src/app.js`):**
  - Mounted under both `/api/*` and `/*` (reverse-proxy compatibility): `/auth`, `/complaints`, `/dashboard`, `/civic-issues`, `/tasks`, `/wicr`, `/health`.
  - Global `/api` rate limiter: `100` requests per `15 minutes` per IP (`express-rate-limit`).
  - Environment-aware CORS fail-closed validation (`development`, `staging`, `production`).
- **Asynchronous Processing (`backend/src/workers/complaintWorker.js`, `backend/src/server.js`):**
  - Enqueues complaints to BullMQ (`ComplaintProcessing`) when Redis `connection.status === 'ready'`; otherwise falls back to non-blocking in-memory execution via `setImmediate(processComplaintLogic)`.
  - Startup recovery scans up to 50 stale `PENDING`/`FAILED` or expired-lease `PROCESSING` complaints.
  - Worker stages:
    - **Stage 0:** Atomic lease acquisition (`acquire_complaint_lease` RPC or conditional `UPDATE`) + 2-minute lease renewal timer (5-minute lease).
    - **Stage 1:** External Gemini triage (`aiService.analyzeComplaint`) -> persisted immediately via `safeDbUpdate`.
    - **Stage 2:** 384-d MiniLM embedding (`embeddingService.generateEmbedding`).
    - **Stage 3:** 9-label Logistic Regression prediction (`mlService.predictIssueLabels`) via Python Flask ML service.
    - **Stage 4:** Heuristic duplicate detection (`duplicateDetectionService.findBestDuplicate`) over up to 100 processed candidates from the last 30 days.
    - **Stage 5:** Graph-based Civic Issue grouping & routing (`civicIssueService.processCivicIssueGrouping` -> `relationshipService` -> `wicrService` -> `ComplaintGraphService` DFS -> `routingService` -> `taskDependencyService` + `prerequisiteRecommendationService`).
    - **Stage 6:** Atomic commit (`commit_complaint_processing` RPC or lease-verified `UPDATE`).

### 2.3 Python ML Inference Service (`backend/ml/`)
- **Stack:** Python (`3.10.12` on Render per `render.yaml`; local `.venv` Python `3.11.9`), Flask 3.0.3, `flask-cors` 4.0.1, `joblib` 1.3.2, `scikit-learn` 1.6.1, `numpy` 1.26.4.
- **Process Supervision:** When `ML_SERVICE_URL` is local or unset, `backend/src/services/mlSupervisor.js` spawns `.venv` Python on port `5001` with bounded restarts (`MAX_RESTARTS = 5`). In Render production, `ML_SERVICE_URL` points to the separate `grievanceiq-ml` web service (`mlSupervisor: "external"`).
- **Endpoints (`backend/ml/inference/grievanceiq_inference.py`):**
  - `GET /health`
  - `POST /predict` (9-label Logistic Regression on 384-d vector; Bearer token auth via `ML_SERVICE_SECRET`)
  - `POST /predict/batch`
  - `POST /predict-relationship` (20-feature Random Forest + Platt scaling for `Duplicate` and `Related`)

---

## 3. Database Schema, Migrations & Security Audit (Read-Only)

- **Migration Inventory (`docs/database/` & `supabase/migrations/`):**
  - Sequential migrations `00_initial_schema.sql`, `phase1_embedding.sql`, `phase2_duplicate_detection.sql`, `phase4_civic_issue.sql` through `phase20_gate1_database_permissions.sql`, consolidated script `ALL_MIGRATIONS.sql`, rollback script `ROLLBACK_MIGRATIONS.sql`, and canonical Supabase migrations `20261101131302_gate1_database_permissions.sql` & `20261102140000_wicr_reviews_and_gate1_permissions.sql`.
  - **12 Base Tables:** `users`, `complaints`, `civic_issues`, `workstreams`, `tasks`, `routing_results`, `task_dependencies`, `task_status_history`, `complaint_relationships`, `wicr_decisions`, `wicr_review_events`, `task_dependency_recommendations`.
  - **3 Backend Views (`security_invoker = true`):** `v_pending_wicr_reviews`, `v_pending_dependency_recommendations`, `v_civic_issue_related_links`.
  - **Key Stored Procedures & Triggers:** `acquire_complaint_lease`, `renew_complaint_lease`, `commit_complaint_processing`, `record_complaint_failure`, `add_task_dependency_transactional` (advisory lock + recursive CTE cycle prevention), `update_task_status_transactional`, `record_wicr_decision`, `resolve_wicr_review` (`FOR UPDATE` row lock), `prevent_wicr_event_mutation` (append-only audit trigger), `accept_dependency_recommendation`, `reject_dependency_recommendation`, `verify_civic_issue_resolution`, `get_related_civic_issues`.
- **Auth & Security Posture:**
  - Custom Express JWT auth (`authController.js`, `middleware/auth.js`) + Google OAuth (`OAuth2Client`) with forced `role: 'citizen'` on public registration and non-destructive startup admin check (`system@grievanceiq.com`).
  - Gate 1 permission hardening revokes `PUBLIC`, `anon`, and `authenticated` access on backend tables/views/RPCs and restricts access to `service_role`.
  - **Observed Risk in `backend/src/config/supabase.js`:** Still falls back to `SUPABASE_ANON_KEY` if `SUPABASE_SERVICE_ROLE_KEY` is missing (logs a warning rather than failing closed in production).
  - **Observed Auth Gap in `backend/src/routes/complaintRoutes.js`:** `POST /api/complaints/similarity` and `POST /api/complaints/relationship` are currently mounted without `protect` middleware.

---

## 4. Live Cloud Deployment & Resource Inventory

### 4.1 Live Endpoint Verification (Read-Only `GET` Probes, 2026-12-15)
- **Vercel Frontend (`https://grievanceiq-app.vercel.app`):** Returned `HTTP 200` (3,717 bytes HTML shell).
- **Render Cold Start Probe (`https://grievanceiq-gky1.onrender.com/api/health`):** Timed out on first 35s request due to Render free-tier spin-down.
- **Vercel `/api/health` Proxy Probe (38s later):** Returned `HTTP 200`:
  `database: "connected"`, `redis: "connected"`, `embedding: "ready"`, `embeddingProvider: "local"`, `mlSupervisor: "external"`, `mlInference: "unavailable"`, `relationshipModel: "unavailable"` (because `grievanceiq-ml` was still waking past `/api/health`'s 1,000ms probe timeout).
- **Warm Render Backend Probe (`https://grievanceiq-gky1.onrender.com/api/health`, 38s later):** Returned `HTTP 200`:
  `database: "connected"`, `redis: "connected"`, `embedding: "ready"`, `embeddingProvider: "local"`, `mlSupervisor: "external"`, `mlInference: "ready"`, `relationshipModel: "ready"`.

### 4.2 Infrastructure & Hardware Constraints
- **Cloud Architecture (`render.yaml` + Vercel + Supabase):**
  - `grievanceiq-backend` (Render free-tier Node web service)
  - `grievanceiq-ml` (Render free-tier Python web service)
  - `grievanceiq-redis` (Render free-tier Redis)
  - Vercel static SPA + `/api/*` rewrite
  - Supabase PostgreSQL 17
  - GitHub Actions keep-alive cron every 10 minutes (`.github/workflows/keep-alive.yml`)
- **Free-Tier Constraint:** Render free-tier web services typically run with 512 MB RAM and shared fractional CPU, and sleep after inactivity. Running heavy vision-language models or duplicate ML runtimes in `grievanceiq-backend` / `grievanceiq-ml` risks OOM crashes and cold-start timeouts. Phase 2 must benchmark exact RAM and latency budgets before selecting GrievanceIQ 2.0 models.
- **Local Development Hardware:** 11th Gen Intel Core i5-1135G7 (4 cores / 8 logical processors), 7.75 GB RAM (2.09 GB free at audit time), Node `v26.14.0`, Python `3.11.9` (`.venv`).

---

## 5. Audit of Current AI/ML Components & External Dependencies

### 5.1 External AI Inference Dependencies to Remove (Objective 1)
1. **Google Gemini (`@google/generative-ai`):**
   - `backend/src/services/aiService.js`: Primary `gemini-3.8-flash` + fallback `gemini-3.5-flash-lite`, 10-minute quota cooldown circuit breaker, 12s timeout, JSON extraction, and `FALLBACK_RESPONSE` (`category: 'Other'`, `priority: 'Medium'`, `severityScore: 5`, `safetyHazards: []`).
   - Call sites: `backend/src/workers/complaintWorker.js` (Stage 1), `backend/scripts/reconcile_legacy_complaints.js`, `backend/scripts/smoke_test_gemini.js`.
   - Packaging/config: `backend/package.json` (`@google/generative-ai`), `render.yaml`, `backend/.env.example`, `backend/tests/unit/aiService.test.js`, `complaintWorkerStages.test.js`, `workerLeaseAndIdempotency.test.js`.
2. **Hosted Hugging Face Router Inference:**
   - `backend/src/services/embeddingService.js` (`DEFAULT_HF_ROUTER_URL = https://router.huggingface.co/hf-inference/models/sentence-transformers/all-MiniLM-L6-v2/pipeline/feature-extraction`): Activated whenever `HF_TOKEN`, `HUGGINGFACE_API_KEY`, or `HF_API_KEY` is set, with local `@xenova/transformers` fallback. Must be removed so citizen text is never sent to external inference providers.

### 5.2 Existing Self-Hosted Models & Manifest Discrepancies
- Full verification details are recorded in [MODEL_INVENTORY.md](file:///v:/grievanceiq/grievanceiq/docs/MODEL_INVENTORY.md).
- **Key Audit Findings:**
  - `backend/ml/models/relationship_corrected_rf_10tree.joblib` actually contains a **150-tree** Random Forest (`n_estimators=150`, `max_depth=10`, `min_samples_leaf=2`, `max_features=0.5`, size 3,209,001 bytes), matching `relationship_model_manifest.json` (`93.3058%` test accuracy, `93.1288%` macro F1 on `2,420` test pairs). Its filename (`_10tree`) and `RELATIONSHIP_CORRECTED_MODEL_README.md` are stale.
  - The genuine **10-tree** experiment (`n_estimators=10`, `max_depth=None`, size 881,561 bytes) is preserved separately at `docs/evaluation/relationship_corrected_experiment/relationship_corrected_rf_10tree.joblib` (`93.3014%` accuracy, `89.9875%` macro F1 on `836` issue-ID-disjoint test pairs).
  - **Split-Leakage Audit on the 16k Split:** The 16,000-pair split (`11134 / 2446 / 2420`) used by the 150-tree model groups by `pair_group` (`0` overlap), **but has `issue_id` overlap across splits** (`1,254` train-val, `1,240` train-test, `1,046` val-test). In GrievanceIQ 2.0 (Phase 6), splits must enforce zero overlap on underlying incident / issue IDs and image groups.
  - **Platt Calibration Scope:** `relationship_calibration_manifest.json` calibrates only `Duplicate` and `Related` (`Similar` and `Independent` have no Platt parameters), and on the 16k test split the fitted Platt parameters slightly worsened Brier/ECE compared to raw RF probabilities (`Duplicate` ECE `0.01048 -> 0.02646`; `Related` ECE `0.00978 -> 0.02060`).
  - **Multilingual Gap:** Current `Xenova/all-MiniLM-L6-v2` is English-centric; multilingual embeddings (Hindi, Marathi, Hinglish, Roman-transliterated) are not yet supported and embedding versioning (`embedding_model_version`) is not yet stored in `complaints`.

### 5.3 Severity, Priority, Hazard & Recommendation Logic
- Currently **entirely dependent on Gemini** (`aiService.js`), except for citizen upvote escalation (`upvotes >= 5` elevates priority to `Critical` in `complaintController.js`), Civic Issue priority aggregation (`Critical > High > Medium > Low` in `civicIssueService.js`), and causal task prerequisite recommendations (`prerequisiteRecommendationService.js` using `civic_knowledge.json` + `routing_rules.json`).
- No self-hosted severity regressor, priority classifier, safety hazard detector, or deterministic recommendation engine exists yet.

### 5.4 Complaint Image Upload & Storage
- `backend/src/middleware/upload.js` uses Multer `diskStorage` into `backend/uploads/` (5 MB limit, `jpeg|jpg|png|webp`).
- `backend/src/controllers/complaintController.js` reads the uploaded file into memory, converts it to `data:${mimeType};base64,${imageBase64}`, deletes the temp file, and stores the full data URI directly in `complaints.image_base64` (no compression, no perceptual hashing, no image embeddings, no Supabase Storage bucket).

### 5.5 Graph, Routing & Human-in-the-Loop Algorithms (To Preserve)
- **WICR (`wicrService.js`, `calibrationService.js`, `reviewQueueService.js`):** Expected loss minimization (`false_lock=10.0`, `missed_link=5.0`, `review=1.0`, `tolerance=0.05`), requiring calibrated probabilities and routing near-ties/uncalibrated pairs to `v_pending_wicr_reviews`.
- **DFS Grouping (`complaintGraphService.js`):** Connected components over strictly `Duplicate` edges only (FR05).
- **Multi-Department Routing (`routingService.js`, `departmentResolver.js`):** Deterministic mapping from 9 ML labels / categories to 7 municipal departments, idempotent workstream & task generation.
- **DAG & Kahn's Topological Sort (`taskDependencyService.js`):** Cycle detection (`detectCycleInEdges` + PostgreSQL advisory-locked recursive CTE) and deterministic staged execution ordering (`Priority -> created_at -> id`).
- **Prerequisite Recommendations (`prerequisiteRecommendationService.js`):** Causal graph (`can_cause`) + template precedence stored as `PENDING` for human approval.

---

## 6. Baseline Test Results (Executed 2026-12-15)

| Suite | Command | Outcome | Notes / Limitations |
| :--- | :--- | :--- | :--- |
| **Backend Unit (Jest)** | `cd backend && npm.cmd run test:unit` | **PASS** (26/26 suites, 257/257 tests, 91.66s) | Uses mocked `ioredis`, `bullmq`, `Gemini`, and mocked `@xenova/transformers` extractor (`NODE_ENV=test`). |
| **Backend Integration (PGlite)** | `cd backend && node --experimental-vm-modules node_modules/jest/bin/jest.js --config jest.integration.config.js --runInBand --forceExit --runTestsByPath tests/integration/dataApiPermissions.test.js tests/integration/migration.test.js` | **PASS** (2/2 suites, 17/17 tests, 39.19s) | Runs against embedded PGlite PostgreSQL, not live cloud Supabase. |
| **Backend Integration (WICR/Worker)** | `cd backend && node --experimental-vm-modules node_modules/jest/bin/jest.js --config jest.integration.config.js --runInBand --forceExit --runTestsByPath tests/integration/wicrQueuePermissionsAndSchema.test.js tests/integration/worker.test.js` | **PASS** (2/2 suites, 14/14 tests, 5.74s) | Live cloud suites (`supabase.test.js`, `livePostgrestSecurity.test.js`, `true_e2e.test.js`) not executed in Phase 1 to avoid mutating production data. |
| **Real MiniLM Smoke Test** | `cd backend && $env:USE_REAL_MODEL='true'; node scripts/test_real_embedding.js` | **PASS** | Real `Xenova/all-MiniLM-L6-v2` ONNX inference: Similar=`0.8307`, Unrelated=`0.1128` (`Δ=0.7179`). |
| **Python ML Contract (PyTest)** | `cd backend/ml && ..\.venv\Scripts\python.exe -m pytest tests/test_inference.py -v` | **PASS** (8/8 tests, 2.60s) | Covers `/health`, `/predict`, `/predict/batch`, `/predict-relationship`, Platt calibration, and `ML_SERVICE_SECRET` auth. |
| **Frontend Build** | `cd frontend && npm.cmd run build` | **PASS** (2.43s) | `tsc && vite build` produced `dist/` (`831.23 kB` main bundle + PWA service worker). |
| **Frontend E2E (Playwright)** | `cd frontend && npm.cmd run test:e2e` | **PASS** (17/17 tests, 42.8s) | Chromium against Vite dev server using mocked API fixtures (`frontend/e2e/fixtures/mockData.js`). |
| **150-Tree RF Re-verification** | Python verification against `relationship_training_features_16000.csv` & `relationship_split_indices.npz` | **VERIFIED** | Reproduced exact `93.3058%` accuracy and `93.1288%` macro F1 on `2,420` test pairs. |
| **10-Tree RF Re-verification** | Python verification against `relationship_corrected_arrays.npz` | **VERIFIED** | Reproduced `93.3014%` accuracy and `89.9875%` macro F1 on `836` test pairs. |
