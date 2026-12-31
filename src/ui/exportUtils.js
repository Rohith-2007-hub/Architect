/**
 * Files made in the browser, without any library: pictures of plans (PNG, JPEG) and PDF pages.
 * The PDF writer keeps exact byte offsets, so that every PDF reader opens the file cleanly.
 */

function ensureSvgDimensions(svgMarkup) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml');
  const svgEl = doc.documentElement;
  if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg') {
    throw new Error('Invalid floor-plan SVG markup.');
  }
  if (!svgEl.getAttribute('xmlns')) {
    svgEl.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  const vbRaw = svgEl.getAttribute('viewBox');
  let natW = Number(svgEl.getAttribute('width')) || 0;
  let natH = Number(svgEl.getAttribute('height')) || 0;
  if (vbRaw) {
    const parts = vbRaw.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && parts[2] > 0 && parts[3] > 0) {
      natW = parts[2];
      natH = parts[3];
    }
  }
  if (natW <= 0 || natH <= 0) {
    natW = 900;
    natH = 1100;
  }
  svgEl.setAttribute('width', String(natW));
  svgEl.setAttribute('height', String(natH));
  const serialized = new XMLSerializer().serializeToString(svgEl);
  return { serialized, natW, natH };
}

/**
 * Render an SVG floor plan string onto an offscreen white-backed Canvas.
 */
export async function svgMarkupToCanvas(svgMarkup, maxSidePx = 1800) {
  const { serialized, natW, natH } = ensureSvgDimensions(svgMarkup);
  const scale = Math.min(2.6, Math.max(1.2, maxSidePx / Math.max(natW, natH)));
  const outW = Math.round(natW * scale);
  const outH = Math.round(natH * scale);

  const blob = new Blob([serialized], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);

  try {
    const img = new Image();
    img.decoding = 'sync';
    await new Promise((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Failed to rasterize floor-plan SVG.'));
      img.src = url;
    });

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(img, 0, 0, outW, outH);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Download a crisp high-resolution PNG image of a single floor plan SVG.
 */
export async function downloadFloorImagePng(svgMarkup, filename) {
  const canvas = await svgMarkupToCanvas(svgMarkup, 2000);
  const blob = await new Promise((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Could not encode PNG image.'));
    }, 'image/png');
  });
  triggerBlobDownload(blob, filename);
}

function dataUrlToBytes(dataUrl) {
  const base64 = dataUrl.split(',')[1];
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export async function svgToJpeg(svg) {
  const canvas = await svgMarkupToCanvas(svg, 2200);
  return { bytes: dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92)), w: canvas.width, h: canvas.height };
}

/** Text for the PDF's built-in letters, which know only plain English ones. */
const plain = (str) => String(str ?? '').replace(/×/g, 'x').replace(/[—–‑−]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/₹\s*/g, 'Rs ').replace(/²/g, '2').replace(/·/g, '|').replace(/[^\x20-\x7E]/g, '');
export const pdfText = (str) => plain(str).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');

/** How wide each letter of Helvetica is, from the space to "~", in thousandths of its size. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
export const textWidth = (str, size, bold = false) =>
  ([...plain(str)].reduce((sum, c) => sum + WIDTHS[c.charCodeAt(0) - 32] * (bold && /[A-Za-z]/.test(c) ? 1.06 : 1), 0) * size) / 1000;

function concatChunks(chunks) {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

export const A4 = Object.freeze({ w: 595.28, h: 841.89 });

/**
 * A PDF of A4 pages. Each page has { title, subtitle } and either { image: { bytes, w, h } }, one JPEG
 * fitted to the page, or { body }, drawing commands for a page of text.
 */
export function buildPdf(pages, footer = '') {
  const enc = new TextEncoder();
  const LEFT = 40;
  const TOP = 78;
  const FOOT = 34;
  const objects = [];
  const add = (...body) => objects.push(body.map((b) => (typeof b === 'string' ? enc.encode(b) : b)));
  const stream = (dict, bytes) => add(`<< ${dict} /Length ${bytes.length} >>\nstream\n`, bytes, '\nendstream');

  // 1 catalogue, 2 list of pages, 3 and 4 letters, then for each page itself, its drawing and its picture
  let id = 5;
  const ids = pages.map((p) => {
    const mine = id;
    id += p.image ? 3 : 2;
    return mine;
  });
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add(`<< /Type /Pages /Kids [${ids.map((i) => `${i} 0 R`).join(' ')}] /Count ${pages.length} >>`);
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>');
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>');

  pages.forEach((p, i) => {
    const count = `Page ${i + 1} of ${pages.length}`;
    const right = A4.w - LEFT;
    const ops = [
      `0.18 0.16 0.15 rg BT /F2 17 Tf ${LEFT} ${A4.h - 46} Td (${pdfText(p.title)}) Tj ET`,
      `0.39 0.36 0.34 rg BT /F1 9 Tf ${LEFT} ${A4.h - 62} Td (${pdfText(p.subtitle)}) Tj ET`,
      `0.48 0.36 0.27 RG 1.4 w ${LEFT} ${A4.h - 72} m ${right} ${A4.h - 72} l S`,
      `0.39 0.36 0.34 rg BT /F1 7.5 Tf ${LEFT} 20 Td (${pdfText(footer)}) Tj ET`,
      `BT /F1 7.5 Tf ${(right - textWidth(count, 7.5)).toFixed(2)} 20 Td (${count}) Tj ET`,
    ];
    if (p.image) {
      const scale = Math.min((A4.w - 48) / p.image.w, (A4.h - TOP - FOOT) / p.image.h);
      const [w, h] = [p.image.w * scale, p.image.h * scale];
      ops.push(`q ${w.toFixed(2)} 0 0 ${h.toFixed(2)} ${((A4.w - w) / 2).toFixed(2)} ${(FOOT + (A4.h - TOP - FOOT - h) / 2).toFixed(2)} cm /Im Do Q`);
    } else ops.push(p.body);
    const picture = p.image ? ` /XObject << /Im ${ids[i] + 2} 0 R >>` : '';
    add(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${picture} >> /Contents ${ids[i] + 1} 0 R >>`);
    stream('', enc.encode(ops.join('\n')));
    if (p.image) stream(`/Type /XObject /Subtype /Image /Width ${p.image.w} /Height ${p.image.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode`, p.image.bytes);
  });

  const chunks = [new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  let cursor = chunks[0].length;
  const put = (bytes) => {
    chunks.push(bytes);
    cursor += bytes.length;
  };
  const offsets = objects.map((body, i) => {
    const at = cursor;
    put(enc.encode(`${i + 1} 0 obj\n`));
    body.forEach(put);
    put(enc.encode('\nendobj\n'));
    return at;
  });
  put(enc.encode(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${cursor}\n%%EOF\n`));
  return concatChunks(chunks);
}
