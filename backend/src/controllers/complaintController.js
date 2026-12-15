const supabase = require('../config/supabase');
const { analyzeComplaint } = require('../services/aiService');
const { generateEmbedding, cosineSimilarity } = require('../services/embeddingService');
const { findBestDuplicate, DUPLICATE_CONFIG } = require('../services/duplicateDetectionService');
const { predictRelationship } = require('../services/relationshipService');
const { processCivicIssueGrouping } = require('../services/civicIssueService');
const { complaintQueue } = require('../config/queue');
const { resolveDisplayDepartment } = require('../utils/departmentResolver');
const fs = require('fs');

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const resolveDepartment = (row) => {
  return resolveDisplayDepartment(row);
};

// Helper to map Supabase row back to frontend-expected Mongoose format
const mapComplaint = (row, includeEmbedding = false, isOwnerOrAdmin = true) => {
  const citizenInfo = isOwnerOrAdmin
    ? (row.users ? { _id: row.users.id, name: row.users.name, email: row.users.email } : row.citizen_id)
    : { name: row.users?.name ? row.users.name.split(' ')[0] : 'Citizen' };

  const mapped = {
    _id: row.id,
    citizenId: citizenInfo,
    title: row.title,
    text: row.description,
    category: row.category,
    priority: row.priority,
    status: row.status,
    recommendedDepartment: resolveDisplayDepartment(row),
    location: {
      lat: row.location_lat,
      lng: row.location_lng,
      address: row.location_address
    },
    imageUrl: row.image_url || '',
    imageBase64: row.image_base64 || '',
    upvotes: row.upvotes || 0,
    upvotedBy: row.upvoted_by || [],
    severityScore: row.severity_score,
    safetyHazards: row.safety_hazards || [],
    suggestedAction: row.suggested_action || '',
    similarGroupId: row.similar_group_id || null,
    keywords: row.keywords || [],
    mlLabels: row.ml_labels || [],
    mlProbabilities: row.ml_probabilities || {},
    mlDepartments: row.ml_departments || [],
    isDuplicate: row.ai_duplicate_flag || false,
    duplicateScore: row.duplicate_score || 0,
    aiProcessed: row.ai_processed || false,
    processingStatus: row.processing_status || (row.ai_processed ? 'PROCESSED' : 'PENDING'),
    processingError: row.processing_error || null,
    statusHistory: row.status_history || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };

  if (includeEmbedding && row.embedding_vector) {
    mapped.embeddingVector = row.embedding_vector;
  }

  return mapped;
};

// Helper for sanitized public data
const mapPublicComplaint = (row) => {
  // Truncate location to approx 1km precision (~0.01 degrees)
  const truncateGeo = (val) => (val != null ? parseFloat(val.toFixed(2)) : null);
  
  return {
    _id: row.id,
    title: row.title,
    text: row.description, // Basic text is okay, but not internal status/evidence
    category: row.category,
    priority: row.priority,
    status: row.status,
    location: {
      lat: truncateGeo(row.location_lat),
      lng: truncateGeo(row.location_lng),
    },
    upvotes: row.upvotes || 0,
    createdAt: row.created_at
  };
};

