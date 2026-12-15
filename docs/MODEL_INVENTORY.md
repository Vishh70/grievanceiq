# GrievanceIQ — Model, Dataset & Algorithm Inventory

**Last Verified:** 2026-12-15 (Baseline Commit `a04cea5`, Branch `feature/grievanceiq-2-0`)

---

## 1. Active Production & Evaluation Models

### 1.1 Model A — Sentence Embedding Model (`all-MiniLM-L6-v2`)
- **Provider / Runtime:** `@xenova/transformers` (`2.17.2`) + `onnxruntime-node` (`1.14.0`) inside `backend/src/services/embeddingService.js` (with optional Hugging Face Router HTTP call when `HF_TOKEN` / `HUGGINGFACE_API_KEY` / `HF_API_KEY` is set — **to be removed in Phase 3**).
- **Model ID:** `Xenova/all-MiniLM-L6-v2` (mean pooling, L2-normalized).
- **Output Dimension:** `384` (`float8[]` in PostgreSQL `complaints.embedding_vector`).
- **Smoke Test Verification:** Verified locally (`USE_REAL_MODEL=true node scripts/test_real_embedding.js`): similar pair cosine `0.8307` vs unrelated pair `0.1128`.
- **Known Limitations:** English-only pretraining; no `embedding_model_version` column currently stored alongside `embedding_vector` in `complaints`.

### 1.2 Model B — Multi-Label Civic Issue Classifier (`multilabel_classifier.joblib`)
- **Artifact:** `backend/ml/models/multilabel_classifier.joblib` (31,445 bytes; SHA-256: `c8001c1da4f2d237fbca06238df766b5a245a105663e050bf6c7e9372a73f990`).
- **Architecture:** Python `dict` of 9 independent binary `sklearn.linear_model.LogisticRegression` estimators (`solver="liblinear"`, `max_iter=3000`, `class_weight="balanced"`, `random_state=42`), input dimension `384` (MiniLM embedding).
- **Labels & Per-Label Thresholds (`backend/ml/models/issue_labels.json`, `multilabel_thresholds.csv`):**
  1. `road_damage_flag` (`0.59`, val F1 `1.000`)
  2. `roadside_flooding_flag` (`0.61`, val F1 `0.973`)
  3. `water_leakage_flag` (`0.51`, val F1 `0.991`)
  4. `electric_pole_flag` (`0.58`, val F1 `1.000`)
  5. `streetlight_flag` (`0.58`, val F1 `1.000`)
  6. `traffic_signal_flag` (`0.60`, val F1 `0.997`)
  7. `garbage_flag` (`0.65`, val F1 `0.980`)
  8. `tree_hazard_flag` (`0.43`, val F1 `1.000`)
  9. `drainage_flag` (`0.66`, val F1 `0.997`)
- **Fallback Rule (`grievanceiq_inference.py`):** If 0 labels cross threshold, selects `argmax` probability label and flags `fallback_used: true`, `requires_review: true`.
- **Recorded Metrics (`docs/evaluation/model_artifacts/multilabel_evaluation_metrics.json`):** Synthetic 6,000-record dataset (`4,196` train / `904` val / `900` test, grouped by `issue_id`): Test Micro F1 `0.9853`, Macro F1 `0.9850`, Hamming Loss `0.0056`, Exact Match `0.9500`.

### 1.3 Model C (Active) — Relationship Classifier (150-Tree Random Forest)
- **Artifact:** `backend/ml/models/relationship_corrected_rf_10tree.joblib` (3,209,001 bytes; SHA-256: `acd60fe1615bf8040db995cc18b15adf094f190a64378308c283155c5e179ae7`).
- **Important Audit Note:** Despite the legacy `_10tree` filename and outdated `RELATIONSHIP_CORRECTED_MODEL_README.md`, direct inspection of the `.joblib` object confirms:
  - **Estimator:** `sklearn.ensemble.RandomForestClassifier`
  - **Trees (`n_estimators`):** `150`
  - **Hyperparameters:** `max_depth=10`, `min_samples_leaf=2`, `max_features=0.5`, `random_state=42`
  - **Input Features (`20`):** `semantic_similarity`, `location_score`, `temporal_score`, `duplicate_score`, `duplicate_flag`, `same_category`, 7 multi-hot `category_a_*`, 7 multi-hot `category_b_*`.
  - **Classes (`[0, 1, 2, 3]`):** `Duplicate`, `Similar`, `Related`, `Independent`.
