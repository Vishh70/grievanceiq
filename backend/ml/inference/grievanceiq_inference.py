"""
GrievanceIQ Self-Hosted ML & Triage Inference Service
======================================================
Serves:
- 9x Multi-Label Civic Issue Logistic Regression classifiers (/predict, /predict/batch)
- Self-Hosted Triage Engine (/predict-triage): Severity (Hybrid Ordinal LR), 9 Safety
  Hazards (LogReg + Guardrails), Multi-label classification, Confidence & Review Flags
- 150-tree Relationship Random Forest + Calibration (/predict-relationship)

Usage:
  pip install -r requirements.txt
  python grievanceiq_inference.py
"""

import csv
import hmac
import json
import os
import threading
import joblib
import numpy as np
from flask import Flask, request, jsonify
from flask_cors import CORS

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ML_DIR = os.path.dirname(BASE_DIR)
MODELS_DIR = os.path.join(ML_DIR, 'models')

import sys
if BASE_DIR not in sys.path:
    sys.path.insert(0, BASE_DIR)

from triage_features import (
    HAZARD_KEYS,
    PRIORITY_ORDER,
    apply_triage_guardrails,
    build_feature_matrix,
)

MODEL_PATH = os.path.join(MODELS_DIR, 'multilabel_classifier.joblib')
LABELS_PATH = os.path.join(MODELS_DIR, 'issue_labels.json')
THRESHOLD_PATH = os.path.join(MODELS_DIR, 'multilabel_thresholds.csv')
RELATIONSHIP_MODEL_PATH = os.path.join(MODELS_DIR, 'relationship_corrected_rf_10tree.joblib')
CALIBRATION_MANIFEST_PATH = os.path.join(MODELS_DIR, 'relationship_calibration_manifest.json')
SEVERITY_MODEL_PATH = os.path.join(MODELS_DIR, 'severity_model_v1.joblib')
HAZARD_MODEL_PATH = os.path.join(MODELS_DIR, 'hazard_classifier_v1.joblib')
TRIAGE_MANIFEST_PATH = os.path.join(MODELS_DIR, 'triage_model_manifest_v1.json')

PORT = int(os.environ.get('PORT') or os.environ.get('ML_SERVICE_PORT') or 5001)
MAX_BATCH_SIZE = int(os.environ.get('ML_MAX_BATCH_SIZE', '64'))
MAX_TEXT_CHARS = int(os.environ.get('ML_MAX_TEXT_CHARS', '5000'))
MAX_CONCURRENCY = int(os.environ.get('ML_MAX_CONCURRENCY', '4'))
INFERENCE_SEMAPHORE = threading.BoundedSemaphore(MAX_CONCURRENCY)

# ── Load Artifacts ────────────────────────────────────────────────────────────

print("[GrievanceIQ ML] Loading multilabel classifier...")
classifier = joblib.load(MODEL_PATH)

with open(LABELS_PATH, 'r', encoding='utf-8') as f:
    LABELS = json.load(f)

THRESHOLDS = {}
with open(THRESHOLD_PATH, newline='', encoding='utf-8') as f:
    reader = csv.DictReader(f)
    for row in reader:
        THRESHOLDS[row['label']] = float(row['best_threshold'])

if not isinstance(classifier, dict):
    raise TypeError(f"Expected classifier to be a dict, got {type(classifier)}")
if len(classifier) != 9:
    raise ValueError(f"Expected 9 models in classifier dict, got {len(classifier)}")

print(f"[GrievanceIQ ML] Loaded {len(LABELS)} issue labels.")

print("[GrievanceIQ ML] Loading relationship classifier...")
try:
    relationship_classifier = joblib.load(RELATIONSHIP_MODEL_PATH)
    print("[GrievanceIQ ML] Loaded relationship classifier successfully.")
except Exception as e:
    print(f"[GrievanceIQ ML] Failed to load relationship classifier: {e}")
    relationship_classifier = None

calibration_manifest = None
if os.path.exists(CALIBRATION_MANIFEST_PATH):
    try:
        with open(CALIBRATION_MANIFEST_PATH, 'r', encoding='utf-8') as f:
            calibration_manifest = json.load(f)
    except Exception as e:
        print(f"[GrievanceIQ ML] Failed to load relationship calibration manifest: {e}")

