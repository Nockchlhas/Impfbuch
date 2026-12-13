// Texterkennung direkt auf dem iPhone:
//  - PDFs mit Textebene: Text wird direkt ausgelesen (schnell, fehlerfrei)
//  - Fotos und eingescannte PDFs: Tesseract (läuft lokal, nichts verlässt das Gerät)

const base = new URL('../vendor/', import.meta.url).href;
let pdfjsP = null;
let workerP = null;

async function pdfjs() {
  if (!pdfjsP) {
    pdfjsP = import(`${base}pdfjs/pdf.min.mjs`).then((lib) => {
      lib.GlobalWorkerOptions.workerSrc = `${base}pdfjs/pdf.worker.min.mjs`;
      return lib;
    });
  }
  return pdfjsP;
}

async function tesseract(onProgress) {
  if (!workerP) {
    workerP = (async () => {
      const { default: T } = await import(`${base}tesseract/tesseract.esm.min.js`);
      return T.createWorker('deu', 1, {
        workerPath: `${base}tesseract/worker.min.js`,
        corePath: `${base}tesseract-core/`,
        langPath: `${base}lang`,
        workerBlobURL: false,
        logger: (m) => tesseract.onProgress?.(m),
      });
    })();
    workerP.catch(() => { workerP = null; });
  }
  tesseract.onProgress = onProgress;
  return workerP;
}

export async function openPdf(blob) {
  const lib = await pdfjs();
  return lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
}

// Text einer PDF-Seite zeilenweise zusammensetzen
function pageLines(content) {
  const rows = [];
  for (const it of content.items) {
    if (!it.str || !it.str.trim()) continue;
    const y = it.transform[5], x = it.transform[4];
    let row = rows.find((r) => Math.abs(r.y - y) < Math.max(2, (it.height || 10) * 0.45));
    if (!row) { row = { y, items: [] }; rows.push(row); }
    row.items.push({ x, s: it.str });
  }
  rows.sort((a, b) => b.y - a.y);
  return rows.map((r) => r.items.sort((a, b) => a.x - b.x).map((i) => i.s).join('  ')).join('\n');
}

export async function renderPdfPage(pdf, n, scale = 2) {
  const page = await pdf.getPage(n);
  const vp = page.getViewport({ scale });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(vp.width);
  canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
  return canvas;
}

// Bild verkleinern (Speicherplatz) und als JPEG liefern; liefert auch ein Canvas für die Erkennung
export async function prepareImage(file, maxSide = 2200) {
  const bmp = await createImageBitmap(file).catch(async () => {
    const img = new Image();
    img.src = URL.createObjectURL(file);
    await img.decode();
    return img;
  });
  const w = bmp.width, h = bmp.height;
  const f = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * f);
  canvas.height = Math.round(h * f);
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.85));
  return { blob: blob || file, canvas };
}

async function ocrCanvas(canvas, onProgress, label) {
  const worker = await tesseract((m) => {
    if (m.status === 'recognizing text') onProgress?.(`${label}Text wird erkannt … ${Math.round(m.progress * 100)} %`);
    else if (/load|initializ/i.test(m.status)) onProgress?.('Texterkennung wird geladen …');
  });
  const { data } = await worker.recognize(canvas);
  return data.text || '';
}

// Liefert { text, method } für eine Datei (Bild oder PDF)
export async function extractText(file, { onProgress, canvas } = {}) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
  if (isPdf) {
    onProgress?.('PDF wird gelesen …');
    const pdf = await openPdf(file);
    const pages = Math.min(pdf.numPages, 6);
    let text = '';
    for (let n = 1; n <= pages; n++) {
      const page = await pdf.getPage(n);
      text += pageLines(await page.getTextContent()) + '\n';
    }
    if (text.replace(/\s/g, '').length > 40) return { text, method: 'pdf' };
    // Eingescanntes PDF ohne Text: Seiten als Bild erkennen
    let ocr = '';
    for (let n = 1; n <= Math.min(pages, 3); n++) {
      const c = await renderPdfPage(pdf, n, 2.2);
      ocr += (await ocrCanvas(c, onProgress, pages > 1 ? `Seite ${n}: ` : '')) + '\n';
    }
    return { text: ocr, method: 'ocr' };
  }
  const c = canvas || (await prepareImage(file)).canvas;
  return { text: await ocrCanvas(c, onProgress, ''), method: 'ocr' };
}
