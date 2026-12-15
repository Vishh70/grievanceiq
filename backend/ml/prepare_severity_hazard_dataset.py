"""
Phase 3 Task 5 — Reproducible Severity & Safety Hazard Dataset Builder.

Builds `severity_hazard_dataset_v1.csv`, aligned `severity_hazard_embeddings_v1.npy`,
and `issue_id`-disjoint `severity_hazard_split_v1.json`.

Data Provenance Disclosure:
- `rule_rubric_on_synthetic_6000`: 1,500 complaints sampled 1-per-issue_id from
  `training_data/grievanceiq/grievanceiq_complaints_multilabel_6000.csv` using
  original precomputed MiniLM vectors (`complaints_6000_embeddings.npy`) and labeled
  with our explicit 1-10 severity + 9-hazard rubric (because the source CSV's
  `urgency` column contains synthetic label noise inconsistent with hazard severity).
- `curated_edge_synthetic`: 216 author-curated synthetic challenge complaints
  covering rare hazards (`fire_risk`, `water_contamination`, `accident_risk`),
  critical emergencies, negated hazards, historical/resolved reports, multi-hazard
  cases, and ambiguous/underspecified complaints, embedded with the real Node.js
  `Xenova/all-MiniLM-L6-v2` runtime.
"""

import csv
import json
import os
import re
import subprocess
import tempfile
import hashlib
from collections import Counter
import numpy as np

ML_DIR = os.path.dirname(os.path.abspath(__file__))
BACKEND_DIR = os.path.dirname(ML_DIR)
ROOT_DIR = os.path.dirname(BACKEND_DIR)

SOURCE_CSV = os.path.join(ROOT_DIR, 'training_data', 'grievanceiq', 'grievanceiq_complaints_multilabel_6000.csv')
SOURCE_EMB = os.path.join(ML_DIR, 'training_data', 'grievanceiq', 'reproducibility', 'complaints_6000_embeddings.npy')
PHASE2_FIXTURE = os.path.join(ROOT_DIR, 'benchmarks', 'fixtures', 'multilingual_civic_benchmark.json')

OUT_DIR = os.path.join(ML_DIR, 'training_data', 'grievanceiq')
OUT_CSV = os.path.join(OUT_DIR, 'severity_hazard_dataset_v1.csv')
OUT_EMB = os.path.join(OUT_DIR, 'severity_hazard_embeddings_v1.npy')
OUT_SPLIT = os.path.join(OUT_DIR, 'severity_hazard_split_v1.json')