print("[GrievanceIQ ML] Loading Phase 3 severity & hazard models...")
try:
    severity_bundle = joblib.load(SEVERITY_MODEL_PATH) if os.path.exists(SEVERITY_MODEL_PATH) else None
    hazard_bundle = joblib.load(HAZARD_MODEL_PATH) if os.path.exists(HAZARD_MODEL_PATH) else None
    triage_manifest = None
    if os.path.exists(TRIAGE_MANIFEST_PATH):
        with open(TRIAGE_MANIFEST_PATH, 'r', encoding='utf-8') as f:
            triage_manifest = json.load(f)
    print(f"[GrievanceIQ ML] Triage models loaded (severity={severity_bundle is not None}, hazard={hazard_bundle is not None}).")
except Exception as e:
    print(f"[GrievanceIQ ML] Failed to load severity/hazard models: {e}")
    severity_bundle = None
    hazard_bundle = None
    triage_manifest = None

# ── Flask App & Security Limits ──────────────────────────────────────────────

app = Flask(__name__)
app.config['MAX_CONTENT_LENGTH'] = 1024 * 1024  # 1 MB max request body
CORS(app, resources={r"/*": {"origins": [
    "http://localhost:3000",
    "http://localhost:5000",
    "https://grievanceiq.onrender.com",
    "https://grievanceiq-api.onrender.com",
]}})


def check_auth():
    """
    Fail-closed Bearer token verification using constant-time hmac.compare_digest.
    Requires ML_SERVICE_SECRET unless running in an explicit unit-test client without
    ENFORCE_AUTH_IN_TEST, or explicit local dev opt-in outside production.
    """
    if app.config.get('TESTING') and not app.config.get('ENFORCE_AUTH_IN_TEST', False):
        return None

    secret = (os.environ.get('ML_SERVICE_SECRET') or '').strip()
    if not secret:
        is_prod = os.environ.get('NODE_ENV') == 'production' or os.environ.get('APP_ENV') == 'production'
        if not is_prod and os.environ.get('ALLOW_UNAUTHENTICATED_ML_DEV') == 'true':
            return None
        return jsonify({'error': 'Unauthorized: ML service authentication secret is not configured'}), 503

    auth_header = request.headers.get('Authorization', '')
    if not auth_header.startswith('Bearer '):
        return jsonify({'error': 'Unauthorized'}), 401

    token = auth_header[7:].strip()
    if not token or not hmac.compare_digest(token.encode('utf-8'), secret.encode('utf-8')):
        return jsonify({'error': 'Unauthorized'}), 401
    return None


def parse_json_body():
    body = request.get_json(silent=True)
    if not isinstance(body, dict):
        return None, (jsonify({'error': 'Request body must be a valid JSON object'}), 400)
    return body, None


def validate_embedding_vector(embedding):
    if not isinstance(embedding, list) or len(embedding) != 384:
        got = len(embedding) if isinstance(embedding, list) else type(embedding).__name__
        return None, (jsonify({'error': f'Expected 384-dim list embedding, got {got}'}), 400)
    for val in embedding:
        if isinstance(val, bool) or not isinstance(val, (int, float)):
            return None, (jsonify({'error': 'Embeddings must contain numeric values only'}), 400)
    X = np.array(embedding, dtype=np.float32).reshape(1, -1)
    if not np.isfinite(X).all():
        return None, (jsonify({'error': 'Embeddings must be finite numbers'}), 400)
    return X, None


def run_multilabel_on_vector(X_row: np.ndarray):
    probabilities = {}
    raw_probs = {}
    active_labels = []
    for label in LABELS:
        model = classifier[label]
        prob_positive = float(model.predict_proba(X_row)[0][1])
        threshold = THRESHOLDS.get(label, 0.5)
        raw_probs[label] = prob_positive
        probabilities[label] = round(prob_positive, 4)
        if prob_positive >= threshold:
            active_labels.append(label)

    fallback_used = False
    fallback_metadata = {}
    if len(active_labels) == 0 and len(raw_probs) > 0:
        fallback_used = True
        top_label = max(raw_probs, key=raw_probs.get)
        active_labels.append(top_label)
        fallback_metadata = {
            "fallback_reason": "No predictions crossed confidence thresholds",
            "selected_label_probability": probabilities[top_label],
            "requires_review": True
        }
    return active_labels, probabilities, fallback_used, fallback_metadata


