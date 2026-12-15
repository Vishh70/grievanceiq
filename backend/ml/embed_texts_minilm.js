// Helper script to compute real Xenova/all-MiniLM-L6-v2 embeddings for offline dataset preparation.
// Usage: USE_REAL_MODEL=true node backend/ml/embed_texts_minilm.js <input_texts.json> <output_embeddings.json>
const fs = require('fs');
process.env.USE_REAL_MODEL = 'true';
const { generateEmbedding, disposeExtractor } = require('../src/services/embeddingService');

async function main() {
  const [, , inPath, outPath] = process.argv;
  if (!inPath || !outPath) {
    console.error('Usage: node embed_texts_minilm.js <input_texts.json> <output_embeddings.json>');
    process.exit(1);
  }
  const texts = JSON.parse(fs.readFileSync(inPath, 'utf-8'));
  const embeddings = [];
  for (const t of texts) {
    embeddings.push(await generateEmbedding(t));
  }
  fs.writeFileSync(outPath, JSON.stringify(embeddings));
  await disposeExtractor();
  console.log(`Embedded ${embeddings.length} texts with real Xenova/all-MiniLM-L6-v2.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
