import { describe, expect, it } from 'vitest';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import { AI_CONVERSE_LIMITS } from '../ai/ai.types';
import { boxesGlb, type GlbBox, type GlbPart } from './__fixtures__/oc21-glb';
import { AGENT_GATE_MAX_REFUSALS, AGENT_GATE_TOTAL_REFUSALS, gateStateOf, parseMeasureInput, tableText, withCodeDifferences, reviewCount } from './agent-gates';
import { agentSystemPrompt, agentTools, GATE_TEXT, reviewerTaskText } from './agent-prompts';
import { bandWidths, partWidths, taperDeltas, taperOf } from './agent-taper';
import { glbPartMeshes } from './agent-thickness';

/** OC-23 (sc-3): tapers and flares in the table, through the build, and in the reviewer's task (no paid call). */

const ctx = { photos: [{ width: 1536, height: 2048 }, { width: 1536, height: 2048 }, { width: 1080, height: 1920 }], size: { W: 640, D: 640, H: 630 } };
const reads = (front: [number, number], side: [number, number]) => [{ photo: 0, view: 'front', top_mm: front[0], bottom_mm: front[1] }, { photo: 1, view: 'side', top_mm: side[0], bottom_mm: side[1] }];
const row = (part: string, top: number, bottom: number, height: number, z0: number, taper: string, widths: unknown[] = reads([top, bottom], [top, bottom])) =>
  ({ part, top_width_mm: top, bottom_width_mm: bottom, height_mm: height, z0_mm: z0, photos: [0, 1], taper, widths });
/** The coffee table of OC-17 F0 / OC-18: a 25 mm board, its apron flaring 600 -> 640 mm, a pedestal and a plinth wider at the floor. */
const COFFEE_ROWS = [
  row('top_board', 640, 640, 25, 605, 'none'),
  row('apron', 600, 640, 45, 560, 'outward', reads([600, 640], [602, 641])),
  row('pedestal', 172, 195, 480, 80, 'outward'),
  row('plinth', 212, 260, 80, 0, 'outward'),
];
const coffeeTable = (rows: unknown[] = COFFEE_ROWS) => ({
  scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.8 }, { photo: 1, known: 'W', px: 800, mm_per_px: 0.8 }],
  parts: rows,
  profiles: [],
  thickness: [{ part: 'top_board', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }, { part: 'apron', kind: 'apron', thickness_mm: 45, photo: 1, method: 'side_view' }],
});
const accepted = (rows: unknown[] = COFFEE_ROWS) => {
  const read = parseMeasureInput(coffeeTable(rows), ctx);
  expect(read.text).toMatch(/^Measurements accepted/);
  return read.table!;
};

/** A square frustum centred on the axis: `bottom` wide at z0, `top` wide at z1. */
const frustum = (bottom: number, top: number, z0: number, z1: number): GlbBox => ({ min: [-bottom / 2, -bottom / 2, z0], max: [bottom / 2, bottom / 2, z1], top: { min: [-top / 2, -top / 2], max: [top / 2, top / 2] } });
const reportOf = (parts: readonly GlbPart[], merged: PhotoModelSculptReport['merged'] = [], components: Record<string, number> = {}): Pick<PhotoModelSculptReport, 'parts' | 'merged'> => ({
  parts: parts.map((part) => {
    const min = [0, 1, 2].map((axis) => Math.min(...part.boxes.map((box) => box.min[axis]!))) as [number, number, number];
    const max = [0, 1, 2].map((axis) => Math.max(...part.boxes.map((box) => box.max[axis]!))) as [number, number, number];
    return { name: part.name, material: part.material, tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: components[part.name] ?? 1, volume: 1, bboxMin: min, bboxMax: max };
  }),
  merged,
});
/** The coffee table built: `apron` vertical (640 straight) or flared (600 -> 640). */
const coffeeParts = (apron: GlbBox): GlbPart[] => [
  { name: 'top_board', material: 'walnut', boxes: [{ min: [-320, -320, 605], max: [320, 320, 630] }] },
  { name: 'apron', material: 'walnut', boxes: [apron] },
  { name: 'pedestal', material: 'walnut', boxes: [frustum(195, 172, 80, 560)] },
  { name: 'plinth', material: 'walnut', boxes: [frustum(260, 212, 0, 80)] },
];
const VERTICAL_APRON: GlbBox = { min: [-320, -320, 560], max: [320, 320, 605] };
const FLARED_APRON = frustum(640, 600, 560, 605);