@app.route('/health', methods=['GET'])
def health():
    classifier_ready = classifier is not None and isinstance(classifier, dict) and len(classifier) == 9
    rel_model_ready = relationship_classifier is not None
    triage_ready = severity_bundle is not None and hazard_bundle is not None
    status_ok = classifier_ready and triage_ready

    # Keep public /health free of internal secrets, env config, or sensitive details
    return jsonify({
        'status': 'ok' if status_ok else 'degraded',
        'service': 'GrievanceIQ ML Inference',
        'model_loaded': classifier_ready,
        'triage_models_loaded': triage_ready,
        'relationship_model_loaded': rel_model_ready,
        'relationship_calibrated': calibration_manifest is not None,
    }), (200 if classifier_ready else 503)


@app.route('/predict', methods=['POST'])
def predict():
    auth_err = check_auth()
    if auth_err:
        return auth_err

    if not INFERENCE_SEMAPHORE.acquire(timeout=2.0):
        return jsonify({'error': 'Inference concurrency limit reached, retry shortly'}), 503
    try:
        body, err_resp = parse_json_body()
        if err_resp:
            return err_resp

        if 'embedding' not in body:
            return jsonify({'error': 'Missing required field: embedding'}), 400

        X, emb_err = validate_embedding_vector(body['embedding'])
        if emb_err:
            return emb_err

        active_labels, probabilities, fallback_used, fallback_metadata = run_multilabel_on_vector(X)

        response = {
            'labels': active_labels,
            'probabilities': probabilities,
            'thresholds': THRESHOLDS,
            'model_type': '9 individual LogisticRegression models',
            'model_loaded': True,
            'fallback_used': fallback_used
        }
        if fallback_used:
            response['fallback_metadata'] = fallback_metadata
        return jsonify(response)
    except Exception:
        return jsonify({'error': 'Internal prediction error'}), 500
    finally:
        INFERENCE_SEMAPHORE.release()


@app.route('/predict/batch', methods=['POST'])
def predict_batch():
    auth_err = check_auth()
    if auth_err:
        return auth_err

    if not INFERENCE_SEMAPHORE.acquire(timeout=2.0):
        return jsonify({'error': 'Inference concurrency limit reached, retry shortly'}), 503
    try:
        body, err_resp = parse_json_body()
        if err_resp:
            return err_resp

        if 'embeddings' not in body:
            return jsonify({'error': 'Missing required field: embeddings'}), 400

        embeddings = body['embeddings']
        if not isinstance(embeddings, list) or len(embeddings) == 0 or len(embeddings) > MAX_BATCH_SIZE:
            return jsonify({'error': f'embeddings must be a list of 1..{MAX_BATCH_SIZE} vectors'}), 400

        rows = []
        for vec in embeddings:
            X_vec, emb_err = validate_embedding_vector(vec)
            if emb_err:
                return emb_err
            rows.append(X_vec[0])

        X = np.vstack(rows).astype(np.float32)
        results = []
        for row_idx in range(X.shape[0]):
            active_labels, probabilities, fallback_used, fallback_metadata = run_multilabel_on_vector(
                X[row_idx].reshape(1, -1)
            )
            res_obj = {
                'labels': active_labels,
                'probabilities': probabilities,
                'fallback_used': fallback_used
            }
            if fallback_used:
                res_obj['fallback_metadata'] = fallback_metadata
            results.append(res_obj)

        return jsonify({
            'results': results,
            'thresholds': THRESHOLDS,
            'model_type': '9 individual LogisticRegression models',
            'model_loaded': True
        })
    except Exception:
        return jsonify({'error': 'Internal batch prediction error'}), 500
    finally:
        INFERENCE_SEMAPHORE.release()


