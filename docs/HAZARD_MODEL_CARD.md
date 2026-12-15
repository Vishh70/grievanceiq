# Model Card — Multi-Label Safety Hazard Detector (`hazard_logreg_v1`)

**Artifact:** [hazard_classifier_v1.joblib](file:///v:/grievanceiq/grievanceiq/backend/ml/models/hazard_classifier_v1.joblib) (`29,129` bytes / `28.45 KB`)  
**SHA-256:** `593FAD2D5B7AC7B46D8A717446B4A3CDA6A47DE67B4EBFED7A195EB64126C765`  
**Training Script:** [train_severity_and_hazard.py](file:///v:/grievanceiq/grievanceiq/backend/ml/train_severity_and_hazard.py)  
**Shared Feature & Guardrail Module:** [triage_features.py](file:///v:/grievanceiq/grievanceiq/backend/ml/inference/triage_features.py)

---

## 1. Architecture & Hazard Taxonomy

`hazard_logreg_v1` consists of **9 independent binary `LogisticRegression(C=3.0, solver="liblinear", class_weight="balanced")` estimators** operating over `398-d` features (`384-d` MiniLM embedding + `14` structured clause/negation/resolved/ambiguity features), paired with validation-tuned per-hazard thresholds and safety guardrails.

| Internal Hazard Key | Display Label | Tuned Threshold (Val) |
| :--- | :--- | :---: |
| `exposed_live_wire` | Exposed Live Electrical Wire | `0.60` |
| `flooding_risk` | Flooding Risk | `0.30` |
| `traffic_obstruction` | Traffic Obstruction | `0.45` |
| `structural_damage` | Structural Damage / Collapse Risk | `0.40` |
| `water_contamination` | Water Contamination | `0.30` |
| `public_health_risk` | Public Health Risk | `0.30` |
| `fallen_tree` | Fallen Tree Hazard | `0.30` |
| `accident_risk` | Accident Risk | `0.45` |
| `fire_risk` | Fire Risk | `0.45` |

---

## 2. Guardrail Policies (Negated, Resolved & Uncertain Inputs)

1. **Multi-Hazard Support:** All 9 heads evaluate independently, capturing compound threats (e.g., uprooted tree snapping live wires -> `fallen_tree` + `exposed_live_wire` + `traffic_obstruction`).
2. **Negated Hazards:** Explicit negations (`"no exposed wires"`, `"without sparking"`, `"not flooding"`, `"road is clear"`, `"water is clean"`) suppress false alarms on that specific hazard while logging suppressed tags in `guardrails.suppressedNegatedHazards`.
3. **Resolved / Historical Complaints:** Phrases indicating prior resolution (`"already cleared and repaired this morning"`, `"fixed yesterday"`, `"no longer leaking"`) clear active hazard flags, mark `guardrails.resolvedHistorical = true`, and request human confirmation.
4. **Uncertain / Ambiguous Text:** Vague descriptions omit unverified severe hazard claims and raise `requiresReview: true`. Textual hazards are never presented as verified physical ground truth (`requiresHumanInspection` flags critical/ambiguous reports).

---

## 3. Held-Out Test Performance (`N = 261`, `issue_id`-Disjoint)

- **Macro F1:** **`0.9565`**
- **Micro F1:** **`0.9630`**

| Hazard Label | Threshold | Positive Support | Precision | Recall | F1-Score |
| :--- | :---: | :---: | ---: | ---: | ---: |
| `exposed_live_wire` | `0.60` | `11` | `0.9167` | `1.0000` | `0.9565` |
| `flooding_risk` | `0.30` | `45` | `1.0000` | `0.9556` | `0.9773` |
| `traffic_obstruction` | `0.45` | `40` | `1.0000` | `0.9500` | `0.9744` |
| `structural_damage` | `0.40` | `41` | `0.8723` | `1.0000` | `0.9318` |
| `water_contamination` | `0.30` | `7` | `1.0000` | `1.0000` | `1.0000` |
| `public_health_risk` | `0.30` | `21` | `0.9545` | `1.0000` | `0.9767` |
| `fallen_tree` | `0.30` | `16` | `0.9412` | `1.0000` | `0.9697` |
| `accident_risk` | `0.45` | `42` | `0.9535` | `0.9762` | `0.9647` |
| `fire_risk` | `0.45` | `3` | `0.7500` | `1.0000` | `0.8571` |

> [!NOTE]
> `fire_risk` (`support=3`) and `water_contamination` (`support=7`) have small test positive counts derived from curated synthetic scenarios; expand with real incident examples in future phases.
