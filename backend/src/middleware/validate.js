// src/middleware/validate.js
const { z } = require('zod');

const registerSchema = z.object({
  body: z.object({
    name: z.string().min(2, 'Name must be at least 2 characters'),
    email: z.string().email('Invalid email address'),
    password: z.string().min(6, 'Password must be at least 6 characters'),
    phone: z.string().optional()
  })
});

const loginSchema = z.object({
  body: z.object({
    email: z.string().email('Invalid email address'),
    password: z.string().min(1, 'Password is required')
  })
});

const complaintSchema = z.object({
  body: z.object({
    text: z.string().min(10, 'Complaint description must be at least 10 characters'),
    address: z.string().optional(),
    lat: z.union([z.string(), z.number()]).optional(),
    lng: z.union([z.string(), z.number()]).optional(),
  })
});

const googleLoginSchema = z.object({
  body: z.object({
    credential: z.string().min(1, 'Google credential token is required')
  })
});

const similaritySchema = z.object({
  body: z.object({
    textA: z.string().trim().min(1, 'Both textA and textB are required strings.').max(2000),
    textB: z.string().trim().min(1, 'Both textA and textB are required strings.').max(2000),
  })
});

const complaintPairInputSchema = z.object({
  text: z.string().max(2000).optional(),
  category: z.string().max(100).optional(),
  ml_labels: z.array(z.string()).optional(),
  location_lat: z.union([z.number(), z.string()]).nullable().optional(),
  location_lng: z.union([z.number(), z.string()]).nullable().optional(),
  created_at: z.string().optional(),
  embedding_vector: z.array(z.number()).optional(),
}).passthrough();

const relationshipSchema = z.object({
  body: z.object({
    complaintA: complaintPairInputSchema,
    complaintB: complaintPairInputSchema,
  })
});

const validate = (schema) => async (req, res, next) => {
  try {
    await schema.parseAsync({
      body: req.body,
      query: req.query,
      params: req.params
    });
    return next();
  } catch (error) {
    const messages = error.errors || error.issues;
    const msg = Array.isArray(messages) ? messages.map(e => e.message).join(', ') : error.message;
    return res.status(400).json({ error: msg });
  }
};

module.exports = {
  validate,
  registerSchema,
  loginSchema,
  complaintSchema,
  googleLoginSchema,
  similaritySchema,
  relationshipSchema,
};
