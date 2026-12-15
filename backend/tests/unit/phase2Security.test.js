// backend/tests/unit/phase2Security.test.js
// Phase 2 Task 7: Security Corrections Regression & Verification Suite

const request = require('supertest');
const jwt = require('jsonwebtoken');
const sinon = require('sinon');
const createApp = require('../../src/app');
const supabase = require('../../src/config/supabase');
const upload = require('../../src/middleware/upload');

describe('Phase 2 Task 7: Security Corrections', () => {
  let sandbox;
  let app;
  let citizenToken;

  beforeAll(() => {
    process.env.JWT_SECRET = 'phase2-security-test-secret-minimum-32-chars!';
    app = createApp();
    citizenToken = jwt.sign({ id: 'citizen-sec-1' }, process.env.JWT_SECRET, { expiresIn: '1h' });
  });

  beforeEach(() => {
    sandbox = sinon.createSandbox();
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('1. Authentication & Validation on ML Utility Endpoints', () => {
    it('rejects unauthenticated POST /api/complaints/similarity with 401', async () => {
      const res = await request(app)
        .post('/api/complaints/similarity')
        .send({ textA: 'Pothole on road', textB: 'Road damage' });

      expect(res.status).toBe(401);
    });

    it('rejects unauthenticated POST /api/complaints/relationship with 401', async () => {
      const res = await request(app)
        .post('/api/complaints/relationship')
        .send({
          complaintA: { text: 'Pothole', category: 'Roads' },
          complaintB: { text: 'Pothole', category: 'Roads' },
        });

      expect(res.status).toBe(401);
    });

    it('rejects authenticated POST /api/complaints/relationship with missing complaintB (400)', async () => {
      sandbox.stub(supabase, 'from').returns({
        select: sandbox.stub().returnsThis(),
        eq: sandbox.stub().returns({
          single: sandbox.stub().resolves({
            data: { id: 'citizen-sec-1', email: 'c@test.local', role: 'citizen' },
            error: null,
          }),
        }),
      });

      const res = await request(app)
        .post('/api/complaints/relationship')
        .set('Authorization', `Bearer ${citizenToken}`)
        .send({ complaintA: { text: 'Pothole' } });

      expect(res.status).toBe(400);
      expect(res.body).toHaveProperty('error');
    });

    it('preserves intentional public access on GET /api/complaints/public', async () => {
      const limitStub = sandbox.stub().resolves({ data: [], error: null });
      const orderStub = sandbox.stub().returns({ limit: limitStub });
      const notStub = sandbox.stub().returns({ order: orderStub });
      const eqStub = sandbox.stub().returns({ not: notStub });
      sandbox.stub(supabase, 'from').returns({
        select: sandbox.stub().returns({ eq: eqStub }),
      });

      const res = await request(app).get('/api/complaints/public');
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ complaints: [] });
    });
  });

  describe('2. Rate Limiting on ML Utility Endpoints', () => {
    it('returns 429 Too Many Requests when ML endpoint rate limit is exceeded', async () => {
      const origLimit = process.env.ML_ENDPOINT_RATE_LIMIT;
      process.env.ML_ENDPOINT_RATE_LIMIT = '2';

      // Re-require complaintRoutes cleanly with low rate limit for isolated test
      jest.resetModules();
      const isolatedCreateApp = require('../../src/app');
      const isolatedSupabase = require('../../src/config/supabase');
      const isolatedApp = isolatedCreateApp();

      const localSandbox = sinon.createSandbox();
      localSandbox.stub(isolatedSupabase, 'from').returns({
        select: localSandbox.stub().returnsThis(),
        eq: localSandbox.stub().returns({
          single: localSandbox.stub().resolves({
            data: { id: 'citizen-sec-1', email: 'c@test.local', role: 'citizen' },
            error: null,
          }),
        }),
      });

      try {
        const payload = { textA: 'Pothole on MG Road', textB: 'Crater on MG Road' };
        const r1 = await request(isolatedApp).post('/api/complaints/similarity').set('Authorization', `Bearer ${citizenToken}`).send(payload);
        const r2 = await request(isolatedApp).post('/api/complaints/similarity').set('Authorization', `Bearer ${citizenToken}`).send(payload);
        const r3 = await request(isolatedApp).post('/api/complaints/similarity').set('Authorization', `Bearer ${citizenToken}`).send(payload);

        expect(r1.status).toBe(200);
        expect(r2.status).toBe(200);
        expect(r3.status).toBe(429);
      } finally {
        localSandbox.restore();
        if (origLimit === undefined) delete process.env.ML_ENDPOINT_RATE_LIMIT;
        else process.env.ML_ENDPOINT_RATE_LIMIT = origLimit;
        jest.resetModules();
      }
    });
  });

  describe('3. Supabase Production Anon-Key Fallback Guard', () => {
    it('refuses SUPABASE_ANON_KEY fallback when NODE_ENV=production and service role key is missing', () => {
      expect(() =>
        supabase.resolveSupabaseConfig({
          NODE_ENV: 'production',
          SUPABASE_URL: 'https://example.supabase.co',
          SUPABASE_ANON_KEY: 'anon-public-key',
        })
      ).toThrow(/Refusing SUPABASE_ANON_KEY fallback/i);
    });

    it('accepts SUPABASE_SERVICE_ROLE_KEY in production', () => {
      const cfg = supabase.resolveSupabaseConfig({
        NODE_ENV: 'production',
        SUPABASE_URL: 'https://example.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'service-role-secret',
        SUPABASE_ANON_KEY: 'anon-public-key',
      });
      expect(cfg.isPrivileged).toBe(true);
      expect(cfg.supabaseKey).toBe('service-role-secret');
    });
  });

  describe('4. Image Upload Signature & Extension Validation', () => {
    it('detects genuine JPEG, PNG, and WebP magic bytes and rejects spoofed buffers', () => {
      const fakeJpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 1, 2, 3, 4, 5, 6, 7]);
      const fakePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
      const fakeWebp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP')]);
      const spoofedText = Buffer.from('<?php echo "evil"; ?>');

      expect(upload.detectImageSignature(fakeJpeg)).toBe('jpeg');
      expect(upload.detectImageSignature(fakePng)).toBe('png');
      expect(upload.detectImageSignature(fakeWebp)).toBe('webp');
      expect(upload.detectImageSignature(spoofedText)).toBeNull();
    });

    it('rejects spoofed .jpg file containing non-image bytes with 400 on POST /api/complaints', async () => {
      sandbox.stub(supabase, 'from').returns({
        select: sandbox.stub().returnsThis(),
        eq: sandbox.stub().returns({
          single: sandbox.stub().resolves({
            data: { id: 'citizen-sec-1', email: 'c@test.local', role: 'citizen' },
            error: null,
          }),
        }),
      });

      const res = await request(app)
        .post('/api/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('text', 'Broken water pipeline near main market square causing flooding')
        .attach('image', Buffer.from('not-actually-an-image-payload-12345'), {
          filename: 'spoof.jpg',
          contentType: 'image/jpeg',
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/signature verification/i);
    });

    it('rejects disallowed extensions like .svg or .exe.png spoofed MIME with 400', async () => {
      sandbox.stub(supabase, 'from').returns({
        select: sandbox.stub().returnsThis(),
        eq: sandbox.stub().returns({
          single: sandbox.stub().resolves({
            data: { id: 'citizen-sec-1', email: 'c@test.local', role: 'citizen' },
            error: null,
          }),
        }),
      });

      const res = await request(app)
        .post('/api/complaints')
        .set('Authorization', `Bearer ${citizenToken}`)
        .field('text', 'Broken water pipeline near main market square causing flooding')
        .attach('image', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'), {
          filename: 'evil.svg',
          contentType: 'image/svg+xml',
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toMatch(/Only valid image files/i);
    });
  });
});
