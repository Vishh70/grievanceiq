"""
Shared feature extraction and safety guardrail logic for GrievanceIQ Phase 3
self-hosted Severity, Priority, and Multi-Label Hazard Triage.

Used identically during training (train_severity_and_hazard.py) and live
inference (grievanceiq_inference.py) to eliminate training-serving skew.
"""

import re
import numpy as np

HAZARD_KEYS = [
    'exposed_live_wire',
    'flooding_risk',
    'traffic_obstruction',
    'structural_damage',
    'water_contamination',
    'public_health_risk',
    'fallen_tree',
    'accident_risk',
    'fire_risk',
]

HAZARD_DISPLAY_NAMES = {
    'exposed_live_wire': 'Exposed Live Electrical Wire',
    'flooding_risk': 'Flooding Risk',
    'traffic_obstruction': 'Traffic Obstruction',
    'structural_damage': 'Structural Damage / Collapse Risk',
    'water_contamination': 'Water Contamination',
    'public_health_risk': 'Public Health Risk',
    'fallen_tree': 'Fallen Tree Hazard',
    'accident_risk': 'Accident Risk',
    'fire_risk': 'Fire Risk',
}

PRIORITY_ORDER = ['Low', 'Medium', 'High', 'Critical']

NEGATION_PATTERNS = {
    'exposed_live_wire': re.compile(r'\b(no (?:exposed )?(?:live )?wires?|not exposed|wires? are insulated|no electrical hazard|zero sparks?)\b'),
    'fire_risk': re.compile(r'\b(no sparking|without (?:any )?sparking|zero sparks?|no fire|no smoke|not burning)\b'),
    'flooding_risk': re.compile(r'\b(not flooding|no flooding|no waterlogging|road is dry|no standing water)\b'),
    'traffic_obstruction': re.compile(r'\b(traffic is moving|not blocking|road is clear|no blocking|cleared off)\b'),
    'water_contamination': re.compile(r'\b(water is clean|not contaminated|no sewage)\b'),
}

RESOLVED_RE = re.compile(
    r'\b(already (?:cleared|repaired|fixed|resolved|restored|cleaned|removed|patched|disinfected)|was fixed yesterday|was patched and already fixed|repaired this morning|cleaned last week|no longer leaking|now working fine|drains smoothly now)\b'
)

AMPLIFIER_RE = re.compile(
    r'\b(live|sparking|sparks|electrocution|flames|burning|collapse|caving in|sinkhole|open manhole|school|hospital|playground|clinic|collision|near[- ]miss|chest-deep|waist-deep|submerged|burst|sewage|completely out|leaning dangerously|unstable)\b'
)

POSITIVE_PATTERNS = {
    'exposed_live_wire': re.compile(r'\b(live (?:electrical )?wires?|wire(?:s|ing)? (?:is|are|appear to be) exposed|touching electrical wires|exposed live|bare live|hanging live|electrocution|short circuit)\b'),
    'flooding_risk': re.compile(r'\b(flood|flooded|flooding|waterlogging|submerged|rainwater is not clearing|water is collecting|standing water|waterlogged)\b'),
    'traffic_obstruction': re.compile(r'\b(blocking (?:the )?(?:road|traffic|lane|junction|intersection|ambulances)|difficult to pass|signal (?:is )?(?:not working|malfunctioning|stuck|blackout|failed|out)|signals are completely out|traffic congestion|gridlock|jammed)\b'),
    'structural_damage': re.compile(r'\b(leaning dangerously|leaning \d+|tilting dangerously|unstable after heavy rain|collapse|caving in|sinkhole|broken patch|deep (?:sharp-edged )?pothole|drain cover is damaged|open manhole|damaged electricity pole|cracked|dangling dangerously)\b'),
    'water_contamination': re.compile(r'\b(sewer water|sewage|contaminated|foul smell in tap|faintly foul|murky drinking water|dirty tap water|drinking water mixed|yellowish)\b'),
    'public_health_risk': re.compile(r'\b(sewer water|sewage|garbage|household waste|mixed waste|dumped|clogged with waste|stagnant|mosquito|rotting|carcass|foul odor|public health|dumpster)\b'),
    'fallen_tree': re.compile(r'\b(fallen tree|unstable tree|tree branch|uprooted tree|tree is leaning|fallen branch|heavy fallen .* branch|tree limb)\b'),
    'accident_risk': re.compile(r'\b(accident|collision|near[- ]miss|unsafe|dangerous|school|hospital|playground|darkness|dark street|poorly lit|pitch dark|blackout|deep pothole|leaning dangerously|open manhole|exposed)\b'),
    'fire_risk': re.compile(r'\b(fire|burning|flames|smoke|sparking|sparks|ignite|transformer blast|catch fire|smoldering)\b'),
}

