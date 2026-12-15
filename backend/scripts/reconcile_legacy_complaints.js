/**
 * reconcile_legacy_complaints.js
 * Safely reconciles incomplete legacy complaint records without overwriting valid data.
 *
 * Usage:
 *   node scripts/reconcile_legacy_complaints.js --dry-run
 *   node scripts/reconcile_legacy_complaints.js --apply
 */
require('dotenv').config({ path: require('path').join(__dirname, '../.env') });
const fs = require('fs');
const path = require('path');
const supabase = require('../src/config/supabase');
const { generateEmbedding } = require('../src/services/embeddingService');
const { predictIssueLabels, LABEL_TO_ISSUE_TYPE } = require('../src/services/mlService');
const { analyzeComplaint } = require('../src/services/aiService');
const { resolveRecommendedDepartments } = require('../src/utils/departmentResolver');
const { processCivicIssueGrouping } = require('../src/services/civicIssueService');
const { routeCivicIssue } = require('../src/services/routingService');

const applyMode = process.argv.includes('--apply');

function needsReconciliation(row) {
  const missingEmb = !Array.isArray(row.embedding_vector) || row.embedding_vector.length !== 384;
  const hasCanonicalLabel = Array.isArray(row.ml_labels) && row.ml_labels.some(l => Boolean(LABEL_TO_ISSUE_TYPE[l]));
  const missingLabels = !hasCanonicalLabel;
  const missingDepts = !Array.isArray(row.ml_departments) || row.ml_departments.length === 0;
  const missingAi = !row.ai_processed || row.severity_score == null || !row.suggested_action;
  const missingIssue = !row.civic_issue_id;
  return {
    any: missingEmb || missingLabels || missingDepts || missingAi || missingIssue,
    missingEmb,
    missingLabels,
    missingDepts,
    missingAi,
    missingIssue
  };
}