describe('OC-23: the build\'s widths at the top and the bottom of a part', () => {
  it('a frustum reads its top and bottom width on both axes (a line through interior cuts, extrapolated); a box reads straight', () => {
    const [mesh] = glbPartMeshes(boxesGlb([{ name: 'apron', material: 'walnut', boxes: [FLARED_APRON] }]))!;
    expect(bandWidths(mesh!, 560, 605)).toEqual({ x: [600, 640], y: [600, 640] });
    const [box] = glbPartMeshes(boxesGlb([{ name: 'apron', material: 'walnut', boxes: [VERTICAL_APRON] }]))!;
    expect(bandWidths(box!, 560, 605)).toEqual({ x: [640, 640], y: [640, 640] });
    expect(taperOf(600, 640)).toBe('outward');
    expect(taperOf(220, 150)).toBe('inward');
    expect(taperOf(640, 645)).toBe('none');
  });
});

describe('OC-23: the coffee table\'s flare (table 600 -> 640 mm)', () => {
  it('a vertical apron is flagged once for the part, to the agent and as a reviewer difference', () => {
    const parts = coffeeParts(VERTICAL_APRON);
    const found = taperDeltas(accepted().parts, boxesGlb(parts), reportOf(parts))!;
    expect(found.results.filter((result) => !result.ok).map((result) => [result.part, result.view])).toEqual([['apron', 'front'], ['apron', 'side']]);
    expect(found.results.filter((result) => result.ok).map((result) => result.part)).toEqual(['pedestal', 'pedestal', 'plinth', 'plinth']);
    expect(found.lines).toEqual(['apron: its front width is 640 at the top and 640 mm at the bottom, straight (vertical sides); your table says 600 -> 640 mm, taper outward '
      + '(its side width too: 640 -> 640 mm). Build its sides sloped from the top width to the bottom width as measured']);
    expect(found.differences).toEqual([{ part: 'apron', model: 'front width 640 -> 640 mm top to bottom, straight (vertical sides)', fix: '600 -> 640 mm top to bottom (taper outward, photos 0, 1)' }]);
    // Joined to the reviewer's answer, it counts as one difference (escalation and the verify gate).
    const answer = withCodeDifferences(JSON.stringify({ parts: [{ part: 'apron', verdict: 'ok' }], missing: [], invented: [], differences: [] }), found.differences);
    expect(reviewCount(answer)).toBe(1);
    expect(GATE_TEXT.taper(found.lines)).toBe(`tapers and flares:\n  - ${found.lines[0]}`);
  });

  it('the build with the flare passes', () => {
    const parts = coffeeParts(FLARED_APRON);
    const found = taperDeltas(accepted().parts, boxesGlb(parts), reportOf(parts))!;
    expect(found.lines).toEqual([]);
    expect(found.results.every((result) => result.ok)).toBe(true);
    expect(found.results.find((result) => result.part === 'apron')).toMatchObject({ view: 'front', table: [600, 640], build: [600, 640], toleranceMm: 6.4 });
  });

  it('the real build shape: the apron joined into top_board is read in the apron\'s own z band of the joined part', () => {
    const joined = (apron: GlbBox): GlbPart[] => [{ name: 'top_board', material: 'walnut', boxes: [{ min: [-320, -320, 605], max: [320, 320, 630] }, apron] }];
    const merged = [{ keep: 'top_board', members: ['apron'] }];
    const rows = accepted().parts.filter((entry) => entry.part === 'apron');
    const vertical = taperDeltas(rows, boxesGlb(joined(VERTICAL_APRON)), reportOf(joined(VERTICAL_APRON), merged))!;
    expect(vertical.lines).toHaveLength(1);
    expect(vertical.lines[0]).toMatch(/^apron \(in top_board\): its front width is 640 at the top and 640 mm at the bottom, straight/);
    expect(taperDeltas(rows, boxesGlb(joined(FLARED_APRON)), reportOf(joined(FLARED_APRON), merged))!.lines).toEqual([]);
  });

  it('a flare that is only half built (620 -> 640 against 600 -> 640) is flagged; within max(4 mm, 1 %) passes', () => {
    for (const [top, flagged] of [[620, true], [604, false]] as const) {
      const parts = coffeeParts(frustum(640, top, 560, 605));
      expect(taperDeltas(accepted().parts, boxesGlb(parts), reportOf(parts))!.lines.length > 0).toBe(flagged);
    }
  });
});