VAGUE_PHRASES_RE = re.compile(r'\b(something broken|big problem|civic issue|bad condition|strange sound|looks messy|need municipal help|please check|check please)\b')

STRUCTURED_FEATURE_NAMES = [
    *[f'cue_{k}' for k in HAZARD_KEYS],
    'negation_cue_count',
    'resolved_historical_flag',
    'ambiguity_short_flag',
    'urgency_amplifier_count',
    'text_length_norm',
]


def score_to_priority(score: int) -> str:
    if score >= 8:
        return 'Critical'
    if score >= 6:
        return 'High'
    if score >= 4:
        return 'Medium'
    return 'Low'


def extract_structured_features(text: str) -> np.ndarray:
    """
    Extract 14 deterministic linguistic & safety cue features aligned with text.
    """
    t = (text or '').lower().strip()
    is_resolved = 1.0 if RESOLVED_RE.search(t) else 0.0

    neg_count = 0
    for rx in NEGATION_PATTERNS.values():
        if rx.search(t):
            neg_count += 1

    cues = []
    positive_sum = 0
    for k in HAZARD_KEYS:
        neg_rx = NEGATION_PATTERNS.get(k)
        is_negated = bool(neg_rx and neg_rx.search(t))
        hit = 1.0 if (not is_resolved and not is_negated and POSITIVE_PATTERNS[k].search(t)) else 0.0
        cues.append(hit)
        positive_sum += int(hit)

    words = t.split()
    ambig = 1.0 if (
        VAGUE_PHRASES_RE.search(t) or (len(words) <= 8 and positive_sum == 0 and not is_resolved)
    ) else 0.0

    amplifiers = len(AMPLIFIER_RE.findall(t)) if not is_resolved else 0
    amp_norm = min(amplifiers, 6) / 6.0
    len_norm = min(len(words), 80) / 80.0

    return np.array(cues + [min(neg_count, 5) / 5.0, is_resolved, ambig, amp_norm, len_norm], dtype=np.float32)


def build_feature_matrix(texts, embeddings: np.ndarray) -> np.ndarray:
    """
    Concatenate L2-normalized 384-d MiniLM embeddings with 14 structured features -> (N, 398).
    """
    emb = np.asarray(embeddings, dtype=np.float32)
    if emb.ndim == 1:
        emb = emb.reshape(1, -1)
    struct = np.vstack([extract_structured_features(t) for t in texts])
    return np.hstack([emb, struct]).astype(np.float32)


def analyze_guardrail_context(text: str):
    """
    Inspect explicit negations, resolved/historical cues, and ambiguity cues.
    """
    t = (text or '').lower().strip()
    resolved = bool(RESOLVED_RE.search(t))
    negated_hazards = [k for k, rx in NEGATION_PATTERNS.items() if rx.search(t)]
    words = t.split()
    positive_cues = [k for k in HAZARD_KEYS if k not in negated_hazards and POSITIVE_PATTERNS[k].search(t)]
    ambiguous = bool(VAGUE_PHRASES_RE.search(t) or (len(words) <= 8 and len(positive_cues) == 0 and not resolved))
    return {
        'resolvedHistorical': resolved,
        'negatedHazards': negated_hazards,
        'positiveCueHazards': positive_cues,
        'ambiguousInput': ambiguous,
        'wordCount': len(words),
    }


