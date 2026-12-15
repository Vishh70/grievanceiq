import pytest
import sys
import os
import json
import numpy as np

sys.path.insert(0, os.path.abspath(os.path.join(os.path.dirname(__file__), '..')))

from inference.grievanceiq_inference import app, LABELS, THRESHOLDS, classifier

@pytest.fixture
def client():
    app.config['TESTING'] = True
    # Ensure auth is disabled for tests
    os.environ['ML_SERVICE_SECRET'] = ''
    with app.test_client() as client:
        yield client

def test_health_endpoint(client):
    response = client.get('/health')
    assert response.status_code == 200
    data = response.get_json()
    assert data['status'] == 'ok'
    assert data['model_loaded'] is True

def mock_predict_proba_high(X):
    # Returns a high probability (0.99) for the positive class (index 1)
    return np.array([[0.01, 0.99]])

def mock_predict_proba_low(X):
    # Returns a low probability (0.10) for the positive class (index 1)
    return np.array([[0.90, 0.10]])

def mock_predict_proba_mixed(label):
    # Different probabilities for different labels to test max extraction
    def _mock(X):
        # We know LABELS contains "road_damage_flag", "water_leakage_flag", etc.
        # Let's give road_damage_flag a 0.2 and water_leakage_flag a 0.4.
        # All below 0.5 default thresholds.
        if label == "water_leakage_flag":
            return np.array([[0.6, 0.4]])
        elif label == "road_damage_flag":
            return np.array([[0.8, 0.2]])
        else:
            return np.array([[0.9, 0.1]])
    return _mock

def test_predict_endpoint_high_confidence(client, monkeypatch):
    # Mock all models to return high confidence
    for label in LABELS:
        monkeypatch.setattr(classifier[label], "predict_proba", mock_predict_proba_high)
        
    response = client.post('/predict', json={"embedding": [0.1] * 384})
    assert response.status_code == 200
    data = response.get_json()
    assert len(data['labels']) == len(LABELS)
    assert data['fallback_used'] is False
    assert 'fallback_metadata' not in data

def test_predict_endpoint_fallback(client, monkeypatch):
    # Mock all models to return varying LOW confidences
    for label in LABELS:
        # We need to capture the label in the closure
        monkeypatch.setattr(classifier[label], "predict_proba", mock_predict_proba_mixed(label))
        
    response = client.post('/predict', json={"embedding": [0.1] * 384})
    assert response.status_code == 200
    data = response.get_json()
    
    # It should have exactly one label: water_leakage_flag (0.4)
    assert len(data['labels']) == 1
    assert data['labels'][0] == "water_leakage_flag"
    assert data['fallback_used'] is True
    assert 'fallback_metadata' in data
    assert data['fallback_metadata']['selected_label_probability'] == 0.4
    assert data['fallback_metadata']['requires_review'] is True

def test_predict_batch_endpoint_fallback(client, monkeypatch):
    for label in LABELS:
        monkeypatch.setattr(classifier[label], "predict_proba", mock_predict_proba_mixed(label))
        
    response = client.post('/predict/batch', json={"embeddings": [[0.1] * 384, [0.2] * 384]})
    assert response.status_code == 200
    data = response.get_json()
    
    assert len(data['results']) == 2
    for res in data['results']:
        assert len(res['labels']) == 1
        assert res['labels'][0] == "water_leakage_flag"
        assert res['fallback_used'] is True
        assert res['fallback_metadata']['selected_label_probability'] == 0.4

def test_predict_invalid_embedding(client):
    response = client.post('/predict', json={"embedding": [0.1] * 10}) # Wrong dimension
    assert response.status_code == 400
    
    response = client.post('/predict', json={"embedding": [float('inf')] * 384}) # Non-finite
    assert response.status_code == 400

def test_predict_relationship_valid_request(client):
    response = client.post('/predict-relationship', json={
        "features": [0.5] * 20
    })
    if response.status_code == 200:
        data = response.get_json()
        assert 'relationship' in data
        assert 'probabilities' in data


def test_predict_relationship_calibration(client):
    response = client.post('/predict-relationship', json={
        "features": [0.2] * 20
    })
    assert response.status_code == 200
    data = response.get_json()
    assert 'relationship' in data
    assert 'probabilities' in data
    assert 'raw_probabilities' in data
    assert data.get('is_calibrated') is True
    assert 'calibrated_probabilities' in data
    cal_probs = data['calibrated_probabilities']
    assert 'Duplicate' in cal_probs
    assert 'Related' in cal_probs
    assert 0.0 <= cal_probs['Duplicate'] <= 1.0
    assert 0.0 <= cal_probs['Related'] <= 1.0
    assert data.get('calibration_version') == '1.0'