describe('OC-23: parts that are not flagged', () => {
  it('a legitimately vertical cabinet: every row none, a box build, nothing compared or said', () => {
    const rows = [row('top', 800, 800, 20, 780, 'none'), row('carcass', 780, 780, 700, 80, 'none'), row('plinth', 760, 760, 80, 0, 'none')];
    const read = parseMeasureInput({ ...coffeeTable(rows), scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 1 }, { photo: 1, known: 'W', px: 800, mm_per_px: 1 }], thickness: [{ part: 'top', kind: 'top', thickness_mm: 20, photo: 0, method: 'edge_on' }, { part: 'plinth', kind: 'other', thickness_mm: 80, photo: 0, method: 'hidden' }] }, { ...ctx, size: { W: 800, D: 400, H: 800 } });
    expect(read.text).toMatch(/^Measurements accepted/);
    const table = read.table!;
    const parts: GlbPart[] = [
      { name: 'top', material: 'oak', boxes: [{ min: [-400, -200, 780], max: [400, 200, 800] }] },
      { name: 'carcass', material: 'oak', boxes: [{ min: [-390, -190, 80], max: [390, 190, 780] }] },
      { name: 'plinth', material: 'oak', boxes: [{ min: [-380, -180, 0], max: [380, 180, 80] }] },
    ];
    expect(taperDeltas(table.parts, boxesGlb(parts), reportOf(parts))).toEqual({ results: [], lines: [], differences: [] });
    // No row declares a taper: the GLB is not even read.
    expect(taperDeltas(table.parts, null, reportOf(parts))).toEqual({ results: [], lines: [], differences: [] });
  });

  it('a part of several solids (four legs in one part) is not read: its extent is not the row\'s width', () => {
    const legs: GlbPart[] = [{ name: 'legs', material: 'oak', boxes: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => ({ min: [sx! * 300 - 20, sy! * 150 - 20, 0], max: [sx! * 300 + 20, sy! * 150 + 20, 400] }) as GlbBox) }];
    const rows = [{ part: 'legs', topMm: 40, bottomMm: 30, heightMm: 400, z0Mm: 0, single: false, taper: 'inward' as const, widths: [{ photo: 0, view: 'front' as const, topMm: 40, bottomMm: 30 }] }];
    expect(taperDeltas(rows, boxesGlb(legs), reportOf(legs, [], { legs: 4 }))!.results).toEqual([]);
    expect(partWidths(boxesGlb(legs), reportOf(legs, [], { legs: 4 }))).toEqual([]);
  });

  it('the plinth with a 5 mm bevel at the floor (OC-18: 260 -> 212, 248 at the floor) keeps its flare: the cuts are interior, not at the ends', () => {
    const plinth: GlbPart = { name: 'plinth', material: 'walnut', boxes: [frustum(248, 260, 0, 5), frustum(260, 212, 5, 80)] };
    const parts = [...coffeeParts(FLARED_APRON).filter((part) => part.name !== 'plinth'), plinth];
    const found = taperDeltas(accepted().parts, boxesGlb(parts), reportOf(parts))!;
    expect(found.lines).toEqual([]);
    expect(found.results.filter((result) => result.part === 'plinth').every((result) => result.ok)).toBe(true);
  });

  it('a scalloped rail whose ends rise is not read as a taper (its cuts are not on one line): no line, no reviewer widths', () => {
    const columns = Array.from({ length: 32 }, (_v, i): GlbBox => {
      const u = (i + 0.5) / 32;
      return { min: [-320 + 20 * i, -320, 560 + (u < 0.1 || u > 0.9 ? 30 : 0)], max: [-300 + 20 * i, -300, 607] };
    });
    const rail: GlbPart[] = [{ name: 'apron', material: 'walnut', boxes: columns }];
    const rows = [{ part: 'apron', topMm: 640, bottomMm: 600, heightMm: 47, z0Mm: 560, single: false, taper: 'inward' as const, widths: [{ photo: 0, view: 'front' as const, topMm: 640, bottomMm: 600 }] }];
    expect(bandWidths(glbPartMeshes(boxesGlb(rail))![0]!, 560, 607)!.x).toBeNull();
    expect(taperDeltas(rows, boxesGlb(rail), reportOf(rail))).toEqual({ results: [], lines: [], differences: [] });
    expect(partWidths(boxesGlb(rail), reportOf(rail))).toEqual([]);
  });

  it('a table stored before OC-23 (rows without taper or widths) reads as not declared and is never flagged', () => {
    const stored = gateStateOf({ table: { scales: [], parts: [{ part: 'apron', topMm: 600, bottomMm: 640, heightMm: 45, z0Mm: 560, photos: [0, 1] }], profiles: [] } }).table!;
    expect(stored.parts[0]).toEqual({ part: 'apron', topMm: 600, bottomMm: 640, heightMm: 45, z0Mm: 560, photos: [0, 1], single: false });
    const parts = coffeeParts(VERTICAL_APRON);
    expect(taperDeltas(stored.parts, boxesGlb(parts), reportOf(parts))).toEqual({ results: [], lines: [], differences: [] });
    // A stored OC-23 row keeps its taper and widths (closed shapes).
    const kept = gateStateOf({ table: { scales: [], parts: [{ ...accepted().parts[1], widths: [{ photo: 0, view: 'front', topMm: 600, bottomMm: 640, extra: 'x' }, { photo: 99, view: 'front', topMm: 1, bottomMm: 1 }] }], profiles: [] } }).table!;
    expect(kept.parts[0]).toMatchObject({ taper: 'outward', widths: [{ photo: 0, view: 'front', topMm: 600, bottomMm: 640 }] });
  });
});