- **Dataset & Split (`backend/ml/models/relationship_model_manifest.json`, `training_data/grievanceiq/relationship/relationship_split_indices.npz`):**
  - `16,000` synthetic pairs (`11,134` train / `2,446` val / `2,420` test) grouped by `canonical_issue_pair` (`pair_group` overlap = `0`).
  - **Leakage Caveat Verified:** `issue_id` overlap across splits is non-zero (`1,254` train-val, `1,240` train-test, `1,046` val-test).
- **Independently Verified Test Metrics (`N = 2,420`):**
  - **Accuracy:** `0.933058` (`93.3058%`)
  - **Macro Precision:** `0.930956` (`93.0956%`)
  - **Macro Recall:** `0.935165` (`93.5165%`)
  - **Macro F1:** `0.931288` (`93.1288%`)
  - **Per-Class (`Duplicate / Similar / Related / Independent`):**
    - `Duplicate` (support 648): P `0.9421`, R `0.8534`, F1 `0.8955`
    - `Similar` (support 526): P `0.9813`, R `0.9962`, F1 `0.9887`
    - `Related` (support 508): P `0.8075`, R `0.9331`, F1 `0.8658`
    - `Independent` (support 738): P `0.9930`, R `0.9580`, F1 `0.9752`
  - **Confusion Matrix (`rows=true, cols=pred`):**
    `[[553, 10, 85, 0], [2, 524, 0, 0], [29, 0, 474, 5], [3, 0, 28, 707]]`

### 1.4 Model C-Legacy-Exp — Preserved 10-Tree Issue-ID-Disjoint Experiment
- **Artifact:** `docs/evaluation/relationship_corrected_experiment/relationship_corrected_rf_10tree.joblib` (881,561 bytes; SHA-256: `e9892a0a53c855f760e354f60c0a83daf15edbb3296b28bb426d4371c12a59e0`).
- **Configuration:** `RandomForestClassifier(n_estimators=10, max_depth=None, min_samples_leaf=1, max_features=0.5, random_state=42)`, 20 features.
- **Dataset & Split (`relationship_corrected_arrays.npz`, `relationship_corrected_split_info.json`):** `10,555` usable pairs (`8,818` train / `901` val / `836` test; `5,445` cross-split pairs excluded) with `0` `issue_id` overlap across splits.
- **Independently Verified Test Metrics (`N = 836`):** Accuracy `0.933014`, Macro Precision `0.868586`, Macro Recall `0.947636`, Macro F1 `0.899875`.
- **Preservation Policy:** Retained untouched as a historical baseline experiment.

### 1.5 Model C-Legacy-Node — Archived Node.js Random Forest
- **Artifact:** `backend/models_legacy_archived/relationship/model.json` & `metadata.json` (`nEstimators=30`, `maxFeatures=0.5`, `seed=42`).
- **Status:** Historical/archived; NOT loaded at runtime. Reported `92.07%` accuracy on the 16k split (`N=2,420`).

### 1.6 Relationship Probability Calibration (`relationship_calibrator.joblib`)
- **Artifacts:** `backend/ml/models/relationship_calibrator.joblib` (1,193 bytes; SHA-256: `a450c2223423296b409544d15227c17865ab6349000840b6c1aeec8e26355188`) and `relationship_calibration_manifest.json`.
- **Method:** Univariate Logistic Regression (Platt Scaling) fitted for `Duplicate` (`coef=8.0167`, `intercept=-3.9626`) and `Related` (`coef=7.7440`, `intercept=-4.4298`) on `2,446` val / `2,420` test pairs.
- **Limitation:** `Similar` and `Independent` have no calibrator; Platt scaling on the 16k split slightly increased ECE (`Duplicate`: `0.01048 -> 0.02646`; `Related`: `0.00978 -> 0.02060`). Also `backend/ml/calibrate_relationship.py` currently points to `backend/data/relationship_features.json` (3,000 rows), not the 16,000-pair CSV.

