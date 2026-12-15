// src/services/mlService.js
// GrievanceIQ — Node.js Client for the Self-Hosted Python ML Inference Service
//
// Communicates with backend/ml/inference/grievanceiq_inference.py for:
//   - Multi-label issue classification (/predict)
//   - Self-hosted severity, hazard & triage inference (/predict-triage)
//   - Multimodal relationship prediction (/predict-relationship)

const axios = require('axios');

let ML_SERVICE_URL = process.env.ML_SERVICE_URL;
let ML_SERVICE_STATUS = 'VERIFIED';
if (!ML_SERVICE_URL || !ML_SERVICE_URL.startsWith('http')) {
  if (process.env.NODE_ENV === 'production') {
    console.warn(`[WARN] ML_SERVICE_URL is missing or invalid: "${ML_SERVICE_URL}". Disabling external ML service.`);
    ML_SERVICE_STATUS = 'NOT_VERIFIED';
    ML_SERVICE_URL = '';
  } else {
    ML_SERVICE_URL = 'http://localhost:5001';
  }
} else {
  ML_SERVICE_URL = ML_SERVICE_URL.replace(/\/$/, '');
}
const ML_SERVICE_TIMEOUT_MS = parseInt(process.env.ML_SERVICE_TIMEOUT_MS || '8000', 10);

const LABEL_TO_ISSUE_TYPE = {
  road_damage_flag:       'Road Damage',
  roadside_flooding_flag: 'Roadside Flooding',
  water_leakage_flag:     'Water Leakage',
  electric_pole_flag:     'Electric Pole',
  streetlight_flag:       'Streetlight',
  traffic_signal_flag:    'Traffic Signal',
  garbage_flag:           'Garbage',
  tree_hazard_flag:       'Tree Hazard',
  drainage_flag:          'Drainage',
};

const LABEL_TO_DEPARTMENT = {
  road_damage_flag:       'Road Department',
  roadside_flooding_flag: 'Drainage Department',
  water_leakage_flag:     'Water Department',
  electric_pole_flag:     'Electricity Department',
  streetlight_flag:       'Electricity Department',
  traffic_signal_flag:    'Traffic Department',
  garbage_flag:           'Sanitation Department',
  tree_hazard_flag:       'Garden Department',
  drainage_flag:          'Drainage Department',
};

function buildAuthHeaders() {
  const headers = {};
  if (process.env.ML_SERVICE_SECRET) {
    headers['Authorization'] = `Bearer ${process.env.ML_SERVICE_SECRET}`;
  }
  return headers;
}

/**
 * Checks whether the Python ML inference service is reachable and models are loaded.
 * @returns {Promise<boolean>}
 */
async function isMLServiceAvailable() {
  if (ML_SERVICE_STATUS === 'NOT_VERIFIED' || !ML_SERVICE_URL) {
    return false;
  }
  try {
    const res = await axios.get(`${ML_SERVICE_URL}/health`, {
      timeout: 2000
    });
    return res.status === 200 && res.data.model_loaded === true;
  } catch {
    return false;
  }
}

/**
 * Sends text, compatible 384-dim MiniLM embedding, and metadata to POST /predict-triage.
 * Fails loudly when the ML service is unavailable so the worker never silently commits
 * fabricated triage results.
 */
async function predictTriage(text, embedding, metadata = {}) {
  if (!text || typeof text !== 'string' || text.trim().length === 0) {
    throw new Error('Invalid or empty complaint text for triage.');
  }
  if (!Array.isArray(embedding) || embedding.length !== 384) {
    throw new Error('Invalid or missing embedding. Expected 384-dimensional array.');
  }
  if (ML_SERVICE_STATUS === 'NOT_VERIFIED' || !ML_SERVICE_URL) {
    throw new Error('ML Service unavailable: ML_SERVICE_URL is not configured or verified.');
  }

  try {
    const response = await axios.post(
      `${ML_SERVICE_URL}/predict-triage`,
      { text: text.trim(), embedding, metadata },
      { timeout: ML_SERVICE_TIMEOUT_MS, headers: buildAuthHeaders() }
    );

    const data = response.data || {};
    const issueLabels = Array.isArray(data.issueLabels) ? data.issueLabels : [];
    const issueTypes = [...new Set(issueLabels.map(l => LABEL_TO_ISSUE_TYPE[l]).filter(Boolean))];
    const departments = [...new Set(issueLabels.map(l => LABEL_TO_DEPARTMENT[l]).filter(Boolean))];

    return {
      ...data,
      issueLabels,
      issueTypes,
      departments,
      serviceAvailable: true
    };
  } catch (err) {
    const status = err.response?.status;
    const msg = err.response?.data?.error || err.code || err.message;
    console.error(`[ML] Self-hosted triage service error (${status || 'network'}): ${msg}`);
    throw new Error(`ML Triage Service unavailable: ${msg}`);
  }
}

/**
 * Sends a 384-dim embedding to the Python ML service and returns
 * the predicted issue labels and their per-label probabilities.
 */
async function predictIssueLabels(embedding, text = '') {
  if (!embedding || embedding.length !== 384) {
    throw new Error('Invalid or missing embedding. Expected 384-dimensional array.');
  }

  if (ML_SERVICE_STATUS === 'NOT_VERIFIED' || !ML_SERVICE_URL) {
    return {
      labels: [],
      issueTypes: [],
      probabilities: {},
      departments: [],
      serviceAvailable: false,
      status: 'not_verified',
      message: 'External ML service could not be verified in the current environment.'
    };
  }

  try {
    const response = await axios.post(
      `${ML_SERVICE_URL}/predict`,
      { embedding, text },
      { timeout: ML_SERVICE_TIMEOUT_MS, headers: buildAuthHeaders() }
    );

    if (response.data.model_loaded !== true) {
      throw new Error('Model not loaded on inference server');
    }

    const { labels = [], probabilities = {}, fallback_used = false, fallback_metadata = null } = response.data;
    if (!Array.isArray(labels)) {
      throw new Error('Expected labels array from Python service');
    }

    const issueTypes = [...new Set(labels.map(l => LABEL_TO_ISSUE_TYPE[l]).filter(Boolean))];
    const departments = [...new Set(labels.map(l => LABEL_TO_DEPARTMENT[l]).filter(Boolean))];

    return {
      labels,
      issueTypes,
      probabilities,
      departments,
      fallbackUsed: fallback_used,
      fallbackMetadata: fallback_metadata,
      serviceAvailable: true,
    };
  } catch (err) {
    console.error('[ML] trained multi-label model unavailable:', err.code || err.message);
    throw new Error(`ML Service unavailable: ${err.message}`);
  }
}

const LABEL_DESCRIPTIONS = {
  road_damage_flag:       'Road surface damage (potholes, cracks)',
  roadside_flooding_flag: 'Roadside or surface flooding',
  water_leakage_flag:     'Water pipeline leakage',
  electric_pole_flag:     'Electric pole damage or hazard',
  streetlight_flag:       'Streetlight outage or damage',
  traffic_signal_flag:    'Traffic signal malfunction',
  garbage_flag:           'Uncollected garbage or waste',
  tree_hazard_flag:       'Fallen or hazardous tree',
  drainage_flag:          'Drainage blockage or overflow',
};

module.exports = {
  predictTriage,
  predictIssueLabels,
  isMLServiceAvailable,
  LABEL_TO_ISSUE_TYPE,
  LABEL_TO_DEPARTMENT,
  LABEL_DESCRIPTIONS,
  ML_SERVICE_URL,
};
