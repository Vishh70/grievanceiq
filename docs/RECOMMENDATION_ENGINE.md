# GrievanceIQ 2.0 — Deterministic Municipal Recommendation Engine

**Implementation:** [recommendationService.js](file:///v:/grievanceiq/grievanceiq/backend/src/services/recommendationService.js)  
**Knowledge Sources:** [civic_knowledge.json](file:///v:/grievanceiq/grievanceiq/backend/data/civic_knowledge.json), [routing_rules.json](file:///v:/grievanceiq/grievanceiq/backend/data/routing_rules.json), [departmentResolver.js](file:///v:/grievanceiq/grievanceiq/backend/src/utils/departmentResolver.js)  
**Engine Version:** `deterministic_municipal_kb_v1`

---

## 1. Design Principles

Replaces free-text generative LLM (`Gemini`) output with an **auditable, deterministic municipal synthesis engine**:
1. **Inputs:** Validated 9-label issue classifications, predicted severity (`1–10`), priority (`Low/Medium/High/Critical`), detected safety hazards, and guardrail flags (`resolvedHistorical`, `ambiguousInput`).
2. **Outputs:** Canonical `category`, `recommendedDepartment`, multi-department `recommendedDepartments`, bounded domain `keywords`, `safetyPrecautions`, causal `prerequisiteNotes`, human-inspection flag (`requiresHumanInspection`), and task-aligned `suggestedAction`.
3. **Separation of Concerns:** Recommendation text generation stays strictly decoupled from final database `workstreams` / `tasks` / DAG execution and human approval in `routingService.js` and `taskDependencyService.js`.

---

## 2. Example Municipal Recommendations

### Example A — Pothole with Accident Risk
- **Input:** *"Deep pothole near Main Road bus stop causing two-wheeler accidents."*
- **Primary Category / Dept:** `Roads` → `Road Department`
- **Suggested Action:** `[Road Department - Road Damage] inspect road damage (Assess the extent of the potholes or road damage); then repair road surface (Fill potholes and resurface the affected road area). Safety Precautions: Restrict heavy vehicles and pedestrians around unstable structures or deep craters until structural stabilization completes.`

### Example B — Potable Water Pipeline Leakage
- **Input:** *"Municipal drinking water pipeline leaking near Sector 5."*
- **Primary Category / Dept:** `Water Supply` → `Water Department`
- **Suggested Action:** `[Water Department - Water Leakage] inspect leakage (Assess the source and severity of the water leakage); then isolate/repair pipeline (Shut off water supply if necessary and repair the damaged pipeline); then verify restoration (Restore water supply and verify no further leakage).`

### Example C — Multi-Department Causal Case (`Water Leakage -> Road Damage`)
- **Input:** *"Water pipeline burst leaking onto road and causing deep pothole."*
- **Departments Resolved:** `["Water Department", "Road Department"]`
- **Prerequisite Note (`civic_knowledge.json`):** `Prerequisite sequence (Water Leakage -> Road Damage): Complete Water Department mitigation before Road Department restoration.` (Matches `routing_rules.json` DAG dependency `water_verify -> road_repair`).
- **Human Inspection Flag:** `requiresHumanInspection = true` (`severity >= 8` / `structural_damage`).
