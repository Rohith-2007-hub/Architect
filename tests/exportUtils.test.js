/**
 * Verify that buildMultiPagePdfBytes produces a valid PDF 1.4 binary with exact
 * xref byte offsets, matching object count, page count, and embedded JPEG streams.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMultiPagePdfBytes } from '../src/ui/exportUtils.js';

test('buildMultiPagePdfBytes emits valid PDF 1.4 with exact xref offsets', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const pages = [
    {
      title: 'Ground Floor - WEST-Facing G+1 4BHK',
      subtitle: 'Plot: 40 ft x 65 ft | Score: 100/100',
      footer: 'Vastu Floor Plan Studio',
      jpegBytes: fakeJpeg,
      imgW: 1200,
      imgH: 1500,
    },
    {
      title: 'First Floor - WEST-Facing G+1 4BHK',
      subtitle: 'Plot: 40 ft x 65 ft | Score: 100/100',
      footer: 'Vastu Floor Plan Studio',
      jpegBytes: fakeJpeg,
      imgW: 1200,
      imgH: 1500,
    },
  ];

  const bytes = buildMultiPagePdfBytes(pages);
  const text = new TextDecoder('latin1').decode(bytes);

  assert.ok(text.startsWith('%PDF-1.4\n'), 'Must start with %PDF-1.4 header');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'Must end with %%EOF');
  assert.ok(text.includes('/Count 2'), 'Must declare 2 pages');
  assert.ok(text.includes('/Filter /DCTDecode'), 'Must embed JPEG stream');

  // Verify every xref byte offset actually points to "<id> 0 obj"
  const xrefMatch = text.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(xrefMatch, 'Must contain valid startxref');
  const xrefPos = Number(xrefMatch[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 5), 'xref\n', 'startxref offset must point directly to xref table');

  const tableLines = text.slice(xrefPos).split('\n');
  const headerParts = tableLines[1].trim().split(' ');
  const totalEntries = Number(headerParts[1]);
  assert.equal(totalEntries, 11, 'Expected 0..10 (4 base + 2*3 page objs)');

  for (let id = 1; id < totalEntries; id++) {
    const entry = tableLines[2 + id];
    const offset = Number(entry.slice(0, 10));
    const expectedPrefix = `${id} 0 obj\n`;
    assert.equal(
      text.slice(offset, offset + expectedPrefix.length),
      expectedPrefix,
      `xref offset for object ${id} (${offset}) must point directly to "${expectedPrefix.trim()}"`
    );
  }
});