@app.route('/predict-triage', methods=['POST'])
def predict_triage():
    auth_err = check_auth()
    if auth_err:
        return auth_err

    if severity_bundle is None or hazard_bundle is None:
        return jsonify({'error': 'Self-hosted triage models are not loaded'}), 503

    if not INFERENCE_SEMAPHORE.acquire(timeout=2.0):
        return jsonify({'error': 'Inference concurrency limit reached, retry shortly'}), 503
    try:
        body, err_resp = parse_json_body()
        if err_resp:
            return err_resp

        text = body.get('text')
        if not isinstance(text, str) or not text.strip():
            return jsonify({'error': 'Missing required non-empty string field: text'}), 400
        if len(text) > MAX_TEXT_CHARS:
            return jsonify({'error': f'Complaint text exceeds maximum length of {MAX_TEXT_CHARS} characters'}), 400

        if 'embedding' not in body:
            return jsonify({'error': 'Missing required field: embedding'}), 400
        X_emb, emb_err = validate_embedding_vector(body['embedding'])
        if emb_err:
            return emb_err

        metadata = body.get('metadata') or {}
        if not isinstance(metadata, dict):
            return jsonify({'error': 'metadata must be an object'}), 400

        upvote_count = metadata.get('upvotes', 0)
        has_image = bool(metadata.get('hasImage', False))

        # 1. Existing 9-label civic issue classification (MiniLM 384-d space preserved)
        issue_labels, issue_probs, issue_fallback, issue_fallback_meta = run_multilabel_on_vector(X_emb)

        # 2. Combined feature matrix (384-d MiniLM + 14 structured linguistic/safety features = 398-d)
        X_triage = build_feature_matrix([text], X_emb)

        # 3. Hybrid Ordinal + Balanced Priority Severity Prediction
        ordinal_heads = severity_bundle['ordinal_heads']
        raw_ordinal = 1.0 + sum(float(ordinal_heads[k].predict_proba(X_triage)[0][1]) for k in range(2, 11))
        prio_clf = severity_bundle['priority_confidence_clf']
        prio_probs_arr = prio_clf.predict_proba(X_triage)[0]
        class_midpoints = np.array(severity_bundle.get('class_midpoints', [2.2, 4.5, 6.5, 9.0]), dtype=np.float64)
        multinomial_exp = float(np.dot(prio_probs_arr, class_midpoints))
        raw_severity = 0.5 * raw_ordinal + 0.5 * multinomial_exp
        priority_probs = {PRIORITY_ORDER[k]: round(float(prio_probs_arr[k]), 4) for k in range(len(PRIORITY_ORDER))}

        # 4. Multi-Label Safety Hazard Prediction
        hazard_models = hazard_bundle['models']
        hazard_thresholds = hazard_bundle['thresholds']
        hazard_probs = {}
        for h_key in HAZARD_KEYS:
            hazard_probs[h_key] = round(float(hazard_models[h_key].predict_proba(X_triage)[0][1]), 4)

        # 5. Apply Auditable Guardrails
        guarded = apply_triage_guardrails(
            text=text,
            raw_severity=raw_severity,
            priority_probs=priority_probs,
            hazard_probs=hazard_probs,
            hazard_thresholds=hazard_thresholds,
            upvote_count=upvote_count,
        )

        return jsonify({
            'severityScore': guarded['severityScore'],
            'priority': guarded['priority'],
            'priorityProbabilities': priority_probs,
            'detectedHazardKeys': guarded['detectedHazardKeys'],
            'safetyHazards': guarded['safetyHazards'],
            'hazardProbabilities': hazard_probs,
            'issueLabels': issue_labels,
            'issueProbabilities': issue_probs,
            'issueFallbackUsed': issue_fallback,
            'issueFallbackMetadata': issue_fallback_meta if issue_fallback else None,
            'confidence': guarded['confidence'],
            'confidenceMargin': guarded['confidenceMargin'],
            'requiresReview': bool(guarded['requiresReview'] or issue_fallback),
            'reviewReasons': sorted(set(guarded['reviewReasons'] + (['multilabel_fallback'] if issue_fallback else []))),
            'provisionalRuleFallback': guarded['provisionalRuleFallback'],
            'evidence': guarded['evidence'],
            'guardrails': guarded['guardrails'],
            'imageAnalyzed': False,
            'hasAttachedImage': has_image,
            'analysisMode': 'text_only_phase3',
            'modelVersions': {
                'embedding': 'minilm-l6-v2-v1',
                'multilabel': 'multilabel_lr_9x_v1',
                'severity': severity_bundle.get('model_version', 'severity_hybrid_ordinal_lr_v1'),
                'hazard': hazard_bundle.get('model_version', 'hazard_logreg_v1'),
            },
        })
    except Exception:
        return jsonify({'error': 'Internal triage inference error'}), 500
    finally:
        INFERENCE_SEMAPHORE.release()


