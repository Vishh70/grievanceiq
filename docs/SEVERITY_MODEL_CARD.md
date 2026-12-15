# Model Card — Self-Hosted Severity & Priority Model (`severity_hybrid_ordinal_lr_v1`)

**Artifact:** [severity_model_v1.joblib](file:///v:/grievanceiq/grievanceiq/backend/ml/models/severity_model_v1.joblib) (`41,599` bytes / `40.62 KB`)  
**SHA-256:** `1EA47692275E592A15488B1C5D26CC5051B6C0996AE9DE89B0FB28AD45E0ED47`  
**Manifest:** [triage_model_manifest_v1.json](file:///v:/grievanceiq/grievanceiq/backend/ml/models/triage_model_manifest_v1.json)  
**Training Script:** [train_severity_and_hazard.py](file:///v:/grievanceiq/grievanceiq/backend/ml/train_severity_and_hazard.py)  
**Dataset Script:** [prepare_severity_hazard_dataset.py](file:///v:/grievanceiq/grievanceiq/backend/ml/prepare_severity_hazard_dataset.py)

---

## 1. Model Purpose & Architecture

Predicts citizen complaint **severity score (`1–10`)** and **priority class** without external generative APIs:
- `1–3`: `Low`
- `4–5`: `Medium`
- `6–7`: `High`
- `8–10`: `Critical`

**Architecture (`ordinal_multinomial_hybrid`):**
Combines (`0.5 / 0.5` blend selected on held-out validation `Critical Recall` & `MAE`):
1. **Ordinal Cumulative-Link Logistic Regression (`s >= 2 .. 10`):** `9` binary `LogisticRegression(C=3.0, solver="liblinear")` heads yielding expected score $1 + \sum_{k=2}^{10} P(S \ge k)$.
2. **Balanced 4-Class Priority Logistic Regression (`Low / Medium / High / Critical`):** `LogisticRegression(C=3.0, class_weight="balanced")` yielding calibrated priority probabilities and expected score $\sum_c P(c) \cdot \mu_c$ ($\mu = [2.2, 4.5, 6.5, 9.0]$).

**Input Features (`398-d`):**
- `384-d` L2-normalized `Xenova/all-MiniLM-L6-v2` semantic embedding (`minilm-l6-v2-v1`).
- `14` deterministic linguistic/safety features from [triage_features.py](file:///v:/grievanceiq/grievanceiq/backend/ml/inference/triage_features.py): `9` clause-aware hazard cue indicators, `negation_cue_count`, `resolved_historical_flag`, `ambiguity_short_flag`, `urgency_amplifier_count`, and normalized word length.

---

## 2. Severity Annotation Rubric

1. **Immediate Danger to Life / Critical Infrastructure (`8–10`, Critical):** Live/sparking electrical wires, active fire/flames/smoke, unstable tilting electric poles, exposed open manholes/sinkholes, sewage contaminating drinking water, signal failure causing collision/near-miss, chest/waist-deep flooding stalling traffic.
2. **High Safety / Service Disruption (`6–7`, High):** Burst potable water mains eroding roads, foul/murky tap water, dark multi-block street stretches, deep sharp potholes, fallen limbs blocking traffic lanes.
3. **Moderate Localized Infrastructure Issue (`4–5`, Medium):** Flickering lamps, uncollected garbage bags, slow joint leaks, minor silt accumulation, ambiguous underspecified complaints (`requiresReview = True`, provisional medium).
4. **Routine / Resolved Low Impact (`1–3`, Low):** Routine leaf sweeping, faded markings, single dim lamp, explicitly **resolved/historical** issues (`<= 2`), or complaints whose alarming hazard terms are explicitly **negated** (`"no exposed wires, no sparking"`).

---

## 3. Dataset Provenance & Leak-Free Splits

Dataset: `backend/ml/training_data/grievanceiq/severity_hazard_dataset_v1.csv` (`1,692` rows, `384-d` real `Xenova/all-MiniLM-L6-v2` embeddings).

- **`rule_rubric_on_synthetic_6000` (`1,500` rows):** 1 complaint per unique `issue_id` sampled from `grievanceiq_complaints_multilabel_6000.csv`. *Audit finding:* raw `urgency` in the 6,000 CSV contained synthetic random noise (`"water pipe appears to have burst"` labeled `Low`), achieving only `0.427` Macro F1 without rubric relabeling; therefore the rubric relabeled severity consistently while preserving `csv_original_urgency`.
- **`curated_edge_synthetic` (`192` rows):** Author-curated synthetic challenge cases covering rare emergencies (`fire_risk`, `water_contamination`), negated hazards, already-resolved reports, multi-hazard emergencies, and vague/ambiguous inputs.
- **Disjoint Splits:** `train = 1,176` (`1,101` unique `issue_id`s), `val = 255` (`237` unique `issue_id`s), `test = 261` (`237` unique `issue_id`s). **Zero** `issue_id` overlap across splits and **zero** overlap with Phase 2 fixture (`multilingual_civic_benchmark.json`).

> [!IMPORTANT]
> Evaluation metrics reflect performance on rubric-annotated synthetic data and curated challenge scenarios, **not** human-annotated real citizen logs.

---

## 4. Quantitative Test Results (`N = 261`)

| Candidate Model | Test MAE | Test RMSE | Priority Acc | Priority Macro F1 | Critical Recall | Severe Underestimation Rate |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| `ridge_regression` | `0.5977` | `0.8797` | `0.7701` | `0.6494` | `0.3529` | `0.0161` |
| `bounded_random_forest` (`60` trees, `depth=8`) | `0.3678` | `0.8212` | `0.8851` | `0.8357` | `0.7059` | `0.0484` |
| `ordinal_logistic_regression` | **`0.2567`** | **`0.6638`** | `0.8774` | `0.8277` | `0.7647` | **`0.0161`** |
| `multinomial_logreg` (`balanced`) | `0.5057` | `0.8351` | **`0.9004`** | **`0.8676`** | **`0.9118`** | **`0.0161`** |
| **`ordinal_multinomial_hybrid` (Selected, pre-guardrail)** | `0.3027` | `0.6809` | `0.8966` | `0.8609` | **`0.9118`** | **`0.0161`** |
| **`ordinal_multinomial_hybrid` + Guardrails (Deployed)** | `0.3410` | `0.7350` | `0.8774` | `0.8494` | **`0.9118`** | **`0.0161`** |

**Deployed Guardrailed Test Confusion Matrix (`rows = Low, Medium, High, Critical`):**
`[[109, 12, 0, 0], [2, 68, 8, 0], [0, 4, 21, 3], [0, 1, 2, 31]]` (`31 / 34` Critical recalled; `0` Critical misclassified as `Low`).

**Challenge Slice Verification (`test_count`):**
- `resolved` (`10` cases): `0` false High/Critical predictions.
- `negated` (`6` cases): `0` false High/Critical predictions.
- `ambiguous` (`2` cases): `0` false High/Critical predictions (`provisionalRuleFallback: true`, `requiresReview: true`).

---

## 5. Limitations & Guardrail Behavior

- **Text-Only in Phase 3:** `imageAnalyzed` is explicitly `false`; visual hazards will be integrated in Phase 5.
- **English-Centric Space in Phase 3:** Uses `Xenova/all-MiniLM-L6-v2`; Phase 4 migrates to `multilingual-e5-small` and retrains this model.
- **Never Auto-Suppresses Critical Risk:** Low probability confidence (`top_p < 0.55` or `margin < 0.15`) flags `requiresReview: true` for human verification rather than downgrading urgent safety cues.