describe('OC-23: an inward taper (a tulip pedestal, narrower at the floor)', () => {
  const rows = () => accepted([
    row('top_board', 640, 640, 25, 605, 'none'),
    row('pedestal', 220, 150, 605, 0, 'inward', reads([220, 150], [218, 152])),
  ]).parts;
  const build = (pedestal: GlbBox) => {
    const parts: GlbPart[] = [{ name: 'top_board', material: 'oak', boxes: [{ min: [-320, -320, 605], max: [320, 320, 630] }] }, { name: 'pedestal', material: 'oak', boxes: [pedestal] }];
    return taperDeltas(rows(), boxesGlb(parts), reportOf(parts))!;
  };

  it('built narrowing downwards passes; built straight or the other way is flagged and says which', () => {
    expect(build(frustum(150, 220, 0, 605)).lines).toEqual([]);
    const straight = build({ min: [-110, -110, 0], max: [110, 110, 605] });
    expect(straight.lines[0]).toMatch(/^pedestal: its front width is 220 at the top and 220 mm at the bottom, straight \(vertical sides\); your table says 220 -> 150 mm, taper inward/);
    const reversed = build(frustum(220, 150, 0, 605));
    expect(reversed.lines[0]).toMatch(/^pedestal: its front width is 150 at the top and 220 mm at the bottom, outward, the wrong way; your table says 220 -> 150 mm, taper inward/);
    expect(reversed.differences[0]!.fix).toBe('220 -> 150 mm top to bottom (taper inward, photos 0, 1)');
  });
});

