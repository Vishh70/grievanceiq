// src/middleware/upload.js
const multer = require('multer');
const path = require('path');
const fs = require('fs');

const ALLOWED_EXTENSIONS = /^\.(jpeg|jpg|png|webp)$/i;
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB max

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    const uploadPath = path.join(__dirname, '..', '..', 'uploads');
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (_req, file, cb) => {
    const uniqueSuffix = `${Date.now()}-${Math.round(Math.random() * 1e9)}`;
    const safeExt = path.extname(file.originalname).toLowerCase();
    cb(null, `${uniqueSuffix}${safeExt}`);
  },
});

const fileFilter = (_req, file, cb) => {
  const baseName = path.basename(file.originalname || '');
  const ext = path.extname(baseName).toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  const hasValidExt = ALLOWED_EXTENSIONS.test(ext);
  const hasValidMime = ALLOWED_MIME_TYPES.has(mime);

  if (hasValidExt && hasValidMime) {
    cb(null, true);
  } else {
    cb(new Error('Only valid image files (jpeg, jpg, png, webp) are allowed'));
  }
};

/**
 * Inspects file header magic bytes to reject spoofed non-image payloads.
 * @param {Buffer} buf
 * @returns {'jpeg'|'png'|'webp'|null}
 */
function detectImageSignature(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  // WebP: RIFF....WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_BYTES },
});

/**
 * Wraps multer upload.single('image') with clean HTTP 400/413 errors
 * and magic-byte verification of uploaded image files.
 */
function handleImageUpload(req, res, next) {
  upload.single('image')(req, res, (err) => {
    if (err) {
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Image size must not exceed 5 MB' });
      }
      return res.status(400).json({ error: err.message || 'Invalid image upload' });
    }

    if (!req.file) {
      return next();
    }

    try {
      const fd = fs.openSync(req.file.path, 'r');
      const header = Buffer.alloc(16);
      const bytesRead = fs.readSync(fd, header, 0, 16, 0);
      fs.closeSync(fd);

      const detected = detectImageSignature(header.subarray(0, bytesRead));
      if (!detected) {
        try { fs.unlinkSync(req.file.path); } catch (_) {}
        return res.status(400).json({ error: 'Uploaded file failed image signature verification' });
      }
      req.file.detectedFormat = detected;
      return next();
    } catch (readErr) {
      try { fs.unlinkSync(req.file.path); } catch (_) {}
      return res.status(400).json({ error: 'Failed to validate uploaded image' });
    }
  });
}

upload.handleImageUpload = handleImageUpload;
upload.detectImageSignature = detectImageSignature;
upload.MAX_IMAGE_BYTES = MAX_IMAGE_BYTES;
upload.ALLOWED_EXTENSIONS = ALLOWED_EXTENSIONS;
upload.ALLOWED_MIME_TYPES = ALLOWED_MIME_TYPES;

module.exports = upload;
