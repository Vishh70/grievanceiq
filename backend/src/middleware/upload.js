// src/middleware/upload.js
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const sharp = require('sharp');

const ALLOWED_EXTENSIONS = /^\.(jpeg|jpg|png|webp)$/i;
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);
const EXT_TO_FORMAT = {
  '.jpg': 'jpeg',
  '.jpeg': 'jpeg',
  '.png': 'png',
  '.webp': 'webp',
};
const MIME_TO_FORMAT = {
  'image/jpeg': 'jpeg',
  'image/jpg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB max
const MAX_IMAGE_DIMENSION = 8192;
const MAX_IMAGE_PIXELS = 25_000_000; // 25 MP upper bound against pixel-flood DoS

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
  const extFmt = EXT_TO_FORMAT[ext];
  const mimeFmt = MIME_TO_FORMAT[mime];

  if (extFmt && mimeFmt && extFmt === mimeFmt) {
    cb(null, true);
  } else {
    cb(new Error('Only valid image files (jpeg, jpg, png, webp) are allowed; extension and MIME type must match'));
  }
};

function cleanupUploadedFile(file) {
  if (file && file.path) {
    try {
      if (fs.existsSync(file.path)) {
        fs.unlinkSync(file.path);
      }
    } catch (_) {}
  }
}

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

/**
 * Performs strict header magic-byte checks, extension/MIME/format consistency,
 * dimension/pixel-flood limits, and full pixel decode verification via sharp.
 * Guarantees no malformed or truncated images pass validation.
 */
async function validateUploadedImageFile(file) {
  const fd = fs.openSync(file.path, 'r');
  let headerBytes;
  const header = Buffer.alloc(16);
  try {
    headerBytes = fs.readSync(fd, header, 0, 16, 0);
  } finally {
    fs.closeSync(fd);
  }

  const detected = detectImageSignature(header.subarray(0, headerBytes));
  if (!detected) {
    throw new Error('Uploaded file failed image signature verification');
  }

  const ext = path.extname(path.basename(file.originalname || '')).toLowerCase();
  const mime = (file.mimetype || '').toLowerCase();
  if (EXT_TO_FORMAT[ext] !== detected || MIME_TO_FORMAT[mime] !== detected) {
    throw new Error('Image extension, MIME type, and file signature do not match');
  }

  const img = sharp(file.path, {
    failOn: 'error',
    limitInputPixels: MAX_IMAGE_PIXELS,
  });

  const meta = await img.metadata();
  if (!meta || meta.format !== detected) {
    throw new Error('Decoded image container format does not match verified signature');
  }
  if (!meta.width || !meta.height || meta.width <= 0 || meta.height <= 0) {
    throw new Error('Image has invalid dimensions');
  }
  if (meta.width > MAX_IMAGE_DIMENSION || meta.height > MAX_IMAGE_DIMENSION) {
    throw new Error(`Image dimensions exceed maximum allowed ${MAX_IMAGE_DIMENSION}x${MAX_IMAGE_DIMENSION}px`);
  }
  if (meta.width * meta.height > MAX_IMAGE_PIXELS) {
    throw new Error('Image pixel count exceeds maximum allowed safety limit');
  }

  // Force full stream decode so truncated or corrupt compressed bodies fail here
  await sharp(file.path, { failOn: 'error', limitInputPixels: MAX_IMAGE_PIXELS }).stats();

  return {
    detectedFormat: detected,
    width: meta.width,
    height: meta.height,
  };
}

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: MAX_IMAGE_BYTES },
});

/**
 * Wraps multer upload.single('image') with clean HTTP 400/413 errors,
 * magic-byte + container consistency checks, full decode verification, and cleanup.
 */
function handleImageUpload(req, res, next) {
  upload.single('image')(req, res, async (err) => {
    if (err) {
      cleanupUploadedFile(req.file);
      if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: 'Image size must not exceed 5 MB' });
      }
      return res.status(400).json({ error: err.message || 'Invalid image upload' });
    }

    if (!req.file) {
      return next();
    }

    try {
      const verified = await validateUploadedImageFile(req.file);
      req.file.detectedFormat = verified.detectedFormat;
      req.file.imageWidth = verified.width;
      req.file.imageHeight = verified.height;
      return next();
    } catch (validationErr) {
      cleanupUploadedFile(req.file);
      return res.status(400).json({ error: validationErr.message || 'Failed to validate uploaded image' });
    }
  });
}

upload.handleImageUpload = handleImageUpload;
upload.detectImageSignature = detectImageSignature;
upload.validateUploadedImageFile = validateUploadedImageFile;
upload.cleanupUploadedFile = cleanupUploadedFile;
upload.MAX_IMAGE_BYTES = MAX_IMAGE_BYTES;
upload.MAX_IMAGE_DIMENSION = MAX_IMAGE_DIMENSION;
upload.MAX_IMAGE_PIXELS = MAX_IMAGE_PIXELS;
upload.ALLOWED_EXTENSIONS = ALLOWED_EXTENSIONS;
upload.ALLOWED_MIME_TYPES = ALLOWED_MIME_TYPES;

module.exports = upload;