async function run() {
  const { data: rows, error } = await supabase
    .from('complaints')
    .select('*')
    .order('created_at', { ascending: true });

  if (error) throw new Error(`Failed to load complaints: ${error.message}`);

  const candidates = [];
  for (const row of rows) {
    const flags = needsReconciliation(row);
    if (flags.any) {
      candidates.push({ row, flags });
    }
  }

  console.log(`[Reconcile] Mode: ${applyMode ? 'APPLY' : 'DRY_RUN'}`);
  console.log(`[Reconcile] Total complaints: ${rows.length}, Needing reconciliation: ${candidates.length}`);

  if (!applyMode) {
    console.log('[Reconcile] Summary of planned actions:');
    console.log({
      missingEmb: candidates.filter(c => c.flags.missingEmb).length,
      missingLabels: candidates.filter(c => c.flags.missingLabels).length,
      missingDepts: candidates.filter(c => c.flags.missingDepts).length,
      missingAi: candidates.filter(c => c.flags.missingAi).length,
      missingIssue: candidates.filter(c => c.flags.missingIssue).length
    });
    return;
  }

  // Backup affected records before modifying anything
  const backupDir = path.join(__dirname, '..', 'data', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupFile = path.join(backupDir, `legacy_complaints_backup_${Date.now()}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(candidates.map(c => c.row), null, 2), 'utf8');
  console.log(`[Reconcile] Backup saved to ${backupFile}`);

  let reconciledCount = 0;
  let errorsCount = 0;

  for (const { row, flags } of candidates) {
    try {
      const updateFields = {};
      let emb = row.embedding_vector;

      if (flags.missingEmb) {
        emb = await generateEmbedding(row.description || row.title || '');
        if (Array.isArray(emb) && emb.length === 384) {
          updateFields.embedding_vector = emb;
        }
      }

      let mlPred = {
        labels: row.ml_labels || [],
        probabilities: row.ml_probabilities || {},
        issueTypes: [],
        departments: row.ml_departments || []
      };

      if (flags.missingLabels && Array.isArray(emb) && emb.length === 384) {
        mlPred = await predictIssueLabels(emb, row.description || row.title || '');
        if (Array.isArray(mlPred.labels) && mlPred.labels.length > 0) {
          updateFields.ml_labels = mlPred.labels;
          updateFields.ml_probabilities = mlPred.probabilities || {};
        }
      }

      let aiData = null;
      if (flags.missingAi) {
        aiData = await analyzeComplaint(row.description || row.title || '', null, null, {
          embedding: Array.isArray(emb) && emb.length === 384 ? emb : undefined,
          metadata: { upvotes: row.upvotes || 0 }
        });
        if (!row.category || row.category === 'Other') {
          updateFields.category = (mlPred.issueTypes && mlPred.issueTypes[0]) || aiData.category || 'Other';
        }
        if (!row.priority) updateFields.priority = aiData.priority || 'Medium';
        if (row.severity_score == null) updateFields.severity_score = aiData.severityScore ?? 5;
        if (!Array.isArray(row.safety_hazards) || row.safety_hazards.length === 0) {
          updateFields.safety_hazards = aiData.safetyHazards || [];
        }
        if (!row.suggested_action) updateFields.suggested_action = aiData.suggestedAction || 'Field inspection required';
        if (!Array.isArray(row.keywords) || row.keywords.length === 0) {
          updateFields.keywords = aiData.keywords || [];
        }
      }

      if (flags.missingDepts) {
        const effectiveCat = updateFields.category || row.category || (mlPred.issueTypes && mlPred.issueTypes[0]) || 'Other';
        const resolvedDepts = resolveRecommendedDepartments({
          mlDepartments: mlPred.departments,
          category: effectiveCat,
          aiRecommendedDepartment: aiData?.recommendedDepartment
        });
        if (resolvedDepts.length > 0) {
          updateFields.ml_departments = resolvedDepts;
        }
      }

      if (Object.keys(updateFields).length > 0) {
        updateFields.updated_at = new Date().toISOString();
        const { error: updErr } = await supabase
          .from('complaints')
          .update(updateFields)
          .eq('id', row.id);
        if (updErr) throw updErr;
      }

      // Link ungrouped complaints to a Civic Issue and ensure routing exists
      let effectiveIssueId = row.civic_issue_id;
      if (flags.missingIssue) {
        const mergedRow = { ...row, ...updateFields };
        const effectiveCategory = (mlPred.issueTypes && mlPred.issueTypes[0]) || mergedRow.category;
        const effectiveLabels = mergedRow.ml_labels || [];
        const peerCandidates = rows
          .filter(other =>
            other.id !== row.id &&
            other.civic_issue_id &&
            Array.isArray(other.embedding_vector) &&
            other.embedding_vector.length === 384 &&
            (
              other.category === effectiveCategory ||
              other.category === mergedRow.category ||
              (Array.isArray(other.ml_labels) && other.ml_labels.some(l => effectiveLabels.includes(l)))
            )
          )
          .slice(0, 15)
          .map(other => ({ ...other, text: other.description || other.title }));

        const grpResult = await processCivicIssueGrouping({
          id: mergedRow.id,
          text: mergedRow.description || mergedRow.title,
          category: effectiveCategory,
          ml_labels: effectiveLabels,
          location_lat: mergedRow.location_lat,
          location_lng: mergedRow.location_lng,
          created_at: mergedRow.created_at,
          embedding_vector: emb,
          civic_issue_id: null
        }, peerCandidates);

        if (grpResult && grpResult.civicIssueId) {
          effectiveIssueId = grpResult.civicIssueId;
        }
      } else {
        // Ensure routing_results AND workstreams exist for its existing civic issue if missing
        const { data: existingWs } = await supabase
          .from('workstreams')
          .select('id')
          .eq('civic_issue_id', effectiveIssueId)
          .limit(1);
        if (!existingWs || existingWs.length === 0) {
          await routeCivicIssue(effectiveIssueId);
        }
      }

      // Mark ai_processed=true only when core fields are verified present
      const { data: refreshed } = await supabase.from('complaints').select('*').eq('id', row.id).single();
      const postFlags = needsReconciliation(refreshed);
      if (!postFlags.missingEmb && !postFlags.missingLabels && !postFlags.missingDepts && !postFlags.missingIssue && !refreshed.ai_processed) {
        await supabase
          .from('complaints')
          .update({ ai_processed: true, processing_status: 'PROCESSED', processing_error: null })
          .eq('id', row.id);
      }

      reconciledCount++;
    } catch (err) {
      errorsCount++;
      console.error(`[Reconcile] Error processing ${row.id}:`, err.message);
    }
  }

  console.log(`[Reconcile] Completed. Reconciled: ${reconciledCount}, Errors: ${errorsCount}`);
}

run().catch(err => {
  console.error('[Reconcile] Fatal error:', err);
  process.exit(1);
});
