const fs = require('fs');
const path = require('path');
const { parse } = require('csv-parse/sync');
const admin = require('firebase-admin');

// We will replace this in Phase 3 with your real Firebase Storage bucket name
const BUCKET_NAME = 'YOUR_PROJECT_ID.firebasestorage.app';

const serviceAccount = require('../serviceAccountKey.json');

admin.initializeApp({
  credential: admin.credential.cert(serviceAccount),
  storageBucket: BUCKET_NAME,
});

const db = admin.firestore();
const bucket = admin.storage().bucket();

async function runMigration() {
  const csvPath = path.join(__dirname, '../papers.csv');
  const csvData = fs.readFileSync(csvPath, 'utf8');
  const records = parse(csvData, { columns: true, skip_empty_lines: true, bom: true });

  const localPdfDir = path.join(__dirname, '../local_pdfs');
  if (!fs.existsSync(localPdfDir)) {
    console.error(`Error: Folder not found at ${localPdfDir}`);
    process.exit(1);
  }

  console.log(`Loaded ${records.length} CSV rows. Scanning ${localPdfDir}...\n`);

  let uploadedCount = 0;
  let missingCount = 0;

  for (const row of records) {
    const rawId = (row.ID || '').trim();
    if (!rawId) continue;

    const pdfFilename = rawId.toLowerCase().endsWith('.pdf') ? rawId : `${rawId}.pdf`;
    const docId = pdfFilename.replace(/\.pdf$/i, '');
    const localFilePath = path.join(localPdfDir, pdfFilename);

    let pdfUrl = null;

    if (fs.existsSync(localFilePath)) {
      const storagePath = `papers/${pdfFilename}`;
      try {
        console.log(`[Uploading] ${pdfFilename} -> Firebase Storage...`);
        await bucket.upload(localFilePath, {
          destination: storagePath,
          metadata: { contentType: 'application/pdf' },
        });

        const file = bucket.file(storagePath);
        await file.makePublic();
        pdfUrl = `https://storage.googleapis.com/${BUCKET_NAME}/${encodeURIComponent(storagePath).replace(/%2F/g, '/')}`;
        uploadedCount++;
      } catch (err) {
        console.error(`[ERROR]     Failed to upload ${pdfFilename}: ${err.message}`);
      }
    } else {
      console.log(`[Missing]   No local file found for ${pdfFilename} — marking as Needed`);
      missingCount++;
    }

    const isAvailable = pdfUrl !== null;

    await db.collection('papers').doc(docId).set({
      id: pdfFilename,
      doi: (row.DOI || '').trim(),
      title: (row.Title || '').trim(),
      availability: isAvailable ? 'Available' : 'Not available',
      comments: (row.Comments || '').trim(),
      pdfUrl: pdfUrl,
      updatedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  }

  console.log('\n--- Migration Complete ---');
  console.log(`Uploaded & Available: ${uploadedCount}`);
  console.log(`Missing (Needed):     ${missingCount}`);
}

runMigration();