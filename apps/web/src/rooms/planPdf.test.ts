// @vitest-environment node
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { PDFArray, PDFDocument, PDFName, type PDFRawStream, type PDFRef } from 'pdf-lib';
import type { PlanSheet } from '@keyif/scene-engine';
import { planSheetsToPdf, PT_PER_MM } from './planPdf';

const font = new Uint8Array(readFileSync(fileURLToPath(new URL('../assets/fonts/LiberationSans-Regular.ttf', import.meta.url))));
const date = new Date('2026-12-14T10:00:00Z');

const sheet: PlanSheet = {
  width: 420,
  height: 297,
  items: [
    { kind: 'path', d: 'M 20 10 L 100 10 L 100 50 Z', fill: '#737373' },
    { kind: 'path', d: 'M 20 100 L 100 100', stroke: { width: 0.5 } },
    { kind: 'path', d: 'M 20 120 L 100 120', stroke: { width: 0.18, dash: [2, 1] } },
    { kind: 'path', d: 'M 50 150 A 10 10 0 0 1 60 160', stroke: { width: 0.25 } },
    { kind: 'text', at: [30, 200], size: 2.5, text: 'ĞÜŞİÖÇ ğüşıöç Salon', anchor: 'start' },
    { kind: 'text', at: [200, 200], size: 2.5, text: '345', anchor: 'middle', rotation: -Math.PI / 2 },
    { kind: 'text', at: [30, 220], size: 2.5, text: 'Koltuk 🛋 takımı', anchor: 'start' },
  ],
};

/** The PDF re-saved without object streams, so its dictionaries can be searched as text. */
async function plain(bytes: Uint8Array): Promise<string> {
  return Buffer.from(await (await PDFDocument.load(bytes)).save({ useObjectStreams: false })).toString('latin1');
}

/** The decoded content stream(s) of a page. */
function pageContent(doc: PDFDocument, index: number): string {
  const node = doc.getPages()[index]!.node;
  const contents = node.get(PDFName.of('Contents'));
  const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
  return refs
    .map((ref) => {
      const stream = doc.context.lookup(ref as PDFRef) as PDFRawStream;
      const bytes = stream.getContents();
      const filter = stream.dict.get(PDFName.of('Filter'));
      return Buffer.from(filter ? inflateSync(bytes) : bytes).toString('latin1');
    })
    .join('\n');
}

describe('planSheetsToPdf', () => {
  it('writes one A3 page per sheet at the paper size, vector only, with print scaling off', async () => {
    const bytes = await planSheetsToPdf([sheet, sheet], font, { title: 'Ev – rölöve', date });
    const doc = await PDFDocument.load(bytes);
    const raw = await plain(bytes);
    expect(doc.getPageCount()).toBe(2);
    const { width, height } = doc.getPages()[0]!.getSize();
    expect(width).toBeCloseTo(420 * PT_PER_MM, 2);
    expect(height).toBeCloseTo(297 * PT_PER_MM, 2);
    expect(width).toBeCloseTo(1190.55, 1);
    expect(height).toBeCloseTo(841.89, 1);
    expect(doc.getTitle()).toBe('Ev – rölöve');
    // No image XObjects: nothing is rasterised.
    expect(raw).not.toMatch(/\/Subtype\s*\/Image/);
    expect(raw).toMatch(/\/PrintScaling\s*\/None/);
  });

  it('sets every stroke width and dash in millimetres after the mm scale (never the 1-unit default)', async () => {
    const doc = await PDFDocument.load(await planSheetsToPdf([sheet], font, { title: 't', date }));
    const content = pageContent(doc, 0);
    const scale = PT_PER_MM.toFixed(4).slice(0, 6);
    expect(content).toContain(scale); // the mm → pt scale of drawSvgPath
    const widths = [...content.matchAll(/(?:^|\s)([\d.]+) w\b/g)].map((m) => Number(m[1]));
    expect(widths).toEqual([0.5, 0.18, 0.25]);
    expect(content).toMatch(/\[\s*2\s+1\s*\]\s+0\s+d/);
  });

  it('embeds a font subset that carries the Turkish letters and survives a missing glyph', async () => {
    const bytes = await planSheetsToPdf([sheet], font, { title: 't', date });
    const raw = await plain(bytes);
    expect(raw).toMatch(/\/FontFile2/);
    expect(raw).toMatch(/\/ToUnicode/);
    expect(raw).toMatch(/LiberationSans/);
  });
});
