import { describe, expect, it } from 'vitest';
import { ceilingHome } from './__fixtures__/ceilingHome';
import { planTextBox } from './planAnnotation';
import { homeCeilingDrawing } from './planCeiling';
import { homePlanDrawing, type PlanDrawing } from './planDrawing';
import { planDrawingToDxf, planDxfFileName } from './planDxf';
import { planSheet, planSheetToSvg, type PlanSheet, type PlanSheetPaper, type SheetItem } from './index';

const home = ceilingHome();
const drawing = (level: string, k: 1 | 2 = 1, sheet = true): PlanDrawing => homeCeilingDrawing(home.input, home.rooms, level, { homeName: 'Örnek Ev', sheet, annotationScale: k });
const fields = { project: 'Örnek Ev', client: '', sheetName: 'Tavan planı – Zemin', date: '25.12.2026', drawnBy: '', revision: '', pageNo: 1, pageCount: 2 };
function sheetOf(level: string, paper: PlanSheetPaper, scale: 50 | 100): PlanSheet {
  const r = planSheet(drawing(level, scale === 50 ? 1 : 2), { paper, scale, fields });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.sheet;
}
const textsOf = (s: PlanSheet) => s.items.filter((i): i is Extract<SheetItem, { kind: 'text' }> => i.kind === 'text');
const pathsOf = (s: PlanSheet) => s.items.filter((i): i is Extract<SheetItem, { kind: 'path' }> => i.kind === 'path');

/** Group codes and values of the file, and its entities as maps of the first value of each code. */
function read(dxf: string) {
  const lines = dxf.split('\n'), pairs: [number, string][] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([Number(lines[i]), lines[i + 1]!]);
  const from = pairs.findIndex(([c, v], i) => c === 2 && v === 'ENTITIES' && pairs[i - 1]![1] === 'SECTION');
  const entities: Map<number, string>[] = [];
  for (const [c, v] of pairs.slice(from + 1)) {
    if (c === 0) { if (v === 'ENDSEC') break; entities.push(new Map([[0, v]])); } else if (!entities[entities.length - 1]!.has(c)) entities[entities.length - 1]!.set(c, v);
  }
  return { pairs, entities };
}