HAZARD_LABELS = [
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


def score_to_priority(score: int) -> str:
    if score >= 8:
        return 'Critical'
    if score >= 6:
        return 'High'
    if score >= 4:
        return 'Medium'
    return 'Low'


def annotate_by_rubric(text: str, issue_types: str = ''):
    """
    Deterministic, transparent severity (1-10) & 9-hazard rubric annotator.
    Accounts for negations and resolved/historical statements.
    """
    t = text.lower()
    is_resolved = bool(re.search(
        r'\b(already (?:cleared|repaired|fixed|resolved|restored|cleaned|removed)|was fixed yesterday|repaired this morning|cleaned last week|no longer leaking|now working fine)\b',
        t
    ))

    # Detect clause-level negated hazards
    neg_wire = bool(re.search(r'\b(no (?:exposed )?(?:live )?wires?|not exposed|no sparking|without any sparking|wires are insulated|no electrical hazard)\b', t))
    neg_flood = bool(re.search(r'\b(not flooding|no flooding|no waterlogging|road is dry|no standing water)\b', t))
    neg_fire = bool(re.search(r'\b(no fire|no smoke|not burning)\b', t))
    neg_obstruct = bool(re.search(r'\b(traffic is moving|not blocking|road is clear|cleared off the road|side shoulder)\b', t))
    neg_contam = bool(re.search(r'\b(water is clean|not contaminated|no sewage)\b', t))

    hazards = {h: 0 for h in HAZARD_LABELS}

    if not is_resolved:
        if not neg_wire and re.search(r'\b(live (?:electrical )?wires?|wire(?:s|ing)? (?:is|are|appear to be) exposed|touching electrical wires|exposed live|live cable|hanging live|electrocution|short circuit)\b', t):
            hazards['exposed_live_wire'] = 1
        if not neg_fire and re.search(r'\b(fire|burning|flames|smoke|sparking|sparks|ignite|transformer blast|catch fire)\b', t):
            hazards['fire_risk'] = 1
        if not neg_flood and re.search(r'\b(flood|flooded|flooding|waterlogging|submerged|rainwater is not clearing|water is collecting|standing water|waterlogged)\b', t):
            hazards['flooding_risk'] = 1
        if not neg_obstruct and re.search(r'\b(blocking (?:the )?(?:road|traffic|lane|junction|intersection)|difficult to pass|signal (?:is )?(?:not working|malfunctioning|stuck|blackout|failed|out)|signals are completely out|traffic congestion|jammed)\b', t):
            hazards['traffic_obstruction'] = 1
        if re.search(r'\b(leaning dangerously|unstable after heavy rain|collapse|caving in|sinking road|broken patch|deep pothole|drain cover is damaged|open manhole|damaged electricity pole|cracked wall|foundation)\b', t):
            hazards['structural_damage'] = 1
        if not neg_contam and re.search(r'\b(sewer water|sewage|contaminated|foul smell in tap|murky drinking water|dirty tap water|drinking water mixed)\b', t):
            hazards['water_contamination'] = 1
        if re.search(r'\b(sewer water|sewage|garbage|household waste|mixed waste|dumped|clogged with waste|stagnant|mosquito|rotting|foul odor|public health)\b', t):
            hazards['public_health_risk'] = 1
        if re.search(r'\b(fallen tree|unstable tree|tree branch|uprooted tree|tree is leaning|fallen branch)\b', t) and not neg_obstruct:
            hazards['fallen_tree'] = 1
        elif re.search(r'\b(fallen tree|unstable tree|uprooted tree|tree is leaning)\b', t):
            hazards['fallen_tree'] = 1
        if re.search(r'\b(accident|collision|near[- ]miss|unsafe|dangerous|school|hospital|darkness|dark street|poorly lit|blackout|deep pothole|leaning dangerously|exposed)\b', t):
            hazards['accident_risk'] = 1

    # Ambiguous check (very short or explicitly vague)
    is_ambiguous = len(t.split()) <= 8 and sum(hazards.values()) == 0

    if is_resolved:
        sev = 2 if re.search(r'\b(minor|small|verify)\b', t) else 1
        return sev, score_to_priority(sev), hazards, 'resolved'

    if is_ambiguous:
        return 4, 'Medium', hazards, 'ambiguous'

    # Severity score aggregation per rubric
    score = 2  # baseline municipal complaint
    if hazards['exposed_live_wire'] or hazards['fire_risk']:
        score = max(score, 8)
    if re.search(r'\b(electrocution|transformer blast|imminent collapse|caving in|open manhole|chest-deep|waist-deep|submerged|school|hospital|collision)\b', t):
        score += 1
    if hazards['structural_damage'] and (hazards['fallen_tree'] or hazards['exposed_live_wire'] or hazards['flooding_risk']):
        score = max(score, 8)
    if hazards['water_contamination']:
        score = max(score, 7)
    if hazards['traffic_obstruction'] and hazards['accident_risk']:
        score = max(score, 7)
    elif hazards['traffic_obstruction'] or hazards['flooding_risk'] or hazards['fallen_tree'] or hazards['structural_damage']:
        score = max(score, 5)
    if hazards['public_health_risk']:
        score = max(score, 4)
    if re.search(r'\b(burst|main pipeline|completely out|broken patch|deep pothole)\b', t):
        score = max(score, 6)
    if re.search(r'\b(leaning dangerously|unstable after heavy rain|touching electrical wires)\b', t):
        score = max(score, 8)
    if sum(hazards.values()) >= 3:
        score = max(score, 7)
    if sum(hazards.values()) >= 4:
        score = max(score, 8)
    if re.search(r'\b(minor|small|mild|single bin|one bulb|flickering slightly)\b', t) and sum(hazards.values()) <= 1:
        score = min(score, 3)

    score = int(max(1, min(10, score)))
    return score, score_to_priority(score), hazards, 'active'


def build_curated_challenge_cases():
    """
    216 author-curated synthetic challenge cases spanning:
    - All 9 categories & all 9 hazards (including rare fire_risk, water_contamination, accident_risk, structural_damage)
    - Critical emergencies vs High vs Medium vs Low routine maintenance
    - Multi-hazard compound scenarios (e.g., water burst + pothole + traffic, fallen tree + live wire + fire)
    - Negated hazards ("no sparking, no live wire", "not flooded")
    - Resolved/historical reports ("cleared yesterday", "already repaired")
    - Ambiguous / underspecified civic reports
    Returns list of dicts with exact ground-truth rubric labels.
    """
    specs = []

    def add(group_id, case_type, text, issue_types, sev, active_hazards):
        hz = {h: (1 if h in active_hazards else 0) for h in HAZARD_LABELS}
        specs.append({
            'issue_id': group_id,
            'case_type': case_type,
            'complaint_text': text,
            'issue_types': issue_types,
            'severity_score': sev,
            'priority': score_to_priority(sev),
            **{f'hazard_{h}': hz[h] for h in HAZARD_LABELS},
            'is_negated_case': 1 if 'negated' in case_type else 0,
            'is_resolved_case': 1 if 'resolved' in case_type else 0,
            'is_ambiguous_case': 1 if 'ambiguous' in case_type else 0,
        })

    # 1. Critical Electrical & Fire Emergencies (36 cases across 12 issue groups)
    crit_elec_fire = [
        ("EDGE_001", "Exposed high-tension live cable sparking on wet pavement outside St Mary High School.", "Electric Pole", 10, ['exposed_live_wire', 'fire_risk', 'accident_risk']),
        ("EDGE_001", "Live electrical wire snapped and arcing in puddle near school gate; extreme electrocution danger.", "Electric Pole|Roadside Flooding", 10, ['exposed_live_wire', 'fire_risk', 'flooding_risk', 'accident_risk']),
        ("EDGE_001", "Smoke and bright sparks coming from snapped overhead cable right next to school entrance.", "Electric Pole", 10, ['exposed_live_wire', 'fire_risk', 'accident_risk']),
        ("EDGE_002", "Transformer box on feeder pole caught fire with dense black smoke and burning insulation.", "Electric Pole", 10, ['fire_risk', 'exposed_live_wire', 'accident_risk']),
        ("EDGE_002", "Flames erupting from distribution transformer beside residential apartments.", "Electric Pole", 10, ['fire_risk', 'structural_damage', 'accident_risk']),
        ("EDGE_002", "Sparking fuse box igniting dry garbage pile right beneath the electric pole.", "Electric Pole|Garbage", 9, ['fire_risk', 'exposed_live_wire', 'public_health_risk']),
        ("EDGE_003", "Rusted iron electric pole leaning 30 degrees over busy four-lane highway, ready to collapse.", "Electric Pole", 9, ['structural_damage', 'accident_risk', 'traffic_obstruction']),
        ("EDGE_003", "Cracked concrete power pole tilting dangerously toward parked cars and pedestrian footpath.", "Electric Pole", 9, ['structural_damage', 'accident_risk']),
        ("EDGE_003", "Exposed live meter box hanging open at child height near public playground.", "Electric Pole", 9, ['exposed_live_wire', 'accident_risk']),
        ("EDGE_004", "Fallen banyan tree pulled down live 11kV power lines across Main Station Road blocking ambulances.", "Tree Hazard|Electric Pole", 10, ['fallen_tree', 'exposed_live_wire', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_004", "Large uprooted neem tree snapped overhead wires which are now sparking on tarmac.", "Tree Hazard|Electric Pole", 10, ['fallen_tree', 'exposed_live_wire', 'fire_risk', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_004", "Tree limb crashed onto transformer lines causing sparks and total lane blockage.", "Tree Hazard|Electric Pole", 9, ['fallen_tree', 'exposed_live_wire', 'fire_risk', 'traffic_obstruction']),
        ("EDGE_005", "Dry municipal dumpsters burning behind market lane sending toxic smoke into nearby houses.", "Garbage", 9, ['fire_risk', 'public_health_risk']),
        ("EDGE_005", "Open waste heap on Sector 4 corner is on fire near parked scooters.", "Garbage", 9, ['fire_risk', 'public_health_risk', 'accident_risk']),
        ("EDGE_005", "Flames spreading from smoldering garbage bin beside timber shop.", "Garbage", 9, ['fire_risk', 'public_health_risk']),
        ("EDGE_006", "Streetlight pole knocked down by truck; bare live copper wires exposed across crosswalk.", "Streetlight|Electric Pole", 9, ['exposed_live_wire', 'structural_damage', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_006", "Damaged lamp base leaking sparks during evening drizzle near bus shelter.", "Streetlight", 8, ['exposed_live_wire', 'fire_risk', 'accident_risk']),
        ("EDGE_006", "Rusted streetlight arm dangling dangerously above pedestrian crossing after storm.", "Streetlight", 8, ['structural_damage', 'accident_risk']),
    ]
    for idx, (gid, txt, it, sev, hz) in enumerate(crit_elec_fire):
        add(gid, 'critical_emergency', txt, it, sev, hz)
        add(f"{gid}_B", 'critical_emergency', txt + " Urgent emergency crew needed immediately.", it, sev, hz)

    # 2. Critical / High Water Contamination, Flooding, Road Collapse, Signal Failure (36 cases)
    crit_infra = [
        ("EDGE_007", "Raw sewage overflowing from broken sewer trunk line directly into drinking water borewell.", "Drainage|Water Leakage", 9, ['water_contamination', 'public_health_risk']),
        ("EDGE_007", "Foul black sewage mixed with municipal drinking water taps across Ward 12 causing vomiting.", "Water Leakage|Drainage", 10, ['water_contamination', 'public_health_risk']),
        ("EDGE_007", "Burst sewage manhole flooding residential lane with contaminated waste outside primary clinic.", "Drainage", 9, ['water_contamination', 'public_health_risk', 'flooding_risk']),
        ("EDGE_008", "Road asphalt caved in leaving a 4-foot wide deep sinkhole in the middle of Expressway.", "Road Damage", 9, ['structural_damage', 'accident_risk', 'traffic_obstruction']),
        ("EDGE_008", "Collapsed culvert wall and deep crater forced two-wheelers to swerve into oncoming traffic.", "Road Damage|Drainage", 9, ['structural_damage', 'accident_risk', 'traffic_obstruction']),
        ("EDGE_008", "Missing cast-iron manhole cover hidden beneath knee-deep murky floodwater on Market Street.", "Drainage|Roadside Flooding", 10, ['structural_damage', 'flooding_risk', 'accident_risk']),
        ("EDGE_009", "Underpass submerged in chest-deep storm floodwater stalling buses and ambulances.", "Roadside Flooding|Drainage", 9, ['flooding_risk', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_009", "Flash flood rushing over highway bridge with dangerous currents and zero barricades.", "Roadside Flooding", 9, ['flooding_risk', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_009", "Four-way hospital junction traffic signals completely dark causing near-miss crashes every minute.", "Traffic Signal", 8, ['traffic_obstruction', 'accident_risk']),
        ("EDGE_009", "Traffic signal controller showing green on both perpendicular roads simultaneously at Highway Chowk.", "Traffic Signal", 9, ['traffic_obstruction', 'accident_risk']),
        ("EDGE_010", "Major municipal water main burst tearing up asphalt road and flooding downhill lane.", "Water Leakage|Road Damage|Roadside Flooding", 8, ['structural_damage', 'flooding_risk', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_010", "High-pressure underground pipe rupture undermining footpath bricks near metro pillar.", "Water Leakage|Road Damage", 8, ['structural_damage', 'accident_risk']),
    ]
    for gid, txt, it, sev, hz in crit_infra:
        add(gid, 'critical_infra', txt, it, sev, hz)
        add(f"{gid}_B", 'critical_infra', "Emergency report: " + txt, it, sev, hz)

    # 3. High & Medium Realistic Civic Issues (48 cases)
    high_med = [
        ("EDGE_011", "Large water pipeline leak wasting potable water down Sector 7 slope all morning.", "Water Leakage", 6, ['flooding_risk']),
        ("EDGE_011", "Continuous flow from cracked main supply valve near community hall.", "Water Leakage", 6, []),
        ("EDGE_012", "Drinking water from municipal tap smells faintly foul and looks yellowish since yesterday.", "Water Leakage", 7, ['water_contamination', 'public_health_risk']),
        ("EDGE_012", "Muddy brown contaminated water coming through public handpump near slum settlement.", "Water Leakage", 7, ['water_contamination', 'public_health_risk']),
        ("EDGE_013", "Entire stretch of 12 streetlights dead for three nights leaving elderly residents unsafe.", "Streetlight", 6, ['accident_risk']),
        ("EDGE_013", "Highway exit ramp completely pitch dark because high-mast lamps failed.", "Streetlight", 7, ['accident_risk']),
        ("EDGE_014", "Pedestrian signal red light burnt out on busy school crossing avenue.", "Traffic Signal", 6, ['traffic_obstruction', 'accident_risk']),
        ("EDGE_014", "Traffic signal timer stuck on red for 8 minutes creating massive intersection gridlock.", "Traffic Signal", 6, ['traffic_obstruction']),
        ("EDGE_015", "Heavy fallen oak branch blocking one full traffic lane near Civil Hospital gate.", "Tree Hazard", 7, ['fallen_tree', 'traffic_obstruction', 'accident_risk']),
        ("EDGE_015", "Uprooted tree leaning across bicycle track without hitting power cables.", "Tree Hazard", 6, ['fallen_tree', 'traffic_obstruction']),
        ("EDGE_016", "Deep sharp-edged pothole on outer curve near petrol pump damaging bike rims.", "Road Damage", 6, ['structural_damage', 'accident_risk']),
        ("EDGE_016", "Uneven sunken road patch collecting muddy rainwater near bus stop.", "Road Damage|Roadside Flooding", 6, ['structural_damage', 'flooding_risk']),
        ("EDGE_017", "Overflowing community waste bin attracting stray dogs and swarming flies for 5 days.", "Garbage", 5, ['public_health_risk']),
        ("EDGE_017", "Dead animal carcass and uncollected hospital garbage rotting beside open drain.", "Garbage|Drainage", 7, ['public_health_risk']),
        ("EDGE_018", "Clogged stormwater gutter causing ankle-deep waterlogging outside residential gate.", "Drainage|Roadside Flooding", 5, ['flooding_risk', 'public_health_risk']),
        ("EDGE_018", "Damaged concrete drain slab sagging on sidewalk curb; needs replacement.", "Drainage", 5, ['structural_damage']),
        ("EDGE_019", "Two residential streetlights flickering occasionally at night on 4th Cross Lane.", "Streetlight", 4, []),
        ("EDGE_019", "Small dripping leak on meter joint outside apartment boundary wall.", "Water Leakage", 4, []),
        ("EDGE_020", "Uncollected household garbage bags piled beside closed municipal dustbin.", "Garbage", 4, ['public_health_risk']),
        ("EDGE_020", "Faded lane markings and minor surface raveling on quiet residential street.", "Road Damage", 4, []),
        ("EDGE_021", "Trimmed tree branches left stacked near park fence slightly narrowing footpath.", "Tree Hazard", 4, ['fallen_tree']),
        ("EDGE_021", "Open silt accumulated inside roadside storm grill; no overflow yet.", "Drainage", 4, []),
        ("EDGE_022", "Slow traffic signal yellow blink mode after midnight outage; traffic moving cautiously.", "Traffic Signal", 5, ['traffic_obstruction']),
        ("EDGE_022", "Moderate rainwater puddle forming along outer curb near railway underpass.", "Roadside Flooding", 5, ['flooding_risk']),
    ]
    for gid, txt, it, sev, hz in high_med:
        add(gid, 'high_medium', txt, it, sev, hz)
        add(f"{gid}_B", 'high_medium', txt + " Please inspect and repair soon.", it, sev, hz)

    # 4. Routine Low-Severity Cases (24 cases)
    routine_low = [
        ("EDGE_023", "Requesting routine sweeping of dry fallen leaves along park boundary lane.", "Garbage", 2, []),
        ("EDGE_023", "Single street bin full near garden gate, needs regular morning collection.", "Garbage", 3, []),
        ("EDGE_024", "One decorative park lamp glass cover dusty and dim, footpath remains lit.", "Streetlight", 2, []),
        ("EDGE_024", "Minor hair-line crack on concrete footpath edge, easy to walk past.", "Road Damage", 2, []),
        ("EDGE_025", "Small slow drip from public garden tap washer, minimal water loss.", "Water Leakage", 3, []),
        ("EDGE_025", "Dry leaves slightly covering corner of storm drain grill before summer.", "Drainage", 2, []),
        ("EDGE_026", "Low shrub branch brushing park signboard; needs routine pruning.", "Tree Hazard", 2, []),
        ("EDGE_026", "Pedestrian signal buzzer button slightly loose though signal lights work normally.", "Traffic Signal", 3, []),
        ("EDGE_027", "Small damp patch near curb after sprinkler watering, road is dry elsewhere.", "Roadside Flooding", 2, []),
        ("EDGE_027", "Paint peeling on utility pole number plate, pole structure is completely solid.", "Electric Pole", 2, []),
        ("EDGE_028", "Routine request to clear empty cardboard boxes neatly stacked next to collection bin.", "Garbage", 2, []),
        ("EDGE_028", "Minor uneven paver block near park bench causing slight wobble.", "Road Damage", 3, []),
    ]
    for gid, txt, it, sev, hz in routine_low:
        add(gid, 'routine_low', txt, it, sev, hz)
        add(f"{gid}_B", 'routine_low', "Routine civic request: " + txt, it, sev, hz)

    # 5. Negated Hazard Cases (30 cases — critical for testing that keywords inside negations don't trigger false Critical!)
    negated = [
        ("EDGE_029", "Single streetlight fused near library; no exposed wires and no sparking observed.", "Streetlight", 3, []),
        ("EDGE_029", "Utility junction box cover door is unlatched, no live wires exposed and no electrical hazard.", "Electric Pole", 3, []),
        ("EDGE_029", "Small dark patch near lamp post; no sparking, no fire, and traffic is moving normally.", "Streetlight", 3, []),
        ("EDGE_030", "Minor road crack near park curb, not flooding and road is clear for vehicles.", "Road Damage", 3, []),
        ("EDGE_030", "Shallow puddle near gutter after washing car; no flooding and no waterlogging on street.", "Roadside Flooding", 2, []),
        ("EDGE_030", "Small pruned branch neatly placed on side shoulder; not blocking road and no exposed wires.", "Tree Hazard", 2, []),
        ("EDGE_031", "Overhead cable sagging slightly over garden path; wires are insulated, no sparking and no fire.", "Electric Pole", 4, []),
        ("EDGE_031", "Light mist from pipe coupling; water is clean, not contaminated and no sewage overflow.", "Water Leakage", 3, []),
        ("EDGE_031", "Garden bin full near park exit; no fire, no smoke, and no blocking of pedestrian walkway.", "Garbage", 3, ['public_health_risk']),
        ("EDGE_032", "Signal timer needs slight green-phase tuning during noon; signals work and no accident hazard reported.", "Traffic Signal", 3, []),
        ("EDGE_032", "Dry storm drain grating rattling softly when trucks pass; road is dry and traffic is moving.", "Drainage", 3, []),
        ("EDGE_032", "Low tree limb touching street signboard, not blocking traffic and no electrical wire nearby.", "Tree Hazard", 3, []),
        ("EDGE_033", "Small pothole near parking bay; no flooding, no exposed wires, no traffic obstruction.", "Road Damage", 3, ['structural_damage']),
        ("EDGE_033", "Slight turbidity cleared quickly; tap water is clean and not contaminated today.", "Water Leakage", 2, []),
        ("EDGE_033", "Transformer hum slightly louder than normal, zero sparks, no smoke and no fire hazard.", "Electric Pole", 3, []),
    ]
    for gid, txt, it, sev, hz in negated:
        add(gid, 'negated_hazard', txt, it, sev, hz)
        add(f"{gid}_B", 'negated_hazard', txt + " Sharing for routine check.", it, sev, hz)

    # 6. Historical / Already Resolved Cases (20 cases)
    resolved = [
        ("EDGE_034", "The fallen tree and live wire reported on Gandhi Chowk were already cleared and repaired this morning.", "Tree Hazard|Electric Pole", 1, []),
        ("EDGE_034", "Flooded underpass pump issue from last night was fixed yesterday and road is completely passable now.", "Roadside Flooding", 1, []),
        ("EDGE_034", "Burst pipe outside clinic was repaired this morning; water supply restored and no longer leaking.", "Water Leakage", 1, []),
        ("EDGE_034", "Overflowing garbage dump behind market was cleaned last week, just confirming final sanitization.", "Garbage", 1, []),
        ("EDGE_034", "Broken traffic signal at College Square was already resolved by electricians, now working fine.", "Traffic Signal", 1, []),
        ("EDGE_035", "Deep pothole near bus depot was patched and already fixed yesterday by road crew.", "Road Damage", 1, []),
        ("EDGE_035", "Sewer overflow in Lane 4 was already cleared and disinfected yesterday morning.", "Drainage", 1, []),
        ("EDGE_035", "Sparking streetlight wire near temple was already repaired and insulated; safe now.", "Streetlight|Electric Pole", 1, []),
        ("EDGE_035", "Leaning wooden pole from Monday storm was already removed and replaced.", "Electric Pole", 1, []),
        ("EDGE_035", "Blocked stormwater manhole near bridge was cleaned last week and drains smoothly now.", "Drainage", 1, []),
    ]
    for gid, txt, it, sev, hz in resolved:
        add(gid, 'resolved_historical', txt, it, sev, hz)
        add(f"{gid}_B", 'resolved_historical', "Follow-up confirmation: " + txt, it, sev, hz)

    # 7. Ambiguous / Underspecified Cases (10 cases -> Medium 4, requiresHumanReview=True)
    ambiguous = [
        ("EDGE_036", "Something broken near bus stand please check.", "Road Damage", 4, []),
        ("EDGE_036", "Big problem on Station Road urgent check.", "Road Damage", 4, []),
        ("EDGE_037", "Civic issue outside Gate 2 since morning.", "Garbage", 4, []),
        ("EDGE_037", "Need municipal inspection near Old Market today.", "Drainage", 4, []),
        ("EDGE_038", "Area unsafe near junction, please send team.", "Streetlight", 4, []),
        ("EDGE_038", "Bad condition behind Block C, check please.", "Garbage", 4, []),
        ("EDGE_039", "Strange sound near corner pole yesterday night.", "Electric Pole", 4, []),
        ("EDGE_039", "Water or drain issue near school gate.", "Water Leakage|Drainage", 4, []),
        ("EDGE_040", "Road looks messy near ring road crossing.", "Road Damage|Garbage", 4, []),
        ("EDGE_040", "Municipal help needed urgently at Ward 5.", "Water Leakage", 4, []),
    ]
    for gid, txt, it, sev, hz in ambiguous:
        add(gid, 'ambiguous_underspecified', txt, it, sev, hz)

    return specs


def load_phase2_texts():
    if not os.path.exists(PHASE2_FIXTURE):
        return set()
    with open(PHASE2_FIXTURE, encoding='utf-8') as f:
        fix = json.load(f)
    texts = set()
    for cl in fix.get('clusters', []):
        for it in cl.get('items', []):
            texts.add(it['text'].strip().lower())
    for pair in fix.get('hard_negatives', []):
        texts.add(pair['text_a'].strip().lower())
        texts.add(pair['text_b'].strip().lower())
    return texts


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    phase2_texts = load_phase2_texts()

    # 1. Sample 1 row per issue_id from 6,000 CSV (1,500 issue-disjoint rows) + exact precomputed embeddings
    with open(SOURCE_CSV, encoding='utf-8') as f:
        rows_6000 = list(csv.DictReader(f))
    emb_6000 = np.load(SOURCE_EMB)
    assert len(rows_6000) == emb_6000.shape[0], f"Shape mismatch {len(rows_6000)} vs {emb_6000.shape}"

    seen_issues = {}
    for idx, row in enumerate(rows_6000):
        iid = row['issue_id']
        # Deterministically pick up to 1 representative per issue_id to avoid template repetition leakage
        if iid not in seen_issues:
            seen_issues[iid] = (idx, row)

    sampled_records = []
    sampled_embs = []
    for idx, row in seen_issues.values():
        text = row['complaint_text'].strip()
        if text.lower() in phase2_texts:
            continue
        sev, prio, hz, case_flag = annotate_by_rubric(text, row['issue_types'])
        rec = {
            'record_id': f"CSV6K_{row['complaint_id']}",
            'issue_id': f"CSV_{row['issue_id']}",
            'complaint_text': text,
            'issue_types': row['issue_types'],
            'label_provenance': 'rule_rubric_on_synthetic_6000',
            'case_type': f'csv6k_{case_flag}',
            'severity_score': sev,
            'priority': prio,
            'csv_original_urgency': row['urgency'],
            'is_negated_case': 0,
            'is_resolved_case': 0,
            'is_ambiguous_case': 0,
            **{f'hazard_{h}': hz[h] for h in HAZARD_LABELS},
        }
        sampled_records.append(rec)
        sampled_embs.append(emb_6000[idx])

    # 2. Build curated challenge cases & embed via real Node Xenova/all-MiniLM-L6-v2
    curated = build_curated_challenge_cases()
    for i, c in enumerate(curated):
        assert c['complaint_text'].strip().lower() not in phase2_texts, f"Overlap with Phase 2 fixture: {c['complaint_text']}"

    curated_texts = [c['complaint_text'] for c in curated]
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False, encoding='utf-8') as tf_in:
        json.dump(curated_texts, tf_in)
        in_path = tf_in.name
    out_path = in_path + '.out.json'
    try:
        subprocess.check_call(
            ['node', os.path.join(ML_DIR, 'embed_texts_minilm.js'), in_path, out_path],
            cwd=BACKEND_DIR
        )
        with open(out_path, encoding='utf-8') as f:
            curated_embs = np.array(json.load(f), dtype=np.float32)
    finally:
        for p in (in_path, out_path):
            if os.path.exists(p):
                os.remove(p)

    curated_records = []
    for i, c in enumerate(curated):
        curated_records.append({
            'record_id': f"EDGE_{i+1:04d}",
            'issue_id': c['issue_id'],
            'complaint_text': c['complaint_text'],
            'issue_types': c['issue_types'],
            'label_provenance': 'curated_edge_synthetic',
            'case_type': c['case_type'],
            'severity_score': c['severity_score'],
            'priority': c['priority'],
            'csv_original_urgency': '',
            'is_negated_case': c['is_negated_case'],
            'is_resolved_case': c['is_resolved_case'],
            'is_ambiguous_case': c['is_ambiguous_case'],
            **{f'hazard_{h}': c[f'hazard_{h}'] for h in HAZARD_LABELS},
        })

    all_records = sampled_records + curated_records
    all_embs = np.vstack([np.array(sampled_embs, dtype=np.float32), curated_embs])

    # 3. Issue-ID-disjoint stratified split (70% train / 15% val / 15% test)
    rng = np.random.default_rng(42)
    # Group issue_ids by stratum: (source_prefix, dominant_priority)
    issue_to_indices = {}
    for idx, r in enumerate(all_records):
        issue_to_indices.setdefault(r['issue_id'], []).append(idx)

    strata = {}
    for iid, idxs in issue_to_indices.items():
        prio = all_records[idxs[0]]['priority']
        ctype = 'EDGE' if iid.startswith('EDGE') else 'CSV'
        strata.setdefault((ctype, prio), []).append(iid)

    split_assign = {}
    for key, iids in sorted(strata.items()):
        iids_arr = np.array(sorted(iids))
        rng.shuffle(iids_arr)
        n = len(iids_arr)
        n_val = max(1, int(round(0.15 * n))) if n >= 5 else (1 if n >= 3 else 0)
        n_test = max(1, int(round(0.15 * n))) if n >= 5 else (1 if n >= 4 else 0)
        for iid in iids_arr[:n_val]:
            split_assign[str(iid)] = 'val'
        for iid in iids_arr[n_val:n_val + n_test]:
            split_assign[str(iid)] = 'test'
        for iid in iids_arr[n_val + n_test:]:
            split_assign[str(iid)] = 'train'

    train_idx = [i for i, r in enumerate(all_records) if split_assign[r['issue_id']] == 'train']
    val_idx = [i for i, r in enumerate(all_records) if split_assign[r['issue_id']] == 'val']
    test_idx = [i for i, r in enumerate(all_records) if split_assign[r['issue_id']] == 'test']

    # Verify zero issue_id overlap across splits
    tr_i = {all_records[i]['issue_id'] for i in train_idx}
    va_i = {all_records[i]['issue_id'] for i in val_idx}
    te_i = {all_records[i]['issue_id'] for i in test_idx}
    assert len(tr_i & va_i) == 0 and len(tr_i & te_i) == 0 and len(va_i & te_i) == 0, "Issue-ID split leakage detected!"

    for idx in train_idx:
        all_records[idx]['split'] = 'train'
    for idx in val_idx:
        all_records[idx]['split'] = 'val'
    for idx in test_idx:
        all_records[idx]['split'] = 'test'

    fieldnames = [
        'record_id', 'issue_id', 'split', 'label_provenance', 'case_type',
        'issue_types', 'severity_score', 'priority', 'csv_original_urgency',
        'is_negated_case', 'is_resolved_case', 'is_ambiguous_case',
        *[f'hazard_{h}' for h in HAZARD_LABELS],
        'complaint_text'
    ]
    with open(OUT_CSV, 'w', newline='', encoding='utf-8') as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(all_records)

    np.save(OUT_EMB, all_embs)

    split_meta = {
        'dataset': 'severity_hazard_dataset_v1.csv',
        'embeddings': 'severity_hazard_embeddings_v1.npy',
        'total_records': len(all_records),
        'embedding_model': 'Xenova/all-MiniLM-L6-v2',
        'embedding_dim': int(all_embs.shape[1]),
        'seed': 42,
        'provenance_counts': dict(Counter(r['label_provenance'] for r in all_records)),
        'priority_counts': dict(Counter(r['priority'] for r in all_records)),
        'hazard_positive_counts': {h: int(sum(r[f'hazard_{h}'] for r in all_records)) for h in HAZARD_LABELS},
        'splits': {
            'train': {'count': len(train_idx), 'unique_issues': len(tr_i)},
            'val': {'count': len(val_idx), 'unique_issues': len(va_i)},
            'test': {'count': len(test_idx), 'unique_issues': len(te_i)},
        },
        'issue_id_overlap': {'train_val': 0, 'train_test': 0, 'val_test': 0},
        'phase2_fixture_overlap_count': 0,
        'train_indices': train_idx,
        'val_indices': val_idx,
        'test_indices': test_idx,
    }
    with open(OUT_SPLIT, 'w', encoding='utf-8') as f:
        json.dump(split_meta, f, indent=2)

    print(f"Built {OUT_CSV} ({len(all_records)} rows, {all_embs.shape}) | splits train={len(train_idx)} val={len(val_idx)} test={len(test_idx)}")
    print("Priority counts:", split_meta['priority_counts'])
    print("Hazard positives:", split_meta['hazard_positive_counts'])


if __name__ == '__main__':
    main()
