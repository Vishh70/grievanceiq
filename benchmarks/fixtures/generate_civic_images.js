// benchmarks/fixtures/generate_civic_images.js
// Deterministic synthetic civic image fixture generator for Phase 2 Task 4.
// Generates 8 civic issue categories + distinct variants + resized, compressed, and cropped versions.

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '../..');
module.paths.push(path.join(ROOT_DIR, 'backend', 'node_modules'));
const sharp = require('sharp');

const OUT_DIR = path.join(__dirname, '..', '.cache', 'civic_images');

function makeSvgScene(type, variant = 0) {
  const w = 640;
  const h = 480;
  const shift = variant * 35;

  if (type === 'pothole') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="${variant === 0 ? '#4a4e54' : '#5e6268'}"/>
      <line x1="0" y1="90" x2="${w}" y2="90" stroke="#e5c158" stroke-width="8" stroke-dasharray="30,20"/>
      <ellipse cx="${310 + shift}" cy="${260 - shift/2}" rx="${115 - variant*20}" ry="${72 - variant*12}" fill="#1f1a17" stroke="#6c665f" stroke-width="14"/>
      <ellipse cx="${315 + shift}" cy="${265 - shift/2}" rx="${80 - variant*15}" ry="${46 - variant*8}" fill="#3b3026"/>
      <circle cx="${250 + shift}" cy="240" r="10" fill="#7c756d"/>
      <circle cx="${360 + shift}" cy="280" r="14" fill="#686058"/>
    </svg>`;
  }
  if (type === 'water_leakage') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="#7c7f82"/>
      <rect x="0" y="${210 + shift/2}" width="${w}" height="48" fill="#5b6d7c"/>
      <ellipse cx="${290 + shift}" cy="295" rx="180" ry="85" fill="#2a8fd6" opacity="0.85"/>
      <ellipse cx="${300 + shift}" cy="290" rx="110" ry="45" fill="#70c5ff" opacity="0.75"/>
      <path d="M ${260+shift} 230 Q ${270+shift} 160 ${290+shift} 235" stroke="#bfe6ff" stroke-width="12" fill="none"/>
    </svg>`;
  }
  if (type === 'flooding') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="180" fill="#9aa8b8"/>
      <rect x="0" y="180" width="${w}" height="300" fill="#4f6d7a"/>
      <path d="M0 240 Q160 220 320 240 T640 240" stroke="#8ecae6" stroke-width="6" fill="none"/>
      <path d="M0 320 Q160 300 320 320 T640 320" stroke="#8ecae6" stroke-width="6" fill="none"/>
      <rect x="${120 + shift}" y="170" width="140" height="75" rx="14" fill="#c1121f"/>
      <rect x="${145 + shift}" y="145" width="85" height="32" rx="8" fill="#e5e5e5"/>
    </svg>`;
  }
  if (type === 'garbage') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="#8d8a82"/>
      <rect x="40" y="340" width="560" height="140" fill="#6b675e"/>
      <ellipse cx="${320 + shift}" cy="330" rx="170" ry="95" fill="#4a5d23"/>
      <circle cx="${240 + shift}" cy="290" r="42" fill="#e63946"/>
      <circle cx="${330 + shift}" cy="270" r="48" fill="#f4a261"/>
      <circle cx="${395 + shift}" cy="310" r="38" fill="#2a9d8f"/>
      <rect x="${265 + shift}" y="235" width="60" height="45" fill="#f1faee"/>
    </svg>`;
  }
  if (type === 'electric_pole') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="#b8d4e8"/>
      <rect x="0" y="380" width="${w}" height="100" fill="#595959"/>
      <line x1="${300 + shift}" y1="390" x2="${355 + shift}" y2="40" stroke="#3c3c3c" stroke-width="20"/>
      <line x1="${290 + shift}" y1="90" x2="${410 + shift}" y2="90" stroke="#222" stroke-width="10"/>
      <path d="M 0 110 Q 190 190 ${345+shift} 90" stroke="#111" stroke-width="4" fill="none"/>
      <path d="M ${345+shift} 90 Q 430 280 ${380+shift} 375" stroke="#d90429" stroke-width="5" fill="none"/>
      <circle cx="${380+shift}" cy="365" r="14" fill="#ffb703"/>
    </svg>`;
  }
  if (type === 'streetlight') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="#0f172a"/>
      <rect x="0" y="380" width="${w}" height="100" fill="#1e293b"/>
      <rect x="${305 + shift}" y="80" width="16" height="310" fill="#64748b"/>
      <path d="M ${313+shift} 85 L ${235+shift} 115" stroke="#64748b" stroke-width="10"/>
      <ellipse cx="${230+shift}" cy="120" rx="26" ry="12" fill="#334155" stroke="#475569" stroke-width="3"/>
    </svg>`;
  }
  if (type === 'drainage') {
    return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
      <rect width="${w}" height="${h}" fill="#6c6860"/>
      <rect x="${210 + shift}" y="160" width="220" height="170" fill="#2b2620" stroke="#9b9589" stroke-width="14"/>
      <line x1="${245+shift}" y1="160" x2="${245+shift}" y2="330" stroke="#49453e" stroke-width="10"/>
      <line x1="${295+shift}" y1="160" x2="${295+shift}" y2="330" stroke="#49453e" stroke-width="10"/>
      <line x1="${345+shift}" y1="160" x2="${345+shift}" y2="330" stroke="#49453e" stroke-width="10"/>
      <line x1="${395+shift}" y1="160" x2="${395+shift}" y2="330" stroke="#49453e" stroke-width="10"/>
      <ellipse cx="${320 + shift}" cy="295" rx="135" ry="50" fill="#586327" opacity="0.85"/>
    </svg>`;
  }
  // tree_hazard
  return `<svg width="${w}" height="${h}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${w}" height="${h}" fill="#a8c3d4"/>
    <rect x="0" y="340" width="${w}" height="140" fill="#495057"/>
    <line x1="70" y1="360" x2="${490 + shift/2}" y2="270" stroke="#5c3d2e" stroke-width="34" stroke-linecap="round"/>
    <circle cx="${350 + shift/2}" cy="230" r="65" fill="#2d6a4f"/>
    <circle cx="${430 + shift/2}" cy="260" r="55" fill="#40916c"/>
    <circle cx="${270 + shift/2}" cy="255" r="50" fill="#1b4332"/>
  </svg>`;
}

async function generateFixtures() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const categories = [
    'pothole',
    'water_leakage',
    'flooding',
    'garbage',
    'electric_pole',
    'streetlight',
    'drainage',
    'tree_hazard',
  ];

  const manifest = {
    provenance: 'Deterministically generated synthetic civic hazard scenes via sharp + SVG for Phase 2 image benchmarking.',
    categories,
    records: [],
  };

  for (const cat of categories) {
    const svg0 = Buffer.from(makeSvgScene(cat, 0));
    const origPath = path.join(OUT_DIR, `${cat}_orig.jpg`);
    const origBuf = await sharp(svg0).jpeg({ quality: 90 }).toBuffer();
    fs.writeFileSync(origPath, origBuf);

    const resizedPath = path.join(OUT_DIR, `${cat}_resized_224.jpg`);
    fs.writeFileSync(resizedPath, await sharp(origBuf).resize(224, 224).jpeg({ quality: 85 }).toBuffer());

    const compressedPath = path.join(OUT_DIR, `${cat}_compressed_q30.webp`);
    fs.writeFileSync(compressedPath, await sharp(origBuf).webp({ quality: 30 }).toBuffer());

    const croppedPath = path.join(OUT_DIR, `${cat}_crop75.jpg`);
    fs.writeFileSync(croppedPath, await sharp(origBuf).extract({ left: 80, top: 60, width: 480, height: 360 }).jpeg({ quality: 88 }).toBuffer());

    const svg1 = Buffer.from(makeSvgScene(cat, 1));
    const distinctPath = path.join(OUT_DIR, `${cat}_distinct_incident.jpg`);
    fs.writeFileSync(distinctPath, await sharp(svg1).jpeg({ quality: 90 }).toBuffer());

    manifest.records.push({
      category: cat,
      orig: origPath,
      resized: resizedPath,
      compressed: compressedPath,
      cropped: croppedPath,
      distinct_same_cat: distinctPath,
    });
  }

  const manifestPath = path.join(OUT_DIR, 'manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  return manifest;
}

if (require.main === module) {
  generateFixtures().then((m) => {
    console.log(`Generated ${m.records.length * 5} synthetic civic images in ${OUT_DIR}`);
  });
}

module.exports = { generateFixtures, OUT_DIR };