describe('OC-23: measure holds taper and widths to each other', () => {
  const lines = (rows: unknown[]) => parseMeasureInput(coffeeTable(rows), ctx).text;
  const swap = (replacement: unknown) => COFFEE_ROWS.map((entry) => (entry.part === 'apron' ? replacement : entry));

  it('a row without taper or widths, or a bad reading, is refused with the fields it needs', () => {
    expect(lines(swap({ ...COFFEE_ROWS[1], taper: undefined }))).toContain('apron: taper is "outward" (wider at its bottom than at its top), "inward" (narrower at its bottom) or "none".');
    expect(lines(swap({ ...COFFEE_ROWS[1], widths: undefined }))).toContain('apron: widths is a list of at most 8 readings, one per photo: [{photo, view ("front" or "side"), top_mm, bottom_mm}].');
    expect(lines(swap({ ...COFFEE_ROWS[1], widths: [{ photo: 0, view: 'top', top_mm: 600, bottom_mm: 640 }] }))).toContain('each widths reading needs photo (0 to 2), view ("front": the width along W, or "side": along D)');
  });

  it('the flare written as 640/640 with taper none, while the photos read 600 -> 640, is refused: the photos contradict it', () => {
    const text = lines(swap(row('apron', 640, 640, 45, 560, 'none', reads([600, 640], [602, 641]))));
    expect(text).toContain('apron: photo 0 (front) reads 600 at the top and 640 mm at the bottom, outward (wider at the bottom), against taper none.');
    expect(text).toContain('apron: its top width 640 mm is none of its photos\' readings (600, 602 mm); write the width you read');
  });

  it('taper against the row\'s own numbers (max(4 mm, 1 %)), a reading the other way, no reading that shows it, one photo, readings that disagree', () => {
    expect(lines(swap(row('apron', 600, 640, 45, 560, 'none', reads([600, 640], [600, 640]))))).toContain('apron: taper none, but its top 600 and bottom 640 mm are outward (wider at the bottom) (up to 6.4 mm is none). Correct the widths or the taper');
    expect(lines(swap(row('apron', 600, 640, 45, 560, 'outward', reads([600, 640], [640, 600]))))).toContain('apron: photo 1 (side) reads 640 at the top and 600 mm at the bottom, inward (narrower at the bottom), against taper outward.');
    expect(lines(swap(row('apron', 632, 640, 45, 560, 'outward', reads([634, 638], [633, 637]))))).toContain('apron: taper outward, but no photo\'s widths show it; give the readings that show the top and the bottom width');
    expect(lines(swap(row('apron', 600, 640, 45, 560, 'outward', [{ photo: 0, view: 'front', top_mm: 600, bottom_mm: 640 }])))).toContain('apron: widths: read its top and its bottom width in at least two photos');
    expect(lines(swap(row('apron', 600, 640, 45, 560, 'outward', [{ photo: 0, view: 'front', top_mm: 600, bottom_mm: 640 }, { photo: 1, view: 'front', top_mm: 560, bottom_mm: 640 }]))))
      .toContain('apron: the front views read its top width as 560 to 600 mm; one reading is off (usually the perspective): read it again straight-on');
    // A single-photo part needs one reading; a reading a few mm off the taper (photo noise) is not a contradiction.
    expect(lines(swap({ ...row('apron', 600, 640, 45, 560, 'outward', [{ photo: 0, view: 'front', top_mm: 600, bottom_mm: 640 }]), photos: [0], single: true }))).toMatch(/^Measurements accepted/);
    expect(lines(swap(row('top_board', 640, 640, 25, 605, 'none', reads([640, 640], [636, 644]))))).toMatch(/^Measurements accepted/);
  });

  it('the accepted text names the tapered parts; the reviewer\'s table shows taper and readings', () => {
    const read = parseMeasureInput(coffeeTable(), ctx);
    expect(read.text).toContain('Tapered (build its sides sloped from its top to its bottom width; every build is checked): apron outward, pedestal outward, plinth outward.');
    expect(tableText(read.table!)).toContain('- apron: top width 600, bottom width 640, height 45, from z 560 mm; photos 0, 1; taper outward (read: photo 0 front 600 -> 640, photo 1 side 602 -> 641)');
  });
});