exports.createComplaint = async (req, res) => {
  try {
    const { text, address, lat, lng } = req.body;
    
    let imageBase64 = null;
    let mimeType = null;
    if (req.file) {
      try {
        const buffer = fs.readFileSync(req.file.path);
        imageBase64 = buffer.toString('base64');
        mimeType = req.file.mimetype;
      } finally {
        try { fs.unlinkSync(req.file.path); } catch (e) {}
      }
    }
    
    // 1. Save initial complaint to Supabase
    const { data: complaintData, error } = await supabase.from('complaints').insert([{
      citizen_id: req.user.id,
      title: text.substring(0, 50) + '...', // Generate simple title
      description: text,
      location_address: address || '',
      location_lat: lat ? parseFloat(lat) : null,
      location_lng: lng ? parseFloat(lng) : null,
      image_base64: imageBase64 ? `data:${mimeType};base64,${imageBase64}` : '',
      status: 'Pending',
      processing_status: 'PENDING',
      status_history: [{ status: 'Pending', date: new Date().toISOString(), note: '' }]
    }]).select().single();

    if (error) throw error;



    // 2. Determine if Redis is available. If not, run in-process background execution
    const queueConfig = require('../config/queue');
    const activeQueue = queueConfig.complaintQueue || complaintQueue;
    let enqueued = false;

    // Strict check: Only attempt BullMQ if Redis connection is explicitly 'ready'
    if (queueConfig.connection && queueConfig.connection.status === 'ready') {
      try {
        await Promise.race([
          activeQueue.add('process-complaint', {
            complaintId: complaintData.id,
            text,
            imageBase64,
            mimeType
          }, {
            attempts: 3,
            backoff: {
              type: 'exponential',
              delay: 5000
            }
          }),
          new Promise((_, reject) => setTimeout(() => reject(new Error('Queue enqueue timeout')), 1500))
        ]);
        enqueued = true;
        console.log(`[Queue] Successfully enqueued complaint ${complaintData.id} to BullMQ queue`);
      } catch (queueErr) {
        console.warn('[WARN] BullMQ enqueue failed or timed out, falling back to in-memory processing:', queueErr.message);
      }
    }

    if (!enqueued) {
      // Free Tier / Redis Disconnected Fallback — process asynchronously without blocking the HTTP response
      const { processComplaintLogic } = require('../workers/complaintWorker');
      
      setImmediate(() => {
        processComplaintLogic({
          complaintId: complaintData.id,
          text,
          imageBase64,
          mimeType
        }).catch(err => {
          console.error('In-memory processing failed:', err);
        });
      });
    }

    res.status(201).json({ message: 'Complaint submitted', complaint: mapComplaint(complaintData) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
};

exports.getComplaints = async (req, res) => {
  try {
    const { category, priority, status, department, search, page = 1, limit = 15 } = req.query;
    
    let query = supabase.from('complaints').select(`*, users (id, name, email)`, { count: 'exact' });

    if (req.user.role === 'citizen') {
      query = query.eq('citizen_id', req.user.id);
    }

    if (category)   query = query.eq('category', category);
    if (priority)   query = query.eq('priority', priority);
    if (status)     query = query.eq('status', status);
    if (department) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(department);
      if (isUuid) {
        query = query.or(`department_id.eq."${department}",ml_departments.cs.{"${department}"}`);
      } else {
        query = query.contains('ml_departments', [department]);
      }
    }
    
    if (search) {
      query = query.ilike('description', `%${search}%`);
    }

    const skip = (parseInt(page) - 1) * parseInt(limit);
    query = query.order('created_at', { ascending: false }).range(skip, skip + parseInt(limit) - 1);

    const { data: complaints, count, error } = await query;
    if (error) throw error;

    res.json({ 
      complaints: complaints.map(mapComplaint), 
      total: count, 
      page: parseInt(page), 
      pages: Math.ceil(count / parseInt(limit)) 
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: error.message });
  }
};

exports.getComplaintById = async (req, res) => {
  try {
    const { data: complaint, error } = await supabase.from('complaints')
      .select(`*, users (id, name, email)`)
      .eq('id', req.params.id)
      .single();

    if (error || !complaint) return res.status(404).json({ error: 'Complaint not found' });

    const isOwnerOrAdmin = Boolean(req.user && (req.user.role === 'admin' || complaint.citizen_id === req.user.id));

    res.json({ complaint: mapComplaint(complaint, false, isOwnerOrAdmin) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getComplaintStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { data: complaint, error } = await supabase
      .from('complaints')
      .select('id, processing_status, processing_error')
      .eq('id', id)
      .single();

    if (error || !complaint) return res.status(404).json({ message: 'Complaint not found' });

    res.json({
      complaintId: complaint.id,
      status: complaint.processing_status,
      error: complaint.processing_error || null
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error' });
  }
};

exports.updateStatus = async (req, res) => {
  try {
    const { status, note } = req.body;
    
    const { data: existing, error: fetchErr } = await supabase.from('complaints').select('status_history').eq('id', req.params.id).single();
    if (fetchErr || !existing) return res.status(404).json({ error: 'Complaint not found' });

    const newHistory = [...(existing.status_history || []), { status, note, date: new Date().toISOString() }];

    const { data: complaint, error } = await supabase.from('complaints').update({
      status: status,
      status_history: newHistory
    }).eq('id', req.params.id).select(`*, users(id, name, email)`).single();

    if (error) throw error;
    res.json({ message: 'Status updated', complaint: mapComplaint(complaint) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getSimilarComplaints = async (req, res) => {
  try {
    const { data: complaint } = await supabase.from('complaints').select('similar_group_id, category, citizen_id').eq('id', req.params.id).single();
    if (!complaint || !complaint.similar_group_id) return res.json({ complaints: [] });

    const { data: similar } = await supabase.from('complaints')
      .select('id, title, description, category, priority, status, location_lat, location_lng, upvotes, created_at')
      .eq('similar_group_id', complaint.similar_group_id)
      .eq('category', complaint.category)
      .neq('id', req.params.id)
      .order('created_at', { ascending: false })
      .limit(5);

    res.json({ complaints: (similar || []).map(mapPublicComplaint) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.getPublicComplaints = async (req, res) => {
  try {
    let limit = parseInt(req.query.limit) || 50;
    if (limit > 100) limit = 100; // Secure bound limit
    const { data: complaints, error } = await supabase.from('complaints')
      .select('id, title, description, category, priority, status, location_lat, location_lng, upvotes, created_at')
      .eq('ai_processed', true)
      .not('location_lat', 'is', null)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) throw error;
    res.json({ complaints: (complaints || []).map(mapPublicComplaint) });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

exports.upvoteComplaint = async (req, res) => {
  try {
    const { data: complaint, error } = await supabase.from('complaints').select('upvotes, upvoted_by, status, priority, citizen_id').eq('id', req.params.id).single();
    if (error || !complaint) return res.status(404).json({ error: 'Complaint not found' });

    let upvotedBy = complaint.upvoted_by || [];
    let upvotes = complaint.upvotes || 0;
    const hasUpvoted = upvotedBy.includes(req.user.id);
    let priority = complaint.priority;
    

    
    if (hasUpvoted) {
      upvotedBy = upvotedBy.filter(id => id !== req.user.id);
      upvotes = Math.max(0, upvotes - 1);

    } else {
      upvotedBy.push(req.user.id);
      upvotes += 1;
      
      if (upvotes >= 5 && priority !== 'Critical') {
        priority = 'Critical';
      }

    }

    await supabase.from('complaints').update({ upvotes, upvoted_by: upvotedBy, priority }).eq('id', req.params.id);
    res.json({ upvotes, hasUpvoted: !hasUpvoted, priority });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
};

/**
 * Phase 1: Semantic Similarity Test Endpoint
 * POST /api/complaints/similarity
 * Body: { textA: string, textB: string }
 * Response: { similarity: number }
 */
exports.calculateSimilarity = async (req, res) => {
  try {
    const { textA, textB } = req.body;

    if (!textA || !textB || typeof textA !== 'string' || typeof textB !== 'string') {
      return res.status(400).json({ error: 'Both textA and textB are required strings.' });
    }

    const [vectorA, vectorB] = await Promise.all([
      generateEmbedding(textA),
      generateEmbedding(textB)
    ]);

    const similarity = cosineSimilarity(vectorA, vectorB);

    res.json({
      similarity: Number(similarity.toFixed(4))
    });
  } catch (error) {
    console.error('Similarity calculation error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Phase 3: Relationship Classification Endpoint
 * POST /api/complaints/relationship
 * Body: { complaintA: object, complaintB: object }
 * Response: { relationship, confidence, probabilities, features }
 */
exports.classifyRelationship = async (req, res) => {
  try {
    const { complaintA, complaintB } = req.body;

    if (!complaintA || !complaintB) {
      return res.status(400).json({ error: 'Both complaintA and complaintB are required.' });
    }

    const result = await predictRelationship(complaintA, complaintB);
    
    if (result.error) {
      return res.status(500).json({ error: result.error });
    }

    res.json(result);
  } catch (error) {
    console.error('Relationship classification error:', error);
    res.status(500).json({ error: error.message });
  }
};

/**
 * Admin action: Reprocess a complaint through the AI/ML pipeline
 * POST /api/complaints/:id/retry
 */
exports.retryComplaintProcessing = async (req, res) => {
  try {
    const { id } = req.params;
    const { data: complaint, error: fetchErr } = await supabase
      .from('complaints')
      .select('*')
      .eq('id', id)
      .single();

    if (fetchErr || !complaint) {
      return res.status(404).json({ error: 'Complaint not found' });
    }

    // Reset status to PENDING
    let updatedComplaint = null;
    try {
      const { data: updated, error: updateErr } = await supabase
        .from('complaints')
        .update({
          processing_status: 'PENDING',
          processing_error: null,
          locked_by: null,
          lock_expires_at: null
        })
        .eq('id', id)
        .select('*')
        .single();

      if (!updateErr && updated) {
        updatedComplaint = updated;
      }
    } catch (uErr) {
      console.warn('Non-fatal retry update error:', uErr.message);
    }

    const queueConfig = require('../config/queue');
    const { processComplaintLogic } = require('../workers/complaintWorker');
    const activeQueue = queueConfig.complaintQueue;

    let enqueued = false;
    if (queueConfig.connection && queueConfig.connection.status === 'ready') {
      try {
        await activeQueue.add('process-complaint', {
          complaintId: complaint.id,
          text: complaint.description,
          imageBase64: complaint.image_base64 || '',
          mimeType: ''
        }, {
          jobId: `retry-${complaint.id}-${Date.now()}`,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 }
        });
        enqueued = true;
      } catch (qErr) {
        console.warn('Queue retry failed, falling back to in-memory:', qErr.message);
      }
    }

    if (!enqueued) {
      setTimeout(() => {
        processComplaintLogic({
          complaintId: complaint.id,
          text: complaint.description,
          imageBase64: complaint.image_base64 || '',
          mimeType: ''
        }).catch(err => console.error('In-memory retry processing failed:', err));
      }, 50);
    }

    res.json({
      message: 'Complaint reprocessing initiated',
      complaint: mapComplaint(updatedComplaint || complaint)
    });
  } catch (error) {
    console.error('Retry processing error:', error);
    res.status(500).json({ error: error.message });
  }
};

exports.mapComplaint = mapComplaint;