### 1.7 External Generative Triage (Removed in Phase 3)
- **Previous Service:** `@google/generative-ai` (`gemini-3.8-flash` / `gemini-3.5-flash-lite`) and Hugging Face Router HTTP inference in `embeddingService.js`.
- **Current Status:** **Permanently removed** (`@google/generative-ai` uninstalled; zero external inference calls permitted). Replaced by self-hosted models `1.8` & `1.9` below while keeping `Xenova/all-MiniLM-L6-v2` local ONNX (`AFDB6F1A...`) active for Phase 3 compatibility.

### 1.8 Model D (Active, Phase 3) — Self-Hosted Severity & Priority (`severity_hybrid_ordinal_lr_v1`)
- **Artifact:** `backend/ml/models/severity_model_v1.joblib` (`41,599` bytes; SHA-256: `1EA47692275E592A15488B1C5D26CC5051B6C0996AE9DE89B0FB28AD45E0ED47`).
- **Architecture:** `0.5` × Ordinal Cumulative-Link Logistic Regression (`s >= 2..10`) + `0.5` × Balanced 4-Class Priority Logistic Regression expectation over `398-d` features (`384-d` MiniLM + `14` structured guardrail/cue features).
- **Test Metrics (`N = 261`, `issue_id`-disjoint synthetic + challenge set):** Guardrailed MAE `0.3410`, RMSE `0.7350`, Priority Accuracy `87.74%`, Macro F1 `0.8494`, Critical Recall `91.18%`, Severe Underestimation `1.61%`. See [SEVERITY_MODEL_CARD.md](file:///v:/grievanceiq/grievanceiq/docs/SEVERITY_MODEL_CARD.md).

### 1.9 Model E (Active, Phase 3) — Multi-Label Safety Hazard Detector (`hazard_logreg_v1`)
- **Artifact:** `backend/ml/models/hazard_classifier_v1.joblib` (`29,129` bytes; SHA-256: `593FAD2D5B7AC7B46D8A717446B4A3CDA6A47DE67B4EBFED7A195EB64126C765`).
- **Architecture:** 9 independent binary `LogisticRegression(class_weight="balanced")` classifiers over `398-d` features + negation/resolved/ambiguity guardrails.
- **Test Metrics (`N = 261`, `issue_id`-disjoint):** Macro F1 `0.9565`, Micro F1 `0.9630`. See [HAZARD_MODEL_CARD.md](file:///v:/grievanceiq/grievanceiq/docs/HAZARD_MODEL_CARD.md).

---

## 2. Deterministic Algorithms & Domain Knowledge Bases (Preserved)

| Component | Implementation | Data / Config Source | Purpose |
| :--- | :--- | :--- | :--- |
| **Duplicate Scoring** | `backend/src/services/duplicateDetectionService.js` | `DUPLICATE_CONFIG` (`0.50*semantic + 0.30*loc + 0.20*temp`, thresholds `>=0.80` score, `>=0.75` semantic, `<=500m`, `<=48h`) | Heuristic spatial-temporal-semantic duplicate candidate ranking |
| **WICR Decision Engine** | `backend/src/services/wicrService.js` | `false_lock=10.0`, `missed_link=5.0`, `review=1.0`, `tolerance=0.05` | Expected-loss minimization & conservative `REVIEW` routing |
| **DFS Incident Grouping** | `backend/src/services/complaintGraphService.js` | Verified `Duplicate` edges only | Connected-component Civic Issue identity formation |
| **Department Routing** | `backend/src/services/routingService.js`, `utils/departmentResolver.js` | `backend/data/routing_rules.json` | Maps 9 issue types to 7 departments + idempotent task templates |
| **Causal Knowledge Graph** | `backend/src/services/knowledgeGraphService.js` | `backend/data/civic_knowledge.json` | 9 directed `can_cause` domain edges |
| **DAG & Kahn's Sort** | `backend/src/services/taskDependencyService.js` | `task_dependencies`, PostgreSQL advisory lock + CTE | Cycle prevention & priority-tie-broken topological execution stages |
| **Prerequisite Engine** | `backend/src/services/prerequisiteRecommendationService.js` | `civic_knowledge.json`, `routing_rules.json` | Generates `PENDING` cross/intra-issue dependency recommendations |

---

## 3. Training & Evaluation Datasets in Repository

| File | Rows / Shape | Purpose & Limitations |
| :--- | :--- | :--- |
| `training_data/grievanceiq/grievanceiq_complaints_multilabel_6000.csv` | 6,000 synthetic complaints | Multi-label training data (`issue_types`, 9 `*_flag` columns, urgency, dept). Synthetic only. |
| `backend/ml/training_data/grievanceiq/reproducibility/complaints_6000_embeddings.npy` | `(6000, 384)` float32 | Precomputed MiniLM embeddings for the 6,000 complaints. |
| `training_data/grievanceiq/grievanceiq_relationship_pairs_16000.csv` | 16,000 synthetic pairs | Balanced: 4,000 Duplicate, 3,500 Similar, 3,500 Related, 5,000 Independent. |
| `backend/ml/training_data/grievanceiq/reproducibility/relationship_training_features_16000.csv` | 16,000 × 42 cols | 20 extracted features + metadata + `pair_group`. |
| `training_data/grievanceiq/relationship/relationship_split_indices.npz` | `11,134 / 2,446 / 2,420` | `pair_group` split indices for 150-tree RF. |
| `docs/evaluation/relationship_corrected_experiment/relationship_corrected_arrays.npz` | `8,818 / 901 / 836` | Issue-ID-disjoint split arrays for 10-tree experiment. |
| `backend/data/relationship_features.json` | 3,000 pairs | Older 3k subset used by `train_relationship.py` & `calibrate_relationship.py`. |
| `backend/data/real_complaint_pairs.json` | 30 pairs | Hand-crafted evaluation pairs used by `run_research_evaluation.js`. |
| `backend/data/evaluation_cases.json` | 3 groups | Deterministic verification cases. |
| `benchmarks/fixtures/multilingual_civic_benchmark.json` | 56 items + 6 hard negs | Phase 2 synthetic cross-lingual fixture (`en`, `hi`, `mr`, `hinglish`, `mr_en`, `hi_roman`, `mr_roman`). |
| `benchmarks/fixtures/generate_civic_images.js` | 40 generated images (8×5) | Phase 2 deterministic synthetic SVG/JPEG/WebP civic scene generator (`pHash`/`dHash` & vision encoder benchmarks). |
| `backend/ml/training_data/grievanceiq/severity_hazard_dataset_v1.csv` | `1,692` rows (`1,176 / 255 / 261`) | Phase 3 `issue_id`-disjoint rubric-annotated 6k subset (`1,500`) + curated challenge synthetic cases (`192`), paired with real `384-d` MiniLM vectors. |

---

## 4. Phase 2 Shortlisted Models (Pending Training / Integration in Phases 4–6)

| Candidate | Status | Measured Specs | Notes |
| :--- | :--- | :--- | :--- |
| `Xenova/multilingual-e5-small` (quantized int8 ONNX + `sentencepiece.bpe.model`) | **Selected for Phase 4** | 384-d, `117.67 MB`, `9.82 ms` avg, `1.0000` Recall@1, `305.8 MB` steady (`389.55 MB` combined peak) | Requires `"query: "` / `"passage: "` prefixes; downstream classifiers must be retrained cleanly with `embedding_model_version`. |
| `onnxmodelzoo/efficientnet_lite0_Opset16` | **Selected for Phase 5** | `17.70 MB` ONNX, `23.03 ms` avg, `97.47 MB` standalone peak (`+44.8 MB`), `0.3087` visual margin | Used with civic-space alignment probe; never cosine-compared directly against text vectors. |
| `dHash` / `pHash` (`sharp` 64-bit) | **Selected for Phase 5** | `0 MB` weights, `~20 ms`, `+4.78 MB` RSS, `1.75/64` bits `pHash` on q30 WebP | Detects exact/near-duplicate image reuse; paired with `EfficientNet-Lite0` for cropped variants. |
| `Xenova/clip-vit-base-patch32` | **Rejected (RAM)** | `146.5 MB`, `569.84 MB` warm Peak RSS (`vision+text`), `125.78 ms` avg | Exceeds 512 MB Render free-tier memory limit. |
| `Xenova/paraphrase-multilingual-MiniLM-L12-v2` | **Rejected (Quality/RAM)** | `129.1 MB`, `0.8542` Recall@1, `706.28 MB` Node / `518.0 MB` Python `tokenizers` Peak RSS | Outperformed by `multilingual-e5-small` on Marathi and Roman-transliterated retrieval. |