describe('OC-23: the gate, the reviewer and the texts', () => {
  it('the taper gate refuses at most twice at finish, inside the unchanged total of 8', () => {
    expect(AGENT_GATE_MAX_REFUSALS.taper).toBe(2);
    expect(AGENT_GATE_TOTAL_REFUSALS).toBe(8);
  });

  it('the reviewer judges tapers part by part and reads each part\'s top and bottom widths measured through the model', () => {
    const parts = coffeeParts(VERTICAL_APRON);
    const widths = partWidths(boxesGlb(parts), reportOf(parts))!;
    expect(widths.find((entry) => entry.part === 'apron')).toEqual({ part: 'apron', x: [640, 640], y: [640, 640] });
    const task = reviewerTaskText({ width: 0.64, depth: 0.64, height: 0.63 }, undefined, true, {
      parts: reportOf(parts).parts.map((part) => ({ name: part.name, material: part.material, min: part.bboxMin, max: part.bboxMax })), table: null, widths,
      code: ['apron: the model is front width 640 -> 640 mm top to bottom, straight (vertical sides); expected 600 -> 640 mm top to bottom (taper outward, photos 0, 1)'],
    });
    expect(task).toContain('Judge TAPERS AND FLARES PART BY PART: for every part (an apron, a plinth, a pedestal, legs, sides) compare its width at its top and at its bottom');
    expect(task).toContain('- apron [walnut]: x -320..320, y -320..320, z 560..605, width top -> bottom x 640 -> 640, y 640 -> 640');
    expect(task).toContain('- plinth [walnut]: x -130..130, y -130..130, z 0..80, width top -> bottom x 212 -> 260, y 212 -> 260');
    expect(task).toContain('tapers and flares against the table\'s top and bottom widths');
  });

  it('the sc-3 first round\'s measure tool asks for taper and widths and the tools stay within the request limit; the system prompt states the rule', () => {
    const tools = agentTools(3, false, true, true);
    const measure = tools.find((tool) => tool.name === 'measure')!;
    const items = (measure.input_schema.properties as Record<string, { items: { required: string[]; properties: Record<string, unknown> } }>).parts!.items;
    expect(items.required).toEqual(['part', 'top_width_mm', 'bottom_width_mm', 'height_mm', 'z0_mm', 'photos', 'taper', 'widths']);
    expect(items.properties.taper).toEqual({ type: 'string', enum: ['outward', 'inward', 'none'] });
    expect(measure.description).toContain('outward (wider at its bottom than its top: a flared apron, a plinth), inward (narrower at its bottom: a tapered leg) or none');
    expect(Buffer.byteLength(JSON.stringify(tools), 'utf8')).toBeLessThanOrEqual(AI_CONVERSE_LIMITS.maxToolsJsonBytes);
    const sizes = [{ width: 1536, height: 2048 }];
    expect(agentSystemPrompt('FORMA', sizes, 1024, true, true, false)).toContain('- Tapers and flares: read every part\'s width at its top and at its bottom in two straight-on photos');
    expect(agentSystemPrompt('FORMA', sizes, 1024, true, true, true)).not.toContain('- Tapers and flares:');
    expect(agentSystemPrompt('FORMA', sizes, 1024, true, false, false)).not.toContain('- Tapers and flares:');
  });
});