describe('the DXF of a ceiling plan', () => {
  it('defines DASHDOT, and the hidden LED uses it with a pattern that runs through its corners', () => {
    const { pairs, entities } = read(planDrawingToDxf(drawing('zemin', 1, false)));
    const at = pairs.findIndex(([c, v]) => c === 2 && v === 'DASHDOT');
    expect(pairs.slice(at + 1, at + 14)).toEqual([
      [70, '0'], [3, 'Dash dot __ . __ . __'], [72, '65'], [73, '4'], [40, '325.0'], [49, '200.0'], [74, '0'], [49, '-50.0'], [74, '0'], [49, '25.0'], [74, '0'], [49, '-50.0'], [74, '0'],
    ]);
    const table = pairs.findIndex(([c, v], i) => c === 2 && v === 'LTYPE' && pairs[i - 1]![1] === 'TABLE');
    expect(pairs.slice(table).find(([c]) => c === 70)).toEqual([70, '5']);
    const led = entities.filter((e) => e.get(8) === 'E-LITELDE-' && e.get(6) === 'DASHDOT');
    // Four in the cove of Salon, one in the legend.
    expect(led.map((e) => [e.get(0), e.get(70)])).toEqual([1, 2, 3, 4, 5].map(() => ['LWPOLYLINE', '128']));
  });

  it('a scanned light has a fine dash that runs through its corners, in its block and in the legend', () => {
    const { pairs, entities } = read(planDrawingToDxf(drawing('zemin', 1, false)));
    const from = pairs.findIndex(([c, v], i) => c === 0 && v === 'BLOCK' && pairs.slice(i, i + 12).some(([k, n]) => k === 2 && n === 'TAVAN_PLAFONYER_M'));
    const block = pairs.slice(from, pairs.findIndex(([c, v], i) => i > from && c === 0 && v === 'ENDBLK'));
    const value = (code: number) => block.filter(([c]) => c === code).map(([, v]) => v);
    expect(value(0).slice(1)).toEqual(['LWPOLYLINE', 'LWPOLYLINE']);
    expect([value(6), value(48), value(70).slice(1)]).toEqual([['DASHED', 'DASHED'], ['0.25', '0.25'], ['129', '129']]);
    // The scale stands in the common part of the entity.
    const codes = block.map(([c]) => c);
    expect(codes.indexOf(48)).toBeLessThan(codes.indexOf(90));
    expect(entities.filter((e) => e.get(8) === 'E-LITE--E-' && e.get(0) === 'LWPOLYLINE').map((e) => [e.get(48), e.get(70)])).toContainEqual(['0.25', '129']);
    // The other dashed lines stay as on the floor plan.
    expect(entities.filter((e) => e.get(6) === 'DASHED' && e.get(8) !== 'E-LITE--E-' && (e.has(48) || Number(e.get(70) ?? 0) > 1))).toEqual([]);
  });

  it('a visible LED has a width in the file, a border none', () => {
    const { entities } = read(planDrawingToDxf(drawing('kat1', 1, false)));
    const widths = (layer: string) => new Set(entities.filter((e) => e.get(0) === 'LWPOLYLINE' && e.get(8) === layer && !e.has(6)).map((e) => e.get(43)));
    expect(widths('E-LITELDE-')).toEqual(new Set(['35.0']));
    expect(widths('A-CLNG--E-')).toEqual(new Set(['0.0']));
  });

  it('a floor plan has no DASHDOT line type', () => {
    expect(planDrawingToDxf(homePlanDrawing(home.input, 'zemin'))).not.toContain('DASHDOT');
  });

  it('has as many symbols as its legend says', () => {
    const { entities } = read(planDrawingToDxf(drawing('zemin', 1, false)));
    const count = (block: string) => entities.filter((e) => e.get(0) === 'INSERT' && e.get(2) === block).length;
    expect(['TAVAN_AVIZE', 'TAVAN_SPOT', 'TAVAN_RAYSPOT', 'TAVAN_LINEER', 'TAVAN_URUN', 'TAVAN_PLAFONYER_M'].map(count)).toEqual([1, 3, 1, 1, 1, 1]);
  });

  it('the header and the legend keep clear of the texts around the plan', () => {
    for (const level of ['zemin', 'kat1']) {
      // A label outside the plan is possible at any place: 1/100 texts, written as for the DXF, make the most of them.
      const d = drawing(level, 2, false);
      const texts = d.entities.flatMap((e) => (e.kind === 'text' ? [{ text: e.text, layer: e.layer, box: planTextBox({ at: e.at, size: e.height, text: e.text, anchor: e.align === 'center' ? 'middle' : 'start', rotation: e.rotation ?? 0 }) }] : []));
      const span = (t: (typeof texts)[number]) => { const x = t.box.map((p) => p[0]), y = t.box.map((p) => p[1]); return [Math.min(...x), Math.max(...x), Math.min(...y), Math.max(...y)] as const; };
      const fixed = texts.filter((t) => t.layer === 'A-NOTE--T-' || t.text.includes('  ')), labels = texts.filter((t) => t.text.startsWith('h='));
      expect(fixed.length).toBeGreaterThan(10);
      for (const a of fixed) for (const b of labels) {
        const [p, q] = [span(a), span(b)];
        expect(p[1] < q[0] || q[1] < p[0] || p[3] < q[2] || q[3] < p[2], `${a.text} / ${b.text}`).toBe(true);
      }
    }
  });

  it('its file name', () => {
    expect(planDxfFileName('Örnek Ev', 'Birinci kat')).toBe('ornek-ev-birinci-kat-rolove-taslak.dxf');
    expect(planDxfFileName('Örnek Ev', 'Birinci kat', 'tavan')).toBe('ornek-ev-birinci-kat-tavan.dxf');
  });
});

