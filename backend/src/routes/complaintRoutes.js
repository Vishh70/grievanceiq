// src/routes/complaintRoutes.js
const express = require('express');
const rateLimit = require('express-rate-limit');
const router  = express.Router();
const upload  = require('../middleware/upload');
const { protect, optionalAuth, restrictTo } = require('../middleware/auth');
const { validate, complaintSchema, similaritySchema, relationshipSchema } = require('../middleware/validate');
const {
  createComplaint,
  getComplaints,
  getComplaintById,
  getComplaintStatus,
  updateStatus,
  getSimilarComplaints,
  getPublicComplaints,
  upvoteComplaint,
  calculateSimilarity,
  classifyRelationship,
  retryComplaintProcessing,
} = require('../controllers/complaintController');

// Dedicated rate limiter for compute-intensive ML inference utility endpoints
const mlInferenceLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.ML_ENDPOINT_RATE_LIMIT || '30', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many ML inference requests, please try again later.' },
});

// Publicly readable endpoints (with optional auth for citizen upvote states / user context)
router.get('/public', optionalAuth, getPublicComplaints);
router.get('/:id', optionalAuth, getComplaintById);
router.get('/:id/similar', optionalAuth, getSimilarComplaints);

// Protected routes (require valid citizen/admin JWT)
router.use(protect);

// ML utility endpoints (authenticated + rate-limited + input-validated)
router.post('/similarity',   mlInferenceLimiter, validate(similaritySchema), calculateSimilarity);
router.post('/relationship', mlInferenceLimiter, validate(relationshipSchema), classifyRelationship);

router.get('/:id/status',     getComplaintStatus);
router.post('/',              upload.handleImageUpload, validate(complaintSchema), createComplaint);
router.get('/',               getComplaints);
router.patch('/:id/status',   restrictTo('admin'), updateStatus);
router.post('/:id/retry',     restrictTo('admin'), retryComplaintProcessing);
router.post('/:id/upvote',    upvoteComplaint);

module.exports = router;