RELATIONSHIP_LABELS = {
    0: "Duplicate",
    1: "Similar",
    2: "Related",
    3: "Independent"
}


@app.route('/predict-relationship', methods=['POST'])
def predict_relationship():
    auth_err = check_auth()
    if auth_err:
        return auth_err

    if not relationship_classifier:
        return jsonify({'error': 'Relationship classifier not loaded'}), 503

    if not INFERENCE_SEMAPHORE.acquire(timeout=2.0):
        return jsonify({'error': 'Inference concurrency limit reached, retry shortly'}), 503
    try:
        body, err_resp = parse_json_body()
        if err_resp:
            return err_resp
        if 'features' not in body:
            return jsonify({'error': 'Missing required field: features'}), 400

        features = body['features']
        if not isinstance(features, list) or len(features) != 20:
            return jsonify({'error': f'Expected exactly 20 numeric features'}), 400

        for val in features:
            if isinstance(val, bool) or not isinstance(val, (int, float)) or not np.isfinite(val):
                return jsonify({'error': 'All features must be finite numbers'}), 400

        X = np.array(features, dtype=np.float32).reshape(1, -1)
        pred_class_id = int(relationship_classifier.predict(X)[0])
        relationship_label = RELATIONSHIP_LABELS.get(pred_class_id, "Independent")

        response = {
            "relationship": relationship_label,
            "class_id": pred_class_id,
            "features_used": 20,
            "model": "relationship_corrected_rf_10tree"
        }

        if hasattr(relationship_classifier, 'predict_proba'):
            probs = relationship_classifier.predict_proba(X)[0]
            classes = relationship_classifier.classes_
            raw_prob_dict = {}
            for cls_val, prob in zip(classes, probs):
                raw_prob_dict[RELATIONSHIP_LABELS.get(int(cls_val), "Independent")] = round(float(prob), 4)
            response["probabilities"] = raw_prob_dict
            response["raw_probabilities"] = raw_prob_dict

            calibrated_prob_dict = {}
            if calibration_manifest and 'calibration_labels' in calibration_manifest:
                cal_labels = calibration_manifest['calibration_labels']
                for rel_name, raw_p in raw_prob_dict.items():
                    if rel_name in cal_labels:
                        coef = cal_labels[rel_name]['coef']
                        intercept = cal_labels[rel_name]['intercept']
                        logit = coef * raw_p + intercept
                        cal_p = 1.0 / (1.0 + np.exp(-logit))
                        calibrated_prob_dict[rel_name] = round(float(cal_p), 4)
                    else:
                        calibrated_prob_dict[rel_name] = raw_p
                response["calibrated_probabilities"] = calibrated_prob_dict
                response["is_calibrated"] = True
                response["calibration_version"] = calibration_manifest.get("calibration_version", "1.0")
                response["calibration_method"] = calibration_manifest.get("calibration_method", "Platt Scaling")
            else:
                response["calibrated_probabilities"] = None
                response["is_calibrated"] = False

        return jsonify(response)
    except Exception:
        return jsonify({'error': 'Internal relationship inference error'}), 500
    finally:
        INFERENCE_SEMAPHORE.release()


if __name__ == '__main__':
    print(f"[GrievanceIQ ML] Starting inference service on port {PORT}")
    app.run(host='0.0.0.0', port=PORT, debug=False)
