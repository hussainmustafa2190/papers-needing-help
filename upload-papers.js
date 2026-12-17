const fs = require('fs');
const path = require('path');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const serviceAccount = require('./serviceAccountKey.json');

initializeApp({
  credential: cert(serviceAccount)
});

const db = getFirestore();
const pdfDir = path.join(__dirname, 'public', 'papers');

async function run() {
  const files = fs.readdirSync(pdfDir).filter(f => f.toLowerCase().endsWith('.pdf'));

  for (const file of files) {
    const cleanTitle = file.replace(/\.pdf$/i, '').replace(/_Emphasis[^_]*_/g, '');
    await db.collection('papers').add({
      title: cleanTitle,
      filename: file,
      downloadUrl: `/papers/${encodeURIComponent(file)}`
    });
    console.log(`Added: ${cleanTitle}`);
  }
  console.log(`Finished! ${files.length} papers added.`);
}

run();