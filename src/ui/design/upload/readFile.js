/** Opens a customer's file in the browser and gives its pages as pictures. Nothing is sent anywhere. */

export const MOST_PAGES = 5;
const MOST_BYTES = 20 * 1024 * 1024;
const LONG_SIDE = 2400;
const VENDOR = '/src/vendor/pdfjs';

/** A file that cannot be used; its message says what to do instead. */
export class FileProblem extends Error {}

const KNOWN = [
  ['pdf', (s) => s.slice(0, 1024).includes('%PDF-')],
  ['picture', (s) => s.startsWith('\xff\xd8\xff') || s.startsWith('\x89PNG') || s.startsWith('GIF8') || s.startsWith('BM') || (s.startsWith('RIFF') && s.slice(8, 12) === 'WEBP') || s.slice(4, 12) === 'ftypavif'],
  ['heic', (s) => /^ftyp(hei|hev|mif1|msf1)/.test(s.slice(4, 16))],
  ['cad', (s, name) => /^AC10\d\d/.test(s) || /\.(dwg|dxf|dwf|skp|rvt)$/i.test(name)],
];
const HELP = {
  cad: 'This is a CAD file, which a browser cannot open. In your CAD program choose Export or Plot to PDF, or ask your architect for a PDF or JPG.',
  heic: 'This browser cannot open iPhone HEIC photos. Take a screenshot of the photo and upload that, or save it as JPG first.',
  other: 'This kind of file cannot be opened here. Use a PDF, or a photo or picture in JPG or PNG.',
  broken: 'This file is damaged or incomplete. Try saving or downloading it again.',
};

export async function openFiles(files) {
  const pages = [];
  for (const file of files) {
    if (file.size > MOST_BYTES) throw new FileProblem('This file is larger than 20 MB. Save a smaller copy, or take a photo of the plan.');
    if (!file.size) throw new FileProblem(HELP.broken);
    const start = String.fromCharCode(...new Uint8Array(await file.slice(0, 1024).arrayBuffer()));
    const kind = KNOWN.find(([, test]) => test(start, file.name))?.[0] || 'other';
    if (kind === 'cad' || kind === 'other') throw new FileProblem(HELP[kind]);
    pages.push(...(kind === 'pdf' ? await openPdf(file) : [await openPicture(file, kind)]));
    if (pages.length > MOST_PAGES) throw new FileProblem(`Up to ${MOST_PAGES} pages can be opened at once. Choose only the floor plans.`);
  }
  return pages;
}

export function sheet(w, h) {
  const c = document.createElement('canvas');
  [c.width, c.height] = [Math.max(1, Math.round(w)), Math.max(1, Math.round(h))];
  const g = c.getContext('2d', { willReadFrequently: true });
  g.fillStyle = '#fff'; // see-through pictures and PDF pages have no paper of their own
  g.fillRect(0, 0, c.width, c.height);
  g.imageSmoothingQuality = 'high';
  return [c, g];
}

async function openPicture(file, kind) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    throw new FileProblem(kind === 'heic' ? HELP.heic : HELP.broken);
  }
  if (Math.min(bitmap.width, bitmap.height) < 200) throw new FileProblem('This picture is too small to read. Use one that is at least 600 dots wide.');
  const k = Math.min(1, LONG_SIDE / Math.max(bitmap.width, bitmap.height));
  const [canvas, g] = sheet(bitmap.width * k, bitmap.height * k);
  g.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas;
}

async function openPdf(file) {
  let pdfjs;
  try {
    pdfjs = await import(`${VENDOR}/pdf.min.js`);
  } catch {
    throw new FileProblem('The PDF reader could not be loaded. Check your connection and try again, or use a JPG.');
  }
  pdfjs.GlobalWorkerOptions.workerSrc = `${VENDOR}/pdf.worker.min.js`;
  const task = pdfjs.getDocument({ data: await file.arrayBuffer(), useWasm: false, wasmUrl: `${VENDOR}/`, isEvalSupported: false, enableXfa: false });
  try {
    const pdf = await task.promise;
    if (pdf.numPages > MOST_PAGES) throw new FileProblem(`This PDF has ${pdf.numPages} pages. Save a copy with only the floor plans, up to ${MOST_PAGES} pages.`);
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: LONG_SIDE / Math.max(size.width, size.height) });
      const [canvas, canvasContext] = sheet(viewport.width, viewport.height);
      await page.render({ canvas, canvasContext, viewport }).promise;
      pages.push(canvas);
    }
    return pages;
  } catch (err) {
    if (err instanceof FileProblem) throw err;
    throw new FileProblem(err?.name === 'PasswordException' ? 'This PDF is locked with a password. Save a copy without the password and upload that.' : HELP.broken);
  } finally {
    task.destroy();
  }
}