def apply_triage_guardrails(
    text: str,
    raw_severity: float,
    priority_probs: dict,
    hazard_probs: dict,
    hazard_thresholds: dict,
    upvote_count: int = 0,
):
    """
    Apply auditable safety & uncertainty guardrails on top of learned severity & hazard probabilities.
    Never hides critical safety triggers behind low-confidence suppressions; conversely never fabricates
    critical hazards for resolved or explicitly negated complaints.
    """
    ctx = analyze_guardrail_context(text)
    suppressed_negated = []
    detected_hazards = []
    evidence = []

    for h in HAZARD_KEYS:
        prob = float(hazard_probs.get(h, 0.0))
        thr = float(hazard_thresholds.get(h, 0.5))
        if ctx['resolvedHistorical']:
            continue
        if h in ctx['negatedHazards']:
            if prob >= thr:
                suppressed_negated.append(HAZARD_DISPLAY_NAMES[h])
            continue
        if prob >= thr:
            detected_hazards.append(h)
            evidence.append(f"{HAZARD_DISPLAY_NAMES[h]} (p={prob:.2f})")

    severity_score = int(np.clip(round(float(raw_severity)), 1, 10))
    review_reasons = []
    requires_review = False
    is_provisional_rule_fallback = False

    if ctx['resolvedHistorical']:
        severity_score = min(severity_score, 2)
        priority = 'Low'
        review_reasons.append('resolved_or_historical_phrasing')
        requires_review = True
    elif ctx['ambiguousInput'] and len(detected_hazards) == 0:
        severity_score = int(np.clip(severity_score, 4, 5))
        priority = 'Medium'
        requires_review = True
        is_provisional_rule_fallback = True
        review_reasons.append('ambiguous_or_underspecified_complaint')
    else:
        # Guardrail escalation when explicit life-safety hazard is detected
        if ('exposed_live_wire' in detected_hazards or 'fire_risk' in detected_hazards) and severity_score < 8:
            severity_score = 8
            evidence.append('life_safety_hazard_floor_applied')
        elif 'water_contamination' in detected_hazards and severity_score < 7:
            severity_score = 7
        priority = score_to_priority(severity_score)

    # Preserve existing platform upvote escalation rule
    try:
        if int(upvote_count or 0) >= 5:
            priority = 'Critical'
            severity_score = max(severity_score, 8)
            evidence.append(f'citizen_upvote_escalation (upvotes={int(upvote_count)})')
    except Exception:
        pass

    sorted_p = sorted([float(v) for v in priority_probs.values()], reverse=True)
    top_p = sorted_p[0] if sorted_p else 0.0
    margin = (sorted_p[0] - sorted_p[1]) if len(sorted_p) >= 2 else top_p

    # Low model confidence flags review WITHOUT downgrading urgent safety hazards
    if top_p < 0.55 or margin < 0.15:
        requires_review = True
        review_reasons.append('low_priority_confidence_margin')

    if len(detected_hazards) == 0 and not ctx['resolvedHistorical']:
        t_lower = (text or '').lower()
        if ctx['ambiguousInput']:
            evidence.append('insufficient_specific_hazard_detail')

    return {
        'severityScore': severity_score,
        'priority': priority,
        'detectedHazardKeys': detected_hazards,
        'safetyHazards': [HAZARD_DISPLAY_NAMES[h] for h in detected_hazards],
        'confidence': round(top_p, 4),
        'confidenceMargin': round(margin, 4),
        'requiresReview': requires_review,
        'reviewReasons': sorted(set(review_reasons)),
        'provisionalRuleFallback': is_provisional_rule_fallback,
        'evidence': evidence[:6],
        'guardrails': {
            'resolvedHistorical': ctx['resolvedHistorical'],
            'suppressedNegatedHazards': suppressed_negated,
            'ambiguousInput': ctx['ambiguousInput'],
        },
    }
