// tests/unit/complaintWorkerStages.test.js

const mockUpdates = [];

function createChainableQuery() {
  const updateChain = {
    eq: jest.fn(),
    in: jest.fn(),
    select: jest.fn(),
    single: jest.fn().mockImplementation(() => Promise.resolve({
      data: { id: 'test-complaint-uuid-1234' },
      error: null
    }))
  };
  updateChain.eq.mockReturnValue(updateChain);
  updateChain.in.mockReturnValue(updateChain);
  updateChain.select.mockReturnValue(updateChain);

  const query = {
    select: jest.fn().mockReturnThis(),
    eq: jest.fn().mockReturnThis(),
    neq: jest.fn().mockReturnThis(),
    gte: jest.fn().mockReturnThis(),
    lte: jest.fn().mockReturnThis(),
    not: jest.fn().mockReturnThis(),
    or: jest.fn().mockReturnThis(),
    in: jest.fn().mockReturnThis(),
    order: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    single: jest.fn().mockResolvedValue({
      data: {
        id: 'test-complaint-uuid-1234',
        description: 'Massive pothole causing car damage on Main St',
        category: null,
        priority: 'Medium',
        severity_score: null,
        upvotes: 0,
        processing_status: 'PENDING'
      },
      error: null
    }),
    update: jest.fn((fields) => {
      mockUpdates.push(fields);
      updateChain.single = jest.fn().mockResolvedValue({
        data: { id: 'test-complaint-uuid-1234', ...fields },
        error: null
      });
      return updateChain;
    })
  };
  return query;
}

const mockSupabase = {
  from: jest.fn(() => createChainableQuery())
};

jest.mock('../../src/config/supabase', () => mockSupabase);
jest.mock('../../src/services/aiService');
jest.mock('../../src/services/embeddingService');
jest.mock('../../src/services/mlService');
jest.mock('../../src/services/duplicateDetectionService');
jest.mock('../../src/services/civicIssueService');

const { analyzeComplaint } = require('../../src/services/aiService');
const { generateEmbedding } = require('../../src/services/embeddingService');
const { predictIssueLabels } = require('../../src/services/mlService');
const { findBestDuplicate } = require('../../src/services/duplicateDetectionService');
const { processCivicIssueGrouping } = require('../../src/services/civicIssueService');
const { processComplaintLogic } = require('../../src/workers/complaintWorker');

describe('Complaint Worker Multi-Stage Resilience & Single-Embedding Flow', () => {
  beforeEach(() => {
    mockUpdates.length = 0;
    jest.clearAllMocks();

    findBestDuplicate.mockReturnValue({ bestMatch: null });
    processCivicIssueGrouping.mockResolvedValue({ civicIssueId: null, isNew: false });
  });

  it('Stage 1 embedding failure records FAILED cleanly without fabricating triage or setting ai_processed=true', async () => {
    generateEmbedding.mockRejectedValue(new Error('Local ONNX MiniLM runtime unavailable'));

    await expect(processComplaintLogic({
      complaintId: 'test-complaint-uuid-1234',
      text: 'Massive pothole causing car damage on Main St'
    })).rejects.toThrow('Embedding generation failed');

    expect(analyzeComplaint).not.toHaveBeenCalled();
    const failureUpdate = mockUpdates.find(u => u.processing_status === 'FAILED');
    expect(failureUpdate).toBeDefined();
    expect(failureUpdate.processing_error).toContain('Embedding generation failed');
    expect(failureUpdate.ai_processed).toBe(false);
  });

  it('Stage 2 self-hosted triage failure records FAILED cleanly when ML triage service is down', async () => {
    generateEmbedding.mockResolvedValue(new Array(384).fill(0.05));
    analyzeComplaint.mockRejectedValue(new Error('ML Triage Service unavailable: ECONNREFUSED'));

    await expect(processComplaintLogic({
      complaintId: 'test-complaint-uuid-1234',
      text: 'Massive pothole causing car damage on Main St'
    })).rejects.toThrow('AI Triage failed');

    const failureUpdate = mockUpdates.find(u => u.processing_status === 'FAILED');
    expect(failureUpdate).toBeDefined();
    expect(failureUpdate.processing_error).toContain('AI Triage failed');
    expect(failureUpdate.ai_processed).toBe(false);
  });

  it('Stage 3 records FAILED after Stage 2 persistence if fallback predictIssueLabels fails', async () => {
    generateEmbedding.mockResolvedValue(new Array(384).fill(0.05));
    analyzeComplaint.mockResolvedValue({
      category: 'Roads',
      priority: 'High',
      severityScore: 8,
      safetyHazards: ['Structural Damage / Collapse Risk'],
      suggestedAction: 'Inspect road damage and repair road surface.',
      recommendedDepartment: 'Road Department'
    });
    predictIssueLabels.mockRejectedValue(new Error('ML Service unavailable: ECONNREFUSED'));

    await expect(processComplaintLogic({
      complaintId: 'test-complaint-uuid-1234',
      text: 'Massive pothole causing car damage on Main St'
    })).rejects.toThrow('ML Issue Classification failed');

    expect(mockUpdates[1]).toMatchObject({
      category: 'Roads',
      priority: 'High',
      severity_score: 8,
      processing_status: 'PROCESSING'
    });
    const failureUpdate = mockUpdates.find(u => u.processing_status === 'FAILED');
    expect(failureUpdate).toBeDefined();
    expect(failureUpdate.ai_processed).toBe(false);
  });

  it('computes MiniLM embedding once and reuses mlPrediction returned by self-hosted triage', async () => {
    const emb = new Array(384).fill(0.05);
    generateEmbedding.mockResolvedValue(emb);
    analyzeComplaint.mockResolvedValue({
      category: 'Roads',
      priority: 'High',
      severityScore: 7,
      safetyHazards: ['Accident Risk'],
      suggestedAction: '[Road Department - Road Damage] Inspect road damage; repair road surface.',
      recommendedDepartment: 'Road Department',
      recommendedDepartments: ['Road Department'],
      imageAnalyzed: false,
      mlPrediction: {
        labels: ['road_damage_flag'],
        issueTypes: ['Road Damage'],
        probabilities: { road_damage_flag: 0.93 },
        departments: ['Road Department'],
        serviceAvailable: true
      }
    });

    await processComplaintLogic({
      complaintId: 'test-complaint-uuid-1234',
      text: 'Massive pothole causing car damage on Main St'
    });

    expect(generateEmbedding).toHaveBeenCalledTimes(1);
    expect(analyzeComplaint).toHaveBeenCalledWith(
      'Massive pothole causing car damage on Main St',
      undefined,
      undefined,
      { embedding: emb, metadata: { upvotes: 0 } }
    );
    expect(predictIssueLabels).not.toHaveBeenCalled();

    const finalUpdate = mockUpdates.find(u => u.processing_status === 'PROCESSED');
    expect(finalUpdate).toBeDefined();
    expect(finalUpdate.ai_processed).toBe(true);
    expect(finalUpdate.processing_error).toBeNull();
  });
});