describe('the printed sheet of a ceiling plan', () => {
  it.each([['zemin', 'A3', 50], ['kat1', 'A3', 50], ['zemin', 'A4', 100], ['kat1', 'A4', 100]] as const)('%s fits on %s at 1/%i, with nothing on top of each other', (level, paper, scale) => {
    const s = sheetOf(level, paper, scale);
    const boxes = textsOf(s).map((t) => { const b = planTextBox({ at: t.at, size: t.size, text: t.text, anchor: t.anchor, rotation: t.rotation ?? 0 }); const x = b.map((p) => p[0]), y = b.map((p) => p[1]); return { t, x0: Math.min(...x), x1: Math.max(...x), y0: Math.min(...y), y1: Math.max(...y) }; });
    const clashes = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.x0 < b.x1 - 0.05 && b.x0 < a.x1 - 0.05 && a.y0 < b.y1 - 0.05 && b.y0 < a.y1 - 0.05).map((b) => `${a.t.text} / ${b.t.text}`));
    expect(clashes).toEqual([]);
    for (const b of boxes) { expect(b.x0).toBeGreaterThan(20); expect(b.x1).toBeLessThan(s.width - 10); expect(b.y0).toBeGreaterThan(10); expect(b.y1).toBeLessThan(s.height - 10); }
  });

  it('the legend has its title, its columns and a row for each symbol, with the symbol beside it', () => {
    const s = sheetOf('zemin', 'A3', 50), rows = drawing('zemin').symbolLegend!;
    const legend = textsOf(s).filter((t) => t.layer === 'SHEET-LEGEND');
    expect(legend.map((t) => t.text)).toEqual(['TAVAN LEJANDI', 'Sembol', 'Açıklama', 'Miktar', ...rows.flatMap((r) => [r.text, ...(r.quantity ? [r.quantity] : [])])]);
    const symbols = pathsOf(s).filter((p) => p.layer === 'SHEET-LEGEND');
    expect(symbols).toHaveLength(1 + rows.reduce((n, r) => n + r.symbol.length, 0));
  });

  it('without colour every row of the legend with a line only has another line, as on the plan', () => {
    for (const [paper, scale] of [['A3', 50], ['A4', 100]] as const) {
      const s = sheetOf('zemin', paper, scale), rows = drawing('zemin', scale === 50 ? 1 : 2).symbolLegend!;
      const drawn = pathsOf(s).filter((p) => p.layer === 'SHEET-LEGEND').slice(1);
      const strokes = new Map(rows.map((r) => [r.text, drawn.splice(0, r.symbol.length).map((p) => JSON.stringify(p.stroke))]));
      const lines = ['Tavan kotu sınırı', 'Sarkan duvar (h: alt kotu)', 'Gizli LED', 'Görünür LED (kanal, duvar yıkama)'].map((t) => strokes.get(t)![0]!);
      expect(new Set(lines).size).toBe(4);
      const led = pathsOf(s).filter((p) => p.layer === 'E-LITELDE-' && !p.stroke!.dash);
      expect(led.map((p) => p.stroke!.width)).toEqual([0.7]);
      expect(strokes.get('Görünür LED (kanal, duvar yıkama)')).toEqual([JSON.stringify(led[0]!.stroke)]);
      expect(pathsOf(s).filter((p) => p.layer === 'A-CLNG--E-').every((p) => p.stroke!.width === 0.25)).toBe(true);
    }
  });

  it('draws the hidden LED dash-dot, a scanned light dashed, and the dot of a leader black', () => {
    const s = sheetOf('zemin', 'A3', 50);
    expect(pathsOf(s).filter((p) => p.layer === 'E-LITELDE-').map((p) => p.stroke!.dash)).toEqual([[4, 1, 0.5, 1], [4, 1, 0.5, 1], [4, 1, 0.5, 1], [4, 1, 0.5, 1], undefined]);
    expect(pathsOf(s).filter((p) => p.layer === 'E-LITE--E-' && p.stroke?.dash?.join() === '2,1')).toHaveLength(2);
    const dots = pathsOf(s).filter((p) => p.layer === 'A-CLNG--T-' && p.fill);
    expect(dots.length).toBeGreaterThan(0);
    expect(dots.every((p) => p.fill === '#000000')).toBe(true);
    expect(planSheetToSvg(s)).toContain('stroke-dasharray="4 1 0.5 1"');
  });
});