def test_auth_protection_when_secret_set():
    # Verify that if ML_SERVICE_SECRET is set and TESTING is False, unauthorized access returns 401
    import os
    os.environ['ML_SERVICE_SECRET'] = 'custom_secret'
    app.config['TESTING'] = False
    with app.test_client() as c:
        # Without auth header
        res = c.post('/predict', json={'embedding': [0.1] * 384})
        assert res.status_code == 401
        # Wrong Bearer token
        res_bad = c.post('/predict', json={'embedding': [0.1] * 384}, headers={'Authorization': 'Bearer wrong_secret'})
        assert res_bad.status_code == 401
        # With valid auth header
        res_valid = c.post('/predict', json={'embedding': [0.1] * 384}, headers={'Authorization': 'Bearer custom_secret'})
        assert res_valid.status_code == 200
    # Clean up
    app.config['TESTING'] = True
    os.environ['ML_SERVICE_SECRET'] = ''


def test_auth_fails_closed_when_secret_missing():
    # Deployed service must fail closed (503) if ML_SERVICE_SECRET is unset
    prev_secret = os.environ.get('ML_SERVICE_SECRET', '')
    prev_dev = os.environ.get('ALLOW_UNAUTHENTICATED_ML_DEV')
    os.environ['ML_SERVICE_SECRET'] = ''
    os.environ.pop('ALLOW_UNAUTHENTICATED_ML_DEV', None)
    app.config['TESTING'] = True
    app.config['ENFORCE_AUTH_IN_TEST'] = True
    try:
        with app.test_client() as c:
            res = c.post('/predict-triage', json={'text': 'Broken pole', 'embedding': [0.05] * 384})
            assert res.status_code == 503
            res_health = c.get('/health')
            assert res_health.status_code == 200
            health_data = res_health.get_json()
            assert 'ML_SERVICE_SECRET' not in json.dumps(health_data)
            assert 'thresholds' not in health_data
    finally:
        app.config['ENFORCE_AUTH_IN_TEST'] = False
        os.environ['ML_SERVICE_SECRET'] = prev_secret
        if prev_dev is not None:
            os.environ['ALLOW_UNAUTHENTICATED_ML_DEV'] = prev_dev


def test_predict_triage_real_models_and_guardrails(client):
    zero_emb = [0.0] * 384

    # 1. Critical exposed electrical hazard
    res_crit = client.post('/predict-triage', json={
        'text': 'Exposed live electrical wire sparking in water puddle near school entrance.',
        'embedding': zero_emb,
        'metadata': {'upvotes': 0, 'hasImage': True}
    })
    assert res_crit.status_code == 200
    crit = res_crit.get_json()
    assert crit['severityScore'] >= 8
    assert crit['priority'] == 'Critical'
    assert 'exposed_live_wire' in crit['detectedHazardKeys']
    assert crit['imageAnalyzed'] is False
    assert crit['hasAttachedImage'] is True
    assert crit['analysisMode'] == 'text_only_phase3'
    assert 'severity' in crit['modelVersions'] and 'hazard' in crit['modelVersions']

    # 2. Negated hazard should NOT trigger exposed_live_wire or Critical severity
    res_neg = client.post('/predict-triage', json={
        'text': 'Streetlight fused near library; no exposed wires and no sparking observed.',
        'embedding': zero_emb,
        'metadata': {'upvotes': 0, 'hasImage': False}
    })
    assert res_neg.status_code == 200
    neg = res_neg.get_json()
    assert 'exposed_live_wire' not in neg['detectedHazardKeys']
    assert 'fire_risk' not in neg['detectedHazardKeys']
    assert neg['priority'] in ('Low', 'Medium')

    # 3. Historical/resolved complaint should be Low (1-2) & flagged for review
    res_res = client.post('/predict-triage', json={
        'text': 'The fallen tree and live wire reported yesterday were already cleared and repaired this morning.',
        'embedding': zero_emb
    })
    assert res_res.status_code == 200
    resolved = res_res.get_json()
    assert resolved['severityScore'] <= 2
    assert resolved['priority'] == 'Low'
    assert resolved['guardrails']['resolvedHistorical'] is True
    assert resolved['requiresReview'] is True

    # 4. Ambiguous input -> provisional fallback + review required
    res_amb = client.post('/predict-triage', json={
        'text': 'Something broken near bus stand please check.',
        'embedding': zero_emb
    })
    assert res_amb.status_code == 200
    amb = res_amb.get_json()
    assert amb['requiresReview'] is True
    assert amb['provisionalRuleFallback'] is True

    # 5. Payload validation bounds
    res_bad = client.post('/predict-triage', json={'text': '', 'embedding': zero_emb})
    assert res_bad.status_code == 400
    res_bool = client.post('/predict-triage', json={'text': 'Valid text', 'embedding': [True] * 384})
    assert res_bool.status_code == 400
