/**
 * Verify that buildPdf produces a valid PDF 1.4 binary with exact xref byte offsets,
 * matching object count, page count, embedded JPEG streams and safe text.
 */

import test from 'node:test';
import assert from 'node:assert/strict';

import { buildPdf } from '../src/ui/exportUtils.js';

test('buildPdf emits valid PDF 1.4 with exact xref offsets', () => {
  const fakeJpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
  const pages = [
    {
      title: 'Ground Floor - WEST-Facing G+1 4BHK',
      subtitle: 'Plot: 40 ft x 65 ft | Score: 100/100',
      image: { bytes: fakeJpeg, w: 1200, h: 1500 },
    },
    {
      title: 'First Floor (Bed) \\ WEST',
      subtitle: 'Plot: 40 ft x 65 ft | Score: 100/100',
      image: { bytes: fakeJpeg, w: 1200, h: 1500 },
    },
    { title: 'Rooms', subtitle: 'Clear sizes', body: 'BT /F1 9 Tf 40 700 Td (Kitchen) Tj ET' },
  ];

  const bytes = buildPdf(pages, 'PlanMyHome');
  const text = new TextDecoder('latin1').decode(bytes);

  assert.ok(text.startsWith('%PDF-1.4\n'), 'Must start with %PDF-1.4 header');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'Must end with %%EOF');
  assert.ok(text.includes('/Count 3'), 'Must declare 3 pages');
  assert.ok(text.includes('/Filter /DCTDecode'), 'Must embed JPEG stream');
  assert.ok(text.includes('(First Floor \\(Bed\\) \\\\ WEST) Tj'), 'Brackets and slashes in names must not break the page');
  assert.ok(text.includes('(Page 3 of 3) Tj') && text.includes('(Kitchen) Tj'));

  // Verify every xref byte offset actually points to "<id> 0 obj"
  const xrefMatch = text.match(/startxref\n(\d+)\n%%EOF/);
  assert.ok(xrefMatch, 'Must contain valid startxref');
  const xrefPos = Number(xrefMatch[1]);
  assert.equal(text.slice(xrefPos, xrefPos + 5), 'xref\n', 'startxref offset must point directly to xref table');

  const tableLines = text.slice(xrefPos).split('\n');
  const headerParts = tableLines[1].trim().split(' ');
  const totalEntries = Number(headerParts[1]);
  assert.equal(totalEntries, 13, 'Expected 0..12 (4 base + 2*3 for plan pages + 2 for a page of text)');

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
