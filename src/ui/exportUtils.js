/**
 * Zero-dependency, offline floor-plan exporters:
 *   - downloadFloorImagePng(): crisp high-resolution PNG download for single-floor plans
 *   - downloadMultiFloorPdf(): genuine multi-page A4 PDF 1.4 binary download (no popup blockers!)
 *
 * Uses exact byte offsets for PDF xref tables so every PDF reader (Chrome, Edge, Acrobat, Preview)
 * opens and prints the downloaded .pdf cleanly.
 */

import { formatDims } from '../engine/config/units.js';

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

function triggerBlobDownload(blob, filename) {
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

function pdfEscapeText(str) {
  // Strip non-ASCII chars for built-in Helvetica standard encoding
  const ascii = String(str ?? '')
    .replace(/×/g, 'x')
    .replace(/[—–]/g, '-')
    .replace(/·/g, '|')
    .replace(/[^\x20-\x7E]/g, '');
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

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

/**
 * Pure binary PDF 1.4 builder embedding one high-resolution JPEG per A4 portrait page.
 *
 * Each page entry: { title, subtitle, footer, jpegBytes, imgW, imgH }
 */
export function buildMultiPagePdfBytes(pages) {
  const enc = new TextEncoder();
  const strBytes = (s) => enc.encode(s);

  // A4 portrait dimensions in PDF points (72 pt/in)
  const PAGE_W = 595.28;
  const PAGE_H = 841.89;
  const MARGIN_X = 32;
  const HEADER_TOP = 34;
  const HEADER_BOTTOM = 74;
  const FOOTER_H = 30;

  // Object numbering:
  //   1: Catalog
  //   2: Pages
  //   3: Font (Helvetica)
  //   4: Font (Helvetica-Bold)
  //   For each page i (0..n-1):
  //     pageObj     = 5 + i * 3
  //     contentObj  = 5 + i * 3 + 1
  //     imageObj    = 5 + i * 3 + 2
  const objects = [];
  const addObj = (id, bodyChunks) => {
    objects.push({ id, bodyChunks });
  };

  const pageIds = pages.map((_, i) => 5 + i * 3);

  addObj(1, [strBytes('<< /Type /Catalog /Pages 2 0 R >>')]);
  addObj(2, [strBytes(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)]);
  addObj(3, [strBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')]);
  addObj(4, [strBytes('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>')]);

  pages.forEach((p, i) => {
    const pageId = 5 + i * 3;
    const contentId = pageId + 1;
    const imgId = pageId + 2;
    const imgName = `Im${i + 1}`;

    // Compute best-fit placement rectangle inside A4 safe area
    const availW = PAGE_W - MARGIN_X * 2;
    const availH = PAGE_H - HEADER_BOTTOM - FOOTER_H - 12;
    const ratio = p.imgW / p.imgH;
    let drawW = availW;
    let drawH = drawW / ratio;
    if (drawH > availH) {
      drawH = availH;
      drawW = drawH * ratio;
    }
    const drawX = (PAGE_W - drawW) / 2;
    const drawY = FOOTER_H + (availH - drawH) / 2 + 4;

    const titleY = PAGE_H - HEADER_TOP;
    const subY = PAGE_H - HEADER_TOP - 16;
    const ruleY = PAGE_H - HEADER_BOTTOM + 12;
    const footerText = `${p.footer}  |  Page ${i + 1} of ${pages.length}`;

    const contentStream = [
      // Header bar rule
      `0.12 0.23 0.54 rg`,
      `BT /F2 14 Tf ${MARGIN_X} ${titleY.toFixed(2)} Td (${pdfEscapeText(p.title)}) Tj ET`,
      `0.35 0.42 0.52 rg`,
      `BT /F1 8.5 Tf ${MARGIN_X} ${subY.toFixed(2)} Td (${pdfEscapeText(p.subtitle)}) Tj ET`,
      `0.82 0.86 0.90 RG 0.8 w ${MARGIN_X} ${ruleY.toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${ruleY.toFixed(2)} l S`,
      // Embedded high-res floor plan image
      `q`,
      `${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawY.toFixed(2)} cm`,
      `/${imgName} Do`,
      `Q`,
      // Subtle footer rule + note
      `0.85 0.88 0.92 RG 0.6 w ${MARGIN_X} ${(FOOTER_H - 4).toFixed(2)} m ${(PAGE_W - MARGIN_X).toFixed(2)} ${(FOOTER_H - 4).toFixed(2)} l S`,
      `0.45 0.50 0.58 rg`,
      `BT /F1 7.5 Tf ${MARGIN_X} 14 Td (${pdfEscapeText(footerText)}) Tj ET`,
    ].join('\n');
    const contentBytes = strBytes(contentStream);

    addObj(pageId, [
      strBytes(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W.toFixed(2)} ${PAGE_H.toFixed(2)}] ` +
        `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /${imgName} ${imgId} 0 R >> >> ` +
        `/Contents ${contentId} 0 R >>`
      ),
    ]);

    addObj(contentId, [
      strBytes(`<< /Length ${contentBytes.length} >>\nstream\n`),
      contentBytes,
      strBytes('\nendstream'),
    ]);

    addObj(imgId, [
      strBytes(
        `<< /Type /XObject /Subtype /Image /Width ${p.imgW} /Height ${p.imgH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpegBytes.length} >>\nstream\n`
      ),
      p.jpegBytes,
      strBytes('\nendstream'),
    ]);
  });

  // Sort by object id (already sorted, kept safe) and serialize with exact byte offsets
  objects.sort((a, b) => a.id - b.id);
  const header = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);
  const chunks = [header];
  let cursor = header.length;
  const offsets = new Map();

  for (const obj of objects) {
    offsets.set(obj.id, cursor);
    const head = strBytes(`${obj.id} 0 obj\n`);
    const tail = strBytes('\nendobj\n');
    chunks.push(head, ...obj.bodyChunks, tail);
    cursor += head.length + tail.length;
    for (const b of obj.bodyChunks) cursor += b.length;
  }

  const maxId = objects[objects.length - 1].id;
  const xrefStart = cursor;
  const xrefLines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`];
  for (let id = 1; id <= maxId; id++) {
    const off = offsets.get(id) ?? 0;
    xrefLines.push(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  xrefLines.push(
    `trailer\n<< /Size ${maxId + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`
  );
  chunks.push(strBytes(xrefLines.join('')));

  return concatChunks(chunks);
}

/**
 * Download a genuine multi-page A4 PDF containing every floor of a multi-floor candidate.
 */
export async function downloadMultiFloorPdf({ candidate, unit, svgs, filename }) {
  const geom = candidate.plotGeom;
  const plotText = formatDims(geom.plotWidth, geom.plotLength, unit);
  const facing = candidate.input.facing.toUpperCase();
  const bhk = candidate.input.bhk ? ` ${candidate.input.bhk}BHK` : '';
  const floorsStr = candidate.input.floors;

  const pages = [];
  for (let i = 0; i < svgs.length; i++) {
    const floorName = candidate.floors[i]?.floorName || `Floor ${i + 1}`;
    const canvas = await svgMarkupToCanvas(svgs[i], 1750);
    const jpegBytes = dataUrlToBytes(canvas.toDataURL('image/jpeg', 0.92));
    pages.push({
      title: `${floorName} - ${facing}-Facing ${floorsStr}${bhk}`,
      subtitle: `Plot: ${plotText}  |  ${candidate.isHandDrawn ? '' : `Score: ${candidate.scores?.overall ?? '-'}/100  |  `}${candidate.strategyLabel || 'Individual House'}  |  ${new Date().toLocaleDateString()}`,
      footer: 'PlanMyHome - Verify local municipal rules, setbacks & structural design before construction.',
      jpegBytes,
      imgW: canvas.width,
      imgH: canvas.height,
    });
  }

  const pdfBytes = buildMultiPagePdfBytes(pages);
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  triggerBlobDownload(blob, filename);
}
