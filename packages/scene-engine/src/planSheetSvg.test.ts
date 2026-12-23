import { describe, expect, it } from 'vitest';
import type { DollhouseInput } from './homeDollhouse';
import { homePlanDrawing } from './planDrawing';
import { planSheet, type PlanSheet } from './planSheet';
import { planSheetToSvg } from './planSheetSvg';
import { PLAN_FONT_CAP_RATIO } from './planTextMetrics';
import { LEVELS, rect, space } from './roomStairTestKit';

/** PRO-V1-4 D1: the SVG renderer of the paper sheet. */

const home = (name: string) => ({ levels: [{ ...LEVELS[0]!, name: 'Zemin' }], spaces: [space('r', 'L0', { room: { name, floorPolygon: rect(4, 3) } })], connections: [] }) as unknown as DollhouseInput;
const sheetOf = (name = 'Oda', paper: 'A3' | 'A4' = 'A3'): PlanSheet => {
  const r = planSheet(homePlanDrawing(home(name), 'L0', { sheet: true }), {
    paper, scale: 50, fields: { project: '<Ev & "Bahçe">', client: "O'Neil", sheetName: 'Rölöve planı – Zemin', date: '14.12.2026', drawnBy: 'Ofis', revision: '0', pageNo: 1, pageCount: 1 },
  });
  if (!r.ok) throw new Error('does not fit');
  return r.sheet;
};

describe('planSheetToSvg', () => {
  it('sizes the page in millimetres with a matching viewBox', () => {
    const svg = planSheetToSvg(sheetOf());
    expect(svg).toMatch(/^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="420mm" height="297mm" viewBox="0 0 420 297"/);
    expect(planSheetToSvg(sheetOf('Oda', 'A4'))).toMatch(/width="297mm" height="210mm" viewBox="0 0 297 210"/);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
  });

  it('escapes text', () => {
    const svg = planSheetToSvg(sheetOf('A < B & "C"'));
    expect(svg).toContain('&lt;Ev &amp; &quot;Bahçe&quot;&gt;');
    expect(svg).toContain('O&apos;Neil');
    expect(svg).toContain('A &lt; B &amp; &quot;C&quot;');
    expect(svg).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
    for (const m of svg.matchAll(/<text [^>]*>([^]*?)<\/text>/g)) expect(m[1]).not.toMatch(/[<>"]/);
  });

  it('draws every sheet item exactly once, in order: one <path> per path item and one <text> per text item', () => {
    const sheet = sheetOf();
    const svg = planSheetToSvg(sheet);
    const paths = sheet.items.filter((i) => i.kind === 'path');
    expect(svg.match(/<path /g)!.length).toBe(paths.length);
    expect(svg.match(/<text /g)!.length).toBe(sheet.items.length - paths.length);
    const ds = [...svg.matchAll(/<path d="([^"]*)"/g)].map((m) => m[1]);
    expect(ds).toEqual(paths.map((p) => (p.kind === 'path' ? p.d : '')));
  });

  it('writes strokes, dashes, fills, font size from the cap height and rotation in degrees', () => {
    const sheet = sheetOf();
    const svg = planSheetToSvg(sheet);
    expect(svg).toMatch(/<path d="[^"]*" fill="none" stroke="#000" stroke-width="0.5" stroke-linecap="butt" stroke-linejoin="miter"\/>/);
    expect(svg).toMatch(/fill="#000000" stroke="none"\/>/); // a filled scale-bar segment
    const area = sheet.items.find((i) => i.kind === 'text' && i.text.endsWith('m²'))!;
    expect(area.kind === 'text' && area.size).toBeCloseTo(2.5, 9);
    expect(svg).toContain(`font-size="${Math.round((2.5 / PLAN_FONT_CAP_RATIO) * 100) / 100}"`);
    expect(svg).toContain('font-family="Liberation Sans, Arial, sans-serif"');
    const vertical = sheet.items.find((i) => i.kind === 'text' && i.rotation)!;
    expect(vertical.kind === 'text' && vertical.rotation).toBeCloseTo(-Math.PI / 2, 9);
    expect(svg).toMatch(/transform="rotate\(-90 [\d.]+ [\d.]+\)"/);
    expect(planSheetToSvg({ width: 10, height: 10, items: [{ kind: 'text', at: [1, 1], size: 2.5, text: 'a\u0001\uFFFE\uFFFFb\tc', anchor: 'start' }] })).toContain('>ab c</text>');
    const dashed = planSheetToSvg({ width: 10, height: 10, items: [{ kind: 'path', d: 'M 0 0 L 5 5', stroke: { width: 0.18, dash: [2, 1] } }] });
    expect(dashed).toContain('stroke-dasharray="2 1"');
  });
});
