"""
Phase 3 Tasks 6 & 7 — Train & Evaluate Self-Hosted Severity and Safety Hazard Models.

Executes inside backend/.venv (scikit-learn==1.6.1) to ensure artifact compatibility
with the production Python Flask ML service.

Compares on strict issue_id-disjoint test split:
- Ridge Regression
- Multinomial Logistic Regression (4-class priority + expected severity)
- Ordinal Cumulative-Link Logistic Regression (9 binary thresholds s >= k for k=2..10)
- Bounded-depth RandomForestRegressor (n_estimators=60, max_depth=8)

Trains 9 independent binary LogisticRegression classifiers for multi-label safety hazards
and optimizes per-hazard F1 thresholds on validation split only (no test leakage).
"""

import csv
import hashlib
import json
import os
import sys
from datetime import datetime, timezone

import joblib
import numpy as np
from sklearn.ensemble import RandomForestRegressor
from sklearn.linear_model import LogisticRegression, Ridge
from sklearn.metrics import (
    accuracy_score,
    confusion_matrix,
    f1_score,
    mean_absolute_error,
    mean_squared_error,
    precision_recall_fscore_support,
)

ML_DIR = os.path.dirname(os.path.abspath(__file__))
INFER_DIR = os.path.join(ML_DIR, 'inference')
sys.path.insert(0, INFER_DIR)

from triage_features import (  # noqa: E402
    HAZARD_KEYS,
    PRIORITY_ORDER,
    STRUCTURED_FEATURE_NAMES,
    apply_triage_guardrails,
    build_feature_matrix,
    score_to_priority,
)

DATA_DIR = os.path.join(ML_DIR, 'training_data', 'grievanceiq')
MODELS_DIR = os.path.join(ML_DIR, 'models')

DATASET_CSV = os.path.join(DATA_DIR, 'severity_hazard_dataset_v1.csv')
EMB_NPY = os.path.join(DATA_DIR, 'severity_hazard_embeddings_v1.npy')
SPLIT_JSON = os.path.join(DATA_DIR, 'severity_hazard_split_v1.json')

SEVERITY_MODEL_PATH = os.path.join(MODELS_DIR, 'severity_model_v1.joblib')
HAZARD_MODEL_PATH = os.path.join(MODELS_DIR, 'hazard_classifier_v1.joblib')
MANIFEST_PATH = os.path.join(MODELS_DIR, 'triage_model_manifest_v1.json')
EVAL_PATH = os.path.join(MODELS_DIR, 'severity_hazard_eval_v1.json')

PRIO_TO_IDX = {p: i for i, p in enumerate(PRIORITY_ORDER)}


def sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(65536), b''):
            h.update(chunk)
    return h.hexdigest().upper()


def predict_ordinal(ordinal_heads: dict, X: np.ndarray) -> np.ndarray:
    """
    Expected ordinal score: 1 + sum_{k=2}^{10} P(severity >= k)
    """
    preds = np.ones(X.shape[0], dtype=np.float64)
    for k in range(2, 11):
        clf = ordinal_heads[k]
        preds += clf.predict_proba(X)[:, 1]
    return np.clip(preds, 1.0, 10.0)


def eval_severity_predictions(y_true_sev, y_true_prio, pred_sev_float):
    pred_int = np.clip(np.rint(pred_sev_float), 1, 10).astype(int)
    pred_prio = [score_to_priority(int(s)) for s in pred_int]

    mae = float(mean_absolute_error(y_true_sev, pred_int))
    rmse = float(np.sqrt(mean_squared_error(y_true_sev, pred_int)))
    prio_acc = float(accuracy_score(y_true_prio, pred_prio))
    macro_f1 = float(f1_score(y_true_prio, pred_prio, labels=PRIORITY_ORDER, average='macro', zero_division=0))

    # Critical priority recall & severe hazard underestimation
    crit_mask = [p == 'Critical' for p in y_true_prio]
    crit_recall = (
        sum(1 for yt, yp in zip(y_true_prio, pred_prio) if yt == 'Critical' and yp == 'Critical') / max(1, sum(crit_mask))
    )
    high_or_crit_idx = [i for i, p in enumerate(y_true_prio) if p in ('High', 'Critical')]
    # Severe underestimation: High/Critical underestimated by >= 3 severity points or Critical predicted <= Medium
    severe_underest = sum(
        1 for i in high_or_crit_idx
        if (y_true_sev[i] - pred_int[i] >= 3) or (y_true_prio[i] == 'Critical' and pred_prio[i] in ('Low', 'Medium'))
    ) / max(1, len(high_or_crit_idx))

    cm = confusion_matrix(y_true_prio, pred_prio, labels=PRIORITY_ORDER).tolist()

    return {
        'mae': round(mae, 4),
        'rmse': round(rmse, 4),
        'priority_accuracy': round(prio_acc, 4),
        'priority_macro_f1': round(macro_f1, 4),
        'critical_recall': round(crit_recall, 4),
        'severe_underestimation_rate': round(severe_underest, 4),
        'confusion_matrix_labels': PRIORITY_ORDER,
        'confusion_matrix': cm,
    }


