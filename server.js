// server.js
const express = require("express");
const multer = require("multer");
const fs = require("fs");
const path = require("path");
const { PDFDocument } = require("pdf-lib");

const app = express();
const PORT = process.env.PORT || 3000;

// ---------- Middleware ----------
app.use(express.urlencoded({ extended: true }));
app.use(express.static("public"));

// Multer upload setup
const upload = multer({
  dest: "uploads/",
  limits: {
    fileSize: 25 * 1024 * 1024, // 25MB per file
  },
});

// Helper: delete temp file safely
function safeUnlink(filePath) {
  fs.unlink(filePath, (err) => {
    if (err) console.warn("Failed to remove temp file:", filePath);
  });
}

// ---------- ROUTES ----------

// Home page
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

// ---- MERGE PDFs ----
app.post("/merge", upload.array("pdfs"), async (req, res) => {
  try {
    if (!req.files || req.files.length < 2) {
      return res.status(400).send("Please upload at least 2 PDF files.");
    }

    const mergedPdf = await PDFDocument.create();

    for (const file of req.files) {
      const filePath = path.join(__dirname, file.path);
      const bytes = fs.readFileSync(filePath);

      const pdf = await PDFDocument.load(bytes);
      const pages = await mergedPdf.copyPages(pdf, pdf.getPageIndices());
      pages.forEach((p) => mergedPdf.addPage(p));

      safeUnlink(filePath);
    }

    const mergedBytes = await mergedPdf.save();

    res.setHeader(
      "Content-Disposition",
      'attachment; filename="merged.pdf"'
    );
    res.setHeader("Content-Type", "application/pdf");
    return res.send(Buffer.from(mergedBytes));
  } catch (err) {
    console.error(err);
    return res.status(500).send("Error merging PDFs.");
  }
});

// ---- SPLIT PDF ----
// ranges in body.pages, e.g. "1-3,5,7-8"
app.post("/split", upload.single("pdf"), async (req, res) => {
  const tmpFile = req.file ? path.join(__dirname, req.file.path) : null;

  try {
    if (!req.file) {
      return res.status(400).send("Please upload a PDF file.");
    }

    const rangeText = (req.body.pages || "").trim();
    if (!rangeText) {
      return res.status(400).send("Please enter page ranges.");
    }

    // Parse ranges string into array of 0-based page indices
    function parseRanges(rangeStr, maxPages) {
      const pages = new Set();
      const parts = rangeStr.split(",");
      for (let p of parts) {
        p = p.trim();
        if (!p) continue;
        if (p.includes("-")) {
          const [startStr, endStr] = p.split("-");
          let start = parseInt(startStr, 10);
          let end = parseInt(endStr, 10);
          if (isNaN(start) || isNaN(end)) continue;
          if (start < 1) start = 1;
          if (end > maxPages) end = maxPages;
          for (let i = start; i <= end; i++) {
            pages.add(i - 1); // 0-based
          }
        } else {
          let pageNum = parseInt(p, 10);
          if (!isNaN(pageNum) && pageNum >= 1 && pageNum <= maxPages) {
            pages.add(pageNum - 1);
          }
        }
      }
      return Array.from(pages).sort((a, b) => a - b);
    }

    const originalBytes = fs.readFileSync(tmpFile);
    const originalPdf = await PDFDocument.load(originalBytes);
    const totalPages = originalPdf.getPageCount();

    const targetPageIndices = parseRanges(rangeText, totalPages);
    if (targetPageIndices.length === 0) {
      return res.status(400).send("No valid page numbers in range.");
    }

    const outPdf = await PDFDocument.create();
    const copied = await outPdf.copyPages(originalPdf, targetPageIndices);
    copied.forEach((page) => outPdf.addPage(page));

    const outBytes = await outPdf.save();

    res.setHeader(
      "Content-Disposition",
      'attachment; filename="split.pdf"'
    );
    res.setHeader("Content-Type", "application/pdf");
    return res.send(Buffer.from(outBytes));
  } catch (err) {
    console.error(err);
    return res.status(500).send("Error splitting PDF.");
  } finally {
    if (tmpFile) safeUnlink(tmpFile);
  }
});

// ---- JPG/PNG -> PDF ----
app.post("/jpg-to-pdf", upload.array("images"), async (req, res) => {
  try {
    if (!req.files || req.files.length === 0) {
      return res.status(400).send("Please upload at least one image.");
    }

    const pdfDoc = await PDFDocument.create();

    for (const file of req.files) {
      const filePath = path.join(__dirname, file.path);
      const bytes = fs.readFileSync(filePath);

      let embedded;
      if (file.mimetype === "image/jpeg" || file.mimetype === "image/jpg") {
        embedded = await pdfDoc.embedJpg(bytes);
      } else if (file.mimetype === "image/png") {
        embedded = await pdfDoc.embedPng(bytes);
      } else {
        safeUnlink(filePath);
        continue; // skip unsupported
      }

      const { width, height } = embedded.size();
      const page = pdfDoc.addPage([width, height]);
      page.drawImage(embedded, {
        x: 0,
        y: 0,
        width,
        height,
      });

      safeUnlink(filePath);
    }

    const outBytes = await pdfDoc.save();

    res.setHeader(
      "Content-Disposition",
      'attachment; filename="images.pdf"'
    );
    res.setHeader("Content-Type", "application/pdf");
    return res.send(Buffer.from(outBytes));
  } catch (err) {
    console.error(err);
    return res.status(500).send("Error converting images to PDF.");
  }
});

// ---- METADATA VIEWER ----
app.post("/metadata", upload.single("pdf"), async (req, res) => {
  const tmpFile = req.file ? path.join(__dirname, req.file.path) : null;

  try {
    if (!req.file) {
      return res.status(400).send("Please upload a PDF file.");
    }

    const bytes = fs.readFileSync(tmpFile);
    const pdfDoc = await PDFDocument.load(bytes);

    const info = {
      title: pdfDoc.getTitle() || null,
      author: pdfDoc.getAuthor() || null,
      subject: pdfDoc.getSubject() || null,
      creator: pdfDoc.getCreator() || null,
      producer: pdfDoc.getProducer() || null,
      keywords: pdfDoc.getKeywords() || null,
      createdAt: pdfDoc.getCreationDate() || null,
      modifiedAt: pdfDoc.getModificationDate() || null,
      pageCount: pdfDoc.getPageCount(),
    };

    // Simple HTML response
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.write("<!DOCTYPE html><html><head><meta charset='UTF-8'><title>PDF Metadata</title>");
    res.write(
      "<style>body{font-family:system-ui;padding:20px;background:#f4f5fb;}h1{margin-top:0;}table{border-collapse:collapse;}td{padding:6px 10px;border-bottom:1px solid #ddd;}</style>"
    );
    res.write("</head><body>");
    res.write("<h1>PDF Metadata</h1>");
    res.write("<table>");
    for (const [key, value] of Object.entries(info)) {
      res.write(
        `<tr><td><strong>${key}</strong></td><td>${value !== null ? String(
          value
        ) : "<em>not set</em>"}</td></tr>`
      );
    }
    res.write("</table>");
    res.write(
      "<p><a href='/'>⬅ Back to tools</a></p></body></html>"
    );
    res.end();
  } catch (err) {
    console.error(err);
    return res.status(500).send("Error reading metadata.");
  } finally {
    if (tmpFile) safeUnlink(tmpFile);
  }
});

// ---------- START SERVER ----------
app.listen(PORT, () => {
  console.log(`PDF Tools server running at http://localhost:${PORT}`);
});
