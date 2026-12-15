# GrievanceIQ 2.0 — Final Architecture Specification

**Status:** Active Evolution Architecture (Phase 3 Self-Hosted Triage & Security Hardening **Implemented**; Phases 4–8 Pending)  
**Infrastructure:** Existing Vercel (Frontend) + Render (`grievanceiq-backend`, `grievanceiq-ml`, `grievanceiq-redis`) + Supabase PostgreSQL 17.

---

## 1. Selected System Topology (Architecture C)

```text
Citizen / Admin Browser (Vercel React 19 SPA + Leaflet + Recharts)
        │  HTTPS (/api/* rewrite)
        ▼
Node.js Express Backend (`grievanceiq-backend`, ~112 MB RSS)
  ├── Auth (JWT + Google OAuth), RBAC, Rate Limiting, Input & Magic-Byte Validation
  ├── Image Preprocessing (`sharp`): Decode -> Magic-byte verify -> Resize 640px WebP (q75)
  ├── Perceptual Hashing (`sharp`): 64-bit pHash (DCT) + 64-bit dHash (~20 ms, +5 MB RAM)
  ├── Graph & Workflow Engines (Preserved): WICR Gate, DFS Duplicate Grouping,
  │   Deterministic Routing, Causal KG, DAG + Kahn's Topological Sort
  └── BullMQ (`grievanceiq-redis`) / Bounded Sequential In-Memory Fallback (concurrency=1)
        │  HTTP POST (Bearer ML_SERVICE_SECRET)
        ▼
Python ML Inference Service (`grievanceiq-ml`, 322 MB steady / 389.55 MB peak RSS)
  ├── SentencePiece C++ mmap (`sentencepiece.bpe.model`, 5 MB)
  ├── Multilingual Text Encoder: `Xenova/multilingual-e5-small` (quantized int8 ONNX, 384-d)
  ├── Vision Encoder: `EfficientNet-Lite0` (ONNX, 17.7 MB) + penultimate/feature head
  ├── 9x Multi-Label Logistic Regression + Self-Hosted Severity/Priority/Hazard Models
  ├── Multimodal Relationship Random Forest + Calibrated Posterior Probabilities
  └── Custom Authenticity & Abuse Risk Scorer + Deterministic Recommendation Engine
        │
        ▼
Supabase PostgreSQL 17 (Service-Role Only, Gate 1 Hardened, Versioned Embeddings & Hashes)
```

---

## 2. Why Architecture C Succeeds Within Free-Tier Constraints

1. **Eliminates Duplicate ML Runtimes:** Removing `@xenova/transformers` and `onnxruntime-node` from `grievanceiq-backend` drops Node RSS from `270 MB` (or `720 MB` with multilingual E5) down to **`~112 MB`**, leaving ample headroom for Express, BullMQ, and Multer/`sharp` image buffers.
2. **Fixes the 250 MB Tokenizer Bottleneck (Local Windows Projection):** Replacing `tokenizers.Tokenizer.from_file(tokenizer.json)` (`+250 MB` RAM) with `sentencepiece` C++ binary mmap (`+35 MB` RAM) plus single-threaded `onnxruntime` (`intra_op_num_threads=1`, `enable_cpu_mem_arena=False`) kept our **local Windows** Python ML benchmark stack at **`322.13 MB` steady / `389.55 MB` peak**. Note that **actual Render Linux 512 MB cgroup feasibility remains unverified** until tested inside a memory-capped Linux container/instance, so sequential/lazy unloading remains our fallback lever.
3. **Protects Supabase 500 MB Storage:** Server-side `sharp` WebP compression (`640px`, q75) shrinks images by **~12.4x** (observed `1.69 MB/image` raw base64 → `~44–80 KB`), preventing free-tier database exhaustion.
4. **Bounded Concurrency & Caching:** BullMQ worker concurrency = `1` (or sequential in-memory fallback when Redis is asleep), combined with DB-cached text embeddings (`embedding_model_version`), image embeddings (`image_model_version`), and perceptual hashes (`phash`, `dhash`), prevents memory spikes and duplicate model calls.
5. **Cold-Start Mitigation:** Note that two Render free web services share 750 free workspace hours/month; Phase 9 deployment notes should evaluate keeping keep-alive schedules aligned or optionally colocating if 750h limits are approached.

---

## 3. Research Methodology Corrections (Task 6)

Phase 1 and Phase 2 audits uncovered critical ML methodology defects that **must** be enforced starting in Phases 4–6:

1. **Eliminate Issue-ID Overlap Across Splits:**
   - The current 150-tree RF split (`11,134 / 2,446 / 2,420`) grouped by `canonical_issue_pair` (`0` `pair_group` overlap) but leaked `issue_id`s across train/val/test (`1,254` train-val, `1,240` train-test, `1,046` val-test).
   - **Correction:** All Phase 4–6 dataset splits will use **connected-component grouping over `(issue_id, image_group_id)`** (`GroupKFold` / disjoint connected components) guaranteeing **zero** complaint, incident, or image-group leakage between train, validation, and test splits.
2. **Fix Stale Filenames, Paths & Reproducibility Metadata:**
   - Preserve both historical baselines untouched (`docs/evaluation/relationship_corrected_experiment/relationship_corrected_rf_10tree.joblib` [10-tree] and a clearly labeled archive of the 150-tree baseline).
   - New GrievanceIQ 2.0 models will use explicit semantic versioned names (e.g., `multilabel_e5_v2.joblib`, `relationship_multimodal_rf_v2.joblib`) with SHA-256 checksums, exact training dataset paths (`training_data/grievanceiq/...`), and fixed RNG seeds recorded in manifests.
3. **Fix Probability Calibration:**
   - Current Platt scaling only covers `Duplicate` and `Related` and slightly degraded ECE/Brier on the 16k split (`Duplicate` ECE `0.01048 -> 0.02646`).
   - **Correction:** Evaluate raw RF probabilities vs. **Temperature Scaling**, **Isotonic Regression**, and **Platt Scaling** on the leakage-free validation split for **all 4 relationship classes**, selecting the calibrator only if it demonstrably improves validation Brier score, log-loss, and ECE.
4. **Embedding Versioning & Backward-Compatible Migrations:**
   - Never compute cosine similarity between `all-MiniLM-L6-v2` (v1) and `multilingual-e5-small` (v2) vectors even though both are 384-d.
   - Add nullable columns (`embedding_model_version`, `image_embedding`, `image_model_version`, `image_phash`, `image_dhash`, `authenticity_score`, `authenticity_flags`) via additive migrations with rollback scripts; similarity/duplicate candidate queries must filter `WHERE embedding_model_version = <active_version>`.

---

## 4. Security Corrections Implemented & Pending Approval (Task 7)

### Implemented on `feature/grievanceiq-2-0`
- **Authenticated & Rate-Limited ML Utility Routes ([complaintRoutes.js](file:///v:/grievanceiq/grievanceiq/backend/src/routes/complaintRoutes.js), [validate.js](file:///v:/grievanceiq/grievanceiq/backend/src/middleware/validate.js)):** Added `protect`, `mlInferenceLimiter` (30 req / 15 min), and Zod payload validation to `POST /api/complaints/similarity` and `POST /api/complaints/relationship`, while preserving public `GET /api/complaints/public`, `/:id`, and `/:id/similar`.
- **Fail-Closed Supabase Privilege Check ([supabase.js](file:///v:/grievanceiq/grievanceiq/backend/src/config/supabase.js), [app.js](file:///v:/grievanceiq/grievanceiq/backend/src/app.js)):** `resolveSupabaseConfig()` refuses `SUPABASE_ANON_KEY` fallback in `NODE_ENV=production`.
- **Image Upload Hardening ([upload.js](file:///v:/grievanceiq/grievanceiq/backend/src/middleware/upload.js)):** Anchored extension/MIME checks + `detectImageSignature()` magic-byte verification (JPEG/PNG/WebP) + clean HTTP 400/413 error handling.
- **Git Hygiene ([.gitignore](file:///v:/grievanceiq/grievanceiq/.gitignore), [frontend/.gitignore](file:///v:/grievanceiq/grievanceiq/frontend/.gitignore)):** Excluded `dump.rdb`, `*.log`, `benchmarks/.cache/`, and `benchmarks/.venv/` without deleting local files.

### Pending Production Approval
- Confirm `SUPABASE_SERVICE_ROLE_KEY` is configured on Render before deploying the fail-closed `supabase.js` guard (checked: `render.yaml` declares it with `sync: false`, and live `/api/health` currently connects).
- No live database permissions, credentials, or production deployments were altered in Phase 2.
