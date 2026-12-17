const fs = require("fs");
const path = require("path");
const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const serviceAccount = require("./serviceAccountKey.json");

initializeApp({
  credential: cert(serviceAccount),
});

const db = getFirestore();
const csvPath = path.join(__dirname, "papers.csv");
const papersDir = path.join(__dirname, "public", "papers");
// Robust CSV parser supporting quoted fields with commas/newlines
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ",") {
        row.push(field.trim());
        field = "";
      } else if (ch === "\r" && next === "\n") {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = "";
        i++;
      } else if (ch === "\n" || ch === "\r") {
        row.push(field.trim());
        rows.push(row);
        row = [];
        field = "";
      } else {
        field += ch;
      }
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    rows.push(row);
  }
  return rows;
}

function normalize(str) {
  return (str || "")
    .toLowerCase()
    .replace(/\.pdf$/i, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

async function sync() {
  const rawCsv = fs.readFileSync(csvPath, "utf8");
  const rows = parseCSV(rawCsv);
  const headers = rows[0].map((h) => h.replace(/^\uFEFF/, "").trim());

  const idx = {
    id: headers.findIndex((h) => h.toLowerCase() === "id"),
    doi: headers.findIndex((h) => h.toLowerCase() === "doi"),
    title: headers.findIndex((h) => h.toLowerCase() === "title"),
    availability: headers.findIndex((h) => h.toLowerCase() === "availability"),
    attachment: headers.findIndex((h) => h.toLowerCase() === "attachment"),
    comments: headers.findIndex((h) => h.toLowerCase() === "comments"),
  };

  // Index local PDFs in public/papers/
  const localFiles = fs.readdirSync(papersDir).filter((f) => f.toLowerCase().endsWith(".pdf"));
  const exactMap = new Map();
  const normMap = new Map();

  for (const file of localFiles) {
    exactMap.set(file.toLowerCase(), file);
    normMap.set(normalize(file), file);
  }

  // Clear existing docs in "papers" collection so there are no duplicates
  const existing = await db.collection("papers").get();
  if (!existing.empty) {
    const delBatch = db.batch();
    existing.docs.forEach((d) => delBatch.delete(d.ref));
    await delBatch.commit();
    console.log(`Cleared ${existing.size} old Firestore documents.`);
  }

  let matchedCount = 0;
  let unavailableCount = 0;

  // Upload all CSV rows in batches of 400
  let batch = db.batch();
  let opCount = 0;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    if (!r || r.length === 0 || r.every((c) => !c)) continue;

    const rawId = r[idx.id] || "";
    const cleanId = rawId.replace(/\.pdf$/i, "").trim();
    const doi = r[idx.doi] || "";
    const title = r[idx.title] || cleanId || "Untitled";
    const attachmentRaw = r[idx.attachment] || "";
    const comments = r[idx.comments] || "";

    // Extract filename from Airtable Attachment column e.g. "My Paper.pdf (https://...)"
    const attachmentFile = attachmentRaw.replace(/\s*\(https?:\/\/[^)]+\)\s*$/i, "").trim();

    // Match against local files in public/papers/
    let matchedFile =
      exactMap.get(attachmentFile.toLowerCase()) ||
      exactMap.get(`${title}.pdf`.toLowerCase()) ||
      exactMap.get(rawId.toLowerCase()) ||
      normMap.get(normalize(attachmentFile)) ||
      normMap.get(normalize(title)) ||
      normMap.get(normalize(cleanId)) ||
      "";

    const hasDownload = Boolean(matchedFile);
    if (hasDownload) matchedCount++;
    else unavailableCount++;

    const docId = cleanId || `paper_${String(i).padStart(4, "0")}`;
    const docRef = db.collection("papers").doc(docId.replace(/\//g, "_"));

    batch.set(docRef, {
      id: cleanId,
      title,
      doi,
      comments,
      filename: matchedFile,
      downloadUrl: hasDownload ? `/papers/${encodeURIComponent(matchedFile)}` : "",
      availability: hasDownload ? "Available" : "Not available",
    });

    opCount++;
    if (opCount === 400) {
      await batch.commit();
      batch = db.batch();
      opCount = 0;
    }
  }

  if (opCount > 0) {
    await batch.commit();
  }

  console.log(`Sync complete!`);
  console.log(`- Available (matched to local PDF): ${matchedCount}`);
  console.log(`- Not available (no local PDF):     ${unavailableCount}`);
}

sync().catch((err) => {
  console.error("Sync failed:", err);
  process.exit(1);
});