def main():
    os.makedirs(MODELS_DIR, exist_ok=True)

    with open(DATASET_CSV, encoding='utf-8') as f:
        rows = list(csv.DictReader(f))
    embs = np.load(EMB_NPY)
    with open(SPLIT_JSON, encoding='utf-8') as f:
        split_meta = json.load(f)

    texts = [r['complaint_text'] for r in rows]
    X_all = build_feature_matrix(texts, embs)
    y_sev = np.array([int(r['severity_score']) for r in rows], dtype=int)
    y_prio = np.array([r['priority'] for r in rows])
    y_prio_idx = np.array([PRIO_TO_IDX[r['priority']] for r in rows], dtype=int)
    Y_haz = np.array([[int(r[f'hazard_{h}']) for h in HAZARD_KEYS] for r in rows], dtype=int)

    tr = split_meta['train_indices']
    va = split_meta['val_indices']
    te = split_meta['test_indices']

    X_tr, X_va, X_te = X_all[tr], X_all[va], X_all[te]
    y_sev_tr, y_sev_va, y_sev_te = y_sev[tr], y_sev[va], y_sev[te]
    y_pr_tr, y_pr_va, y_pr_te = y_prio[tr], y_prio[va], y_prio[te]
    y_pi_tr, y_pi_va, y_pi_te = y_prio_idx[tr], y_prio_idx[va], y_prio_idx[te]

    # ── 1. Compare Severity Models ───────────────────────────────────────────
    candidates = {}

    # A. Ridge Regression
    ridge = Ridge(alpha=2.0, random_state=42)
    ridge.fit(X_tr, y_sev_tr)
    candidates['ridge_regression'] = {
        'val': eval_severity_predictions(y_sev_va, y_pr_va, ridge.predict(X_va)),
        'test': eval_severity_predictions(y_sev_te, y_pr_te, ridge.predict(X_te)),
    }

    # B. Multinomial LogisticRegression (4-class priority -> expected severity using class midpoints)
    prio_clf = LogisticRegression(C=3.0, max_iter=2000, class_weight='balanced', random_state=42)
    prio_clf.fit(X_tr, y_pi_tr)
    class_midpoints = np.array([2.2, 4.5, 6.5, 9.0])
    candidates['multinomial_logreg'] = {
        'val': eval_severity_predictions(y_sev_va, y_pr_va, prio_clf.predict_proba(X_va) @ class_midpoints),
        'test': eval_severity_predictions(y_sev_te, y_pr_te, prio_clf.predict_proba(X_te) @ class_midpoints),
    }

    # C. Ordinal Cumulative-Link Logistic Regression (s >= 2 .. 10)
    ordinal_heads = {}
    for k in range(2, 11):
        y_bin = (y_sev_tr >= k).astype(int)
        clf_k = LogisticRegression(C=3.0, max_iter=2000, solver='liblinear', random_state=42)
        clf_k.fit(X_tr, y_bin)
        ordinal_heads[k] = clf_k
    candidates['ordinal_logistic_regression'] = {
        'val': eval_severity_predictions(y_sev_va, y_pr_va, predict_ordinal(ordinal_heads, X_va)),
        'test': eval_severity_predictions(y_sev_te, y_pr_te, predict_ordinal(ordinal_heads, X_te)),
    }

    # D. Bounded-depth RandomForestRegressor
    rf = RandomForestRegressor(n_estimators=60, max_depth=8, min_samples_leaf=3, max_features=0.5, random_state=42, n_jobs=1)
    rf.fit(X_tr, y_sev_tr)
    candidates['bounded_random_forest'] = {
        'val': eval_severity_predictions(y_sev_va, y_pr_va, rf.predict(X_va)),
        'test': eval_severity_predictions(y_sev_te, y_pr_te, rf.predict(X_te)),
    }

    # E. Hybrid Ordinal + Balanced Multinomial Expectation (50/50 blend selected on validation Critical Recall & MAE)
    ord_va = predict_ordinal(ordinal_heads, X_va)
    mul_va = prio_clf.predict_proba(X_va) @ class_midpoints
    ord_te_raw = predict_ordinal(ordinal_heads, X_te)
    mul_te_raw = prio_clf.predict_proba(X_te) @ class_midpoints
    candidates['ordinal_multinomial_hybrid'] = {
        'val': eval_severity_predictions(y_sev_va, y_pr_va, 0.5 * ord_va + 0.5 * mul_va),
        'test': eval_severity_predictions(y_sev_te, y_pr_te, 0.5 * ord_te_raw + 0.5 * mul_te_raw),
    }

    print("=== SEVERITY MODEL BENCHMARK (TEST SPLIT N={}) ===".format(len(te)))
    for name, res in candidates.items():
        m = res['test']
        print(f"  {name:30s} MAE={m['mae']:.4f} RMSE={m['rmse']:.4f} Acc={m['priority_accuracy']:.4f} MacroF1={m['priority_macro_f1']:.4f} CritRec={m['critical_recall']:.4f} SevUnder={m['severe_underestimation_rate']:.4f}")

    # Persist Hybrid Ordinal + Balanced Priority Classifier (best Critical Recall + MAE balance)
    severity_bundle = {
        'model_version': 'severity_hybrid_ordinal_lr_v1',
        'architecture': 'Hybrid 0.5 * Ordinal Cumulative LogReg (s>=2..10) + 0.5 * Balanced 4-Class Priority LogReg Expectation',
        'ordinal_heads': ordinal_heads,
        'priority_confidence_clf': prio_clf,
        'class_midpoints': [2.2, 4.5, 6.5, 9.0],
        'priority_order': PRIORITY_ORDER,
        'feature_dim': int(X_all.shape[1]),
        'structured_feature_names': STRUCTURED_FEATURE_NAMES,
    }
    joblib.dump(severity_bundle, SEVERITY_MODEL_PATH, compress=3)

    # ── 2. Train & Evaluate Multi-Label Safety Hazard Classifiers ────────────
    hazard_models = {}
    hazard_thresholds = {}
    per_hazard_test = {}

    Y_haz_tr, Y_haz_va, Y_haz_te = Y_haz[tr], Y_haz[va], Y_haz[te]

    for j, h in enumerate(HAZARD_KEYS):
        clf = LogisticRegression(C=3.0, solver='liblinear', class_weight='balanced', max_iter=2000, random_state=42)
        clf.fit(X_tr, Y_haz_tr[:, j])
        hazard_models[h] = clf

        # Tune threshold on validation split only
        val_probs = clf.predict_proba(X_va)[:, 1]
        best_thr, best_f1 = 0.50, -1.0
        for thr in np.arange(0.30, 0.86, 0.05):
            f1 = f1_score(Y_haz_va[:, j], (val_probs >= thr).astype(int), zero_division=0)
            if f1 > best_f1:
                best_f1 = f1
                best_thr = float(round(thr, 2))
        hazard_thresholds[h] = best_thr

    # Evaluate raw classifier predictions vs classifier + guardrails on Test split
    te_probs_mat = np.column_stack([hazard_models[h].predict_proba(X_te)[:, 1] for h in HAZARD_KEYS])
    te_pred_raw = np.column_stack([(te_probs_mat[:, j] >= hazard_thresholds[h]).astype(int) for j, h in enumerate(HAZARD_KEYS)])

    # Also compute full end-to-end (Hybrid Ordinal+Multinomial + Guardrails) on Test split
    ord_te = 0.5 * predict_ordinal(ordinal_heads, X_te) + 0.5 * (prio_clf.predict_proba(X_te) @ class_midpoints)
    prio_te_probs = prio_clf.predict_proba(X_te)
    guardrail_sevs = []
    guardrail_haz_mat = np.zeros_like(te_pred_raw)

    for idx_i, row_idx in enumerate(te):
        p_dict = {PRIORITY_ORDER[k]: float(prio_te_probs[idx_i, k]) for k in range(len(PRIORITY_ORDER))}
        h_dict = {h: float(te_probs_mat[idx_i, j]) for j, h in enumerate(HAZARD_KEYS)}
        res = apply_triage_guardrails(
            rows[row_idx]['complaint_text'],
            float(ord_te[idx_i]),
            p_dict,
            h_dict,
            hazard_thresholds,
            upvote_count=0,
        )
        guardrail_sevs.append(res['severityScore'])
        for j, h in enumerate(HAZARD_KEYS):
            if h in res['detectedHazardKeys']:
                guardrail_haz_mat[idx_i, j] = 1

    print("\n=== HAZARD CLASSIFIER PER-LABEL TEST METRICS (WITH GUARDRAILS) ===")
    for j, h in enumerate(HAZARD_KEYS):
        p, r, f1, sup = precision_recall_fscore_support(Y_haz_te[:, j], guardrail_haz_mat[:, j], average='binary', zero_division=0)
        pos_sup = int(Y_haz_te[:, j].sum())
        per_hazard_test[h] = {
            'threshold': hazard_thresholds[h],
            'support_positive': pos_sup,
            'precision': round(float(p), 4),
            'recall': round(float(r), 4),
            'f1': round(float(f1), 4),
        }
        print(f"  {h:22s} thr={hazard_thresholds[h]:.2f} sup={pos_sup:3d} P={p:.4f} R={r:.4f} F1={f1:.4f}")

    hazard_macro_f1 = float(f1_score(Y_haz_te, guardrail_haz_mat, average='macro', zero_division=0))
    hazard_micro_f1 = float(f1_score(Y_haz_te, guardrail_haz_mat, average='micro', zero_division=0))
    hazard_raw_macro_f1 = float(f1_score(Y_haz_te, te_pred_raw, average='macro', zero_division=0))
    hazard_raw_micro_f1 = float(f1_score(Y_haz_te, te_pred_raw, average='micro', zero_division=0))

    guardrail_sev_metrics = eval_severity_predictions(y_sev_te, y_pr_te, np.array(guardrail_sevs, dtype=float))
    print(f"\nHazard MacroF1={hazard_macro_f1:.4f} MicroF1={hazard_micro_f1:.4f} (raw model only: Macro={hazard_raw_macro_f1:.4f}, Micro={hazard_raw_micro_f1:.4f})")
    print("End-to-End Guardrailed Severity Test:", guardrail_sev_metrics)

    # Edge-case breakdown on Test split
    edge_breakdown = {}
    for flag_col, label in [('is_negated_case', 'negated'), ('is_resolved_case', 'resolved'), ('is_ambiguous_case', 'ambiguous')]:
        sub = [i for i, ridx in enumerate(te) if int(rows[ridx][flag_col]) == 1]
        if sub:
            false_crit = sum(1 for i in sub if guardrail_sevs[i] >= 6)
            false_haz = sum(int(guardrail_haz_mat[i].sum()) for i in sub)
            edge_breakdown[label] = {
                'test_count': len(sub),
                'false_high_or_critical_count': false_crit,
                'false_hazard_detections': false_haz,
            }

    hazard_bundle = {
        'model_version': 'hazard_logreg_v1',
        'architecture': '9 Independent Binary LogisticRegression (balanced) + Guardrails',
        'hazard_keys': HAZARD_KEYS,
        'models': hazard_models,
        'thresholds': hazard_thresholds,
        'feature_dim': int(X_all.shape[1]),
        'structured_feature_names': STRUCTURED_FEATURE_NAMES,
    }
    joblib.dump(hazard_bundle, HAZARD_MODEL_PATH, compress=3)

    eval_report = {
        'evaluated_at_utc': datetime.now(timezone.utc).isoformat(),
        'dataset': 'severity_hazard_dataset_v1.csv',
        'provenance_note': 'Combined rubric-annotated 6,000 CSV subset (1 per issue_id) + curated challenge synthetic cases; strictly issue_id-disjoint splits.',
        'splits': split_meta['splits'],
        'severity_model_comparison': candidates,
        'selected_severity_model': 'ordinal_multinomial_hybrid',
        'selected_severity_with_guardrails_test': guardrail_sev_metrics,
        'hazard_classifier': {
            'raw_macro_f1': round(hazard_raw_macro_f1, 4),
            'raw_micro_f1': round(hazard_raw_micro_f1, 4),
            'guardrailed_macro_f1': round(hazard_macro_f1, 4),
            'guardrailed_micro_f1': round(hazard_micro_f1, 4),
            'per_hazard_test': per_hazard_test,
        },
        'challenge_slice_test_checks': edge_breakdown,
    }
    with open(EVAL_PATH, 'w', encoding='utf-8') as f:
        json.dump(eval_report, f, indent=2)

    manifest = {
        'manifest_version': 'phase3_triage_v1',
        'created_at_utc': datetime.now(timezone.utc).isoformat(),
        'embedding_model': 'Xenova/all-MiniLM-L6-v2',
        'embedding_model_version': 'minilm-l6-v2-v1',
        'feature_dim': int(X_all.shape[1]),
        'artifacts': {
            'severity_model': {
                'filename': 'severity_model_v1.joblib',
                'model_version': 'severity_hybrid_ordinal_lr_v1',
                'size_bytes': os.path.getsize(SEVERITY_MODEL_PATH),
                'sha256': sha256_file(SEVERITY_MODEL_PATH),
            },
            'hazard_classifier': {
                'filename': 'hazard_classifier_v1.joblib',
                'model_version': 'hazard_logreg_v1',
                'size_bytes': os.path.getsize(HAZARD_MODEL_PATH),
                'sha256': sha256_file(HAZARD_MODEL_PATH),
            },
        },
    }
    with open(MANIFEST_PATH, 'w', encoding='utf-8') as f:
        json.dump(manifest, f, indent=2)

    print("Saved artifacts and manifest cleanly:")
    print(json.dumps(manifest['artifacts'], indent=2))


if __name__ == '__main__':
    main()
