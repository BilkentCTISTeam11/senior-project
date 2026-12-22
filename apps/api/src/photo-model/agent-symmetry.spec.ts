import { describe, expect, it } from 'vitest';
import { testGlb } from './__fixtures__/agent-fixtures';
import { boxesGlb, type GlbBox } from './__fixtures__/oc21-glb';
import { acceptedObligations, AGENT_GATE_MAX_REFUSALS, AGENT_GATE_TOTAL_REFUSALS, gateStateOf, parseMeasureInput, seedTableText, symmetricOf, tableSymmetricParts, tableText } from './agent-gates';
import { agentSystemPrompt, agentTools, GATE_TEXT, revisionOpeningTexts } from './agent-prompts';
import { partSymmetry, symmetryDeltas } from './agent-symmetry';
import { glbPartMeshes } from './agent-thickness';
import {
  AGENT_ESCALATED_TIER, AGENT_REVISE_CAPS, AGENT_REVISE_ESCALATED_CAPS, AGENT_TIERS, effectiveTier, foldTurkish, geometryPrecisionWords, isPrecisionRevision, precisionWordsOf, reviewerTierOf,
} from './agent-tier';

/** OC-22 (sc-3): the mirror check, the symmetric profile of `measure`, the precision revision's tier (no paid call). */

/** A 640 mm scalloped apron under a board, as forma writes one: columns 20 mm wide, the bottom of each at 560 mm + `rise(u)`. */
function apron(rise: (u: number) => number, board = true): GlbBox[] {
  const boxes: GlbBox[] = board ? [{ min: [-320, -320, 607], max: [320, 320, 632] }] : [];
  const columns = 32;
  for (let i = 0; i < columns; i++) {
    const x0 = -320 + (640 * i) / columns, x1 = -320 + (640 * (i + 1)) / columns;
    const u = (i + 0.5) / columns;
    boxes.push({ min: [x0, -320, 560 + rise(u)], max: [x1, -300, 607] });
  }
  return boxes;
}
/** Two scallops a side, mirrored about the centre (v2's construction: `if u > .5: u = 1 - u`). */
const mirrored = (u: number): number => {
  const h = u > 0.5 ? 1 - u : u;
  return h < 0.165 ? 0 : h < 0.33 ? 20 : 8;
};
/** The same, the right half traced again by hand: its second scallop 12 mm shallower. */
const traced = (u: number): number => (u > 0.67 && u < 0.835 ? 8 : mirrored(u));

describe('OC-22: the mirror check, through the build', () => {
  it('a mirrored scalloped apron joined with its board is symmetric (0 mm); one traced again on its right half is not', () => {
    const good = partSymmetry(glbPartMeshes(boxesGlb([{ name: 'top_board', material: 'walnut', boxes: apron(mirrored) }]))![0]!)!;
    expect(good).toMatchObject({ part: 'top_board', axis: 'x', lengthMm: 640, worstMm: 0, toleranceMm: 3.2, ok: true });
    const bad = partSymmetry(glbPartMeshes(boxesGlb([{ name: 'top_board', material: 'walnut', boxes: apron(traced) }]))![0]!)!;
    expect(bad).toMatchObject({ axis: 'x', worstMm: 12, edge: 'bottom', ok: false });
  });

  it('a part longer in depth is mirrored along y; the tolerance is max(2 mm, 0.5 % of its length)', () => {
    const side = apron(traced, false).map((box): GlbBox => ({ min: [box.min[1], box.min[0], box.min[2]], max: [box.max[1], box.max[0], box.max[2]] }));
    expect(partSymmetry(glbPartMeshes(boxesGlb([{ name: 'side_apron', material: 'oak', boxes: side }]))![0]!)).toMatchObject({ axis: 'y', ok: false, worstMm: 12 });
    const small = partSymmetry(glbPartMeshes(boxesGlb([{ name: 'knob', material: 'oak', boxes: [{ min: [0, 0, 0], max: [40, 10, 10] }] }]))![0]!)!;
    expect(small).toMatchObject({ toleranceMm: 2, ok: true });
  });

  it('symmetryDeltas: by name, a joined group\'s kept name or loosely; a missing name is listed; an unreadable GLB says nothing', () => {
    const glb = boxesGlb([{ name: 'top_board', material: 'walnut', boxes: apron(traced) }, { name: 'legs', material: 'steel', boxes: [{ min: [-20, -20, 0], max: [20, 20, 560] }] }]);
    const found = symmetryDeltas(['apron', 'legs', 'nothing_here'], glb, { merged: [{ keep: 'top_board', members: ['apron'] }] })!;
    expect(found.results.map((result) => [result.part, result.ok])).toEqual([['top_board', false], ['legs', true]]);
    expect(found.missing).toEqual(['nothing_here']);
    expect(found.lines).toHaveLength(1);
    expect(found.lines[0]).toMatch(/^top_board: not mirror-symmetric: its bottom outline [\d.]+ mm either side of its centre \(along x\) differs by 12 mm \(at most 3.2\)\. /);
    expect(found.lines[0]).toContain('Build one measured half and mirror it in Python (the other half\'s points are the first\'s, mirrored about the centre)');
    expect(symmetryDeltas(['top_board'], glb, { merged: [] })!.lines).toHaveLength(1);
    expect(symmetryDeltas(['top_board'], null, { merged: [] })).toBeNull();
    expect(symmetryDeltas(['top_board'], testGlb(), { merged: [] })).toBeNull();
    expect(symmetryDeltas([], null, { merged: [] })).toEqual({ results: [], lines: [], missing: [] });
    expect(GATE_TEXT.symmetry(found.lines)).toBe(`mirror symmetry:\n  - ${found.lines[0]}`);
  });
});

describe('OC-22: a symmetric profile in the measurement table', () => {
  const ctx = { photos: [{ width: 1000, height: 1000 }, { width: 1000, height: 1000 }], size: { W: 640, D: 640, H: 632 } };
  const base = {
    scales: [{ photo: 0, known: 'W', px: 640, mm_per_px: 1 }, { photo: 1, known: 'W', px: 640, mm_per_px: 1 }],
    parts: [
      { part: 'top_board', top_width_mm: 640, bottom_width_mm: 640, height_mm: 25, z0_mm: 607, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'apron', top_width_mm: 640, bottom_width_mm: 640, height_mm: 72, z0_mm: 560, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
      { part: 'pedestal', top_width_mm: 160, bottom_width_mm: 200, height_mm: 560, z0_mm: 0, photos: [0, 1], taper: 'outward', widths: [{ photo: 0, view: 'front', top_mm: 160, bottom_mm: 200 }, { photo: 1, view: 'side', top_mm: 160, bottom_mm: 200 }] },
    ],
    thickness: [{ part: 'top_board', kind: 'top', thickness_mm: 25, photo: 0, method: 'hidden' }, { part: 'apron', kind: 'apron', thickness_mm: 47, photo: 0, method: 'hidden' }],
  };
  const half = Array.from({ length: 9 }, (_v, i) => [i * 40, i % 2 === 0 ? 0 : 20]);
  const profile = (extra: Record<string, unknown>) => parseMeasureInput({ ...base, profiles: [{ edge: 'apron_bottom', length_mm: 640, photos: [0, 1], points: half, ...extra }] }, ctx);

  it('one half (0 to length/2) with its part is accepted and named; the table keeps it and reads it back', () => {
    const accepted = profile({ symmetric: true, part: 'apron' });
    expect(accepted.text).toContain('Mirror-symmetric (one half measured; mirror it in Python, every build is checked): apron.');
    expect(accepted.table!.profiles).toEqual([{ edge: 'apron_bottom', points: 9, photos: [0, 1], symmetric: true, part: 'apron' }]);
    expect(tableSymmetricParts(accepted.table)).toEqual(['apron']);
    expect(gateStateOf({ table: accepted.table }).table!.profiles).toEqual(accepted.table!.profiles);
    // A table stored before OC-22 reads as no symmetric profile.
    expect(tableSymmetricParts(gateStateOf({ table: { ...accepted.table, profiles: [{ edge: 'apron_bottom', points: 9, photos: [0, 1] }] } }).table)).toEqual([]);
  });

  it('OC-29 E (architect review B): the build phase\'s seed carries the whole accepted table: rows, scales, profiles with their points, and the acceptance\'s obligations', () => {
    const accepted = parseMeasureInput({ ...base, profiles: [{ edge: 'apron_bottom', length_mm: 640, photos: [0, 1], points: half, symmetric: true, part: 'apron', z_mm: 560 }] }, { ...ctx, shape: true });
    expect(accepted.table).not.toBeNull();
    const table = accepted.table!;
    const obligations = 'Mirror-symmetric (one half measured; mirror it in Python, every build is checked): apron. Tapered (build its sides sloped from its top to its bottom width; every build is checked): pedestal outward.';
    // The acceptance says them as before (byte for byte), from the one helper the seed uses.
    expect(acceptedObligations(table)).toBe(` ${obligations}`);
    expect(accepted.text).toContain(`Build to them; every build is compared with this table. ${obligations}`);
    const text = seedTableText(table);
    expect(text.startsWith(tableText(table))).toBe(true);
    expect(text).toContain('Scales:\n- photo 0: W over 640 px, 1 mm per px\n- photo 1: W over 640 px, 1 mm per px');
    expect(text).toContain('Profiles:\n- apron_bottom (part apron), mirror-symmetric: the points trace one half, from the edge\'s end (along 0) to its centre, traced at z 560 mm; photos 0, 1; '
      + 'points [along_mm, depth_mm]: [0, 0] [40, 20] [80, 0] [120, 20] [160, 0] [200, 20] [240, 0] [280, 20] [320, 0]');
    expect(text.endsWith(obligations)).toBe(true);
    // A table stored without points (before sc-4c) says how many there were.
    expect(seedTableText({ ...table, profiles: [{ edge: 'apron_bottom', points: 9, photos: [0, 1] }] })).toContain('- apron_bottom; photos 0, 1; 9 points (not kept)');
  });

  it('the same half without symmetric covers too little of the edge; a symmetric one tracing the whole edge, without its part or with an unknown part is refused', () => {
    expect(profile({}).text).toContain('profile apron_bottom: the points cover 320 of its 640 mm; trace at least 80 % of the edge');
    const whole = Array.from({ length: 9 }, (_v, i) => [i * 80, 0]);
    expect(parseMeasureInput({ ...base, profiles: [{ edge: 'apron_bottom', length_mm: 640, photos: [0, 1], points: whole, symmetric: true, part: 'apron' }] }, ctx).text)
      .toContain('a symmetric profile traces one half only, along 0 (the edge\'s end) to 320 (its centre); mirror the other half in Python');
    expect(profile({ symmetric: true }).text).toContain('a symmetric profile needs part');
    expect(profile({ symmetric: true, part: 'drawer' }).text).toContain('its part drawer is not a part of the table');
    expect(profile({ symmetric: 'yes', part: 'apron' }).text).toContain('symmetric is true or false');
  });

  it('the gate is bounded within the unchanged total; a finish\'s symmetric list is read loosely and kept in the gates', () => {
    expect(AGENT_GATE_MAX_REFUSALS.symmetry).toBe(2);
    expect(AGENT_GATE_TOTAL_REFUSALS).toBe(8);
    expect(symmetricOf({ symmetric: ['apron', 'apron', 7, 'x'.repeat(65)] })).toEqual(['apron']);
    expect(symmetricOf({})).toEqual([]);
    expect(gateStateOf({ symmetric: ['apron', 3] }).symmetric).toEqual(['apron']);
    expect(gateStateOf({}).symmetric).toBeUndefined();
  });
});

describe('OC-22: a revision sentence that asks for geometric precision runs on Opus high', () => {
  it('the run 57f62c09 sentence, Turkish capitals and English words are found; other sentences are not', () => {
    expect(geometryPrecisionWords('Etek dalgaları fotoğraftaki gibi düzenli ve simetrik olsun, tabla dokusu daha belirgin olsun.')).toEqual(['duzenli', 'simetrik', 'fotograftaki gibi']);
    expect(foldTurkish('AYNI HİZALI Düzenli EŞİT')).toBe('ayni hizali duzenli esit');
    expect(geometryPrecisionWords('AYAKLAR AYNI BOYDA VE HİZALI OLSUN')).toEqual(['ayni', 'hizali']);
    expect(geometryPrecisionWords('Make the scallops regular and symmetrical, evenly spaced, like the photo, with the legs aligned.')).toEqual(['regular', 'symmetric', 'like the photo', 'even', 'aligned']);
    expect(geometryPrecisionWords('Eşit aralıklı olsun')).toEqual(['esit']);
    for (const sentence of ['Tabla daha kalın olmalı.', 'çeşitli renkler olmasın', 'ayak şampanya altını #CDB696 olsun', 'the edge is irregular, keep it', 'Tabla dokusu daha belirgin olsun.']) {
      expect(geometryPrecisionWords(sentence)).toEqual([]);
    }
  });

  it('effectiveTier: a precision revision has the escalated row\'s model, effort, reviewer and REVISE caps; an ordinary one keeps its tier', () => {
    const precise = effectiveTier({ tier: 'MODERATE', revision: { precision: ['simetrik'] } })!;
    expect(precise).toMatchObject({ model: AGENT_ESCALATED_TIER.model, effort: 'high', ...AGENT_REVISE_ESCALATED_CAPS });
    // The reviewer's reserve (0.30) and first call (0.20) leave room for a check until 1.10 USD of the 1.60.
    expect(precise.budgetMicroUsd - precise.finishReserveMicroUsd - precise.reviewStartMicroUsd).toBe(1_100_000n);
    expect(precise.model).toBe('claude-opus-5-6');
    expect(reviewerTierOf(precise)).toMatchObject({ model: 'claude-opus-5-6', effort: 'high' });
    expect(effectiveTier({ tier: 'SIMPLE', revision: { precision: ['regular'] } })).toMatchObject({ model: 'claude-opus-5-6', ...AGENT_REVISE_ESCALATED_CAPS });
    expect(effectiveTier({ tier: 'MODERATE', revision: {} })).toMatchObject({ model: AGENT_TIERS.MODERATE.model, ...AGENT_REVISE_CAPS });
    // Only closed keys count.
    expect(effectiveTier({ tier: 'MODERATE', revision: { precision: ['please'] } })!.model).toBe('claude-sonnet-5-6');
    expect(precisionWordsOf(['simetrik', 'x', 'simetrik', 3])).toEqual(['simetrik']);
    expect(isPrecisionRevision(undefined)).toBe(false);
  });
});

describe('OC-22: the sc-3 texts', () => {
  const sizes = [{ width: 1536, height: 2048 }];
  it('the system prompt states the mirror rule (measure in a first round, finish\'s symmetric in a revision); sc-2 does not', () => {
    const first = agentSystemPrompt('SPEC', sizes, 1024, true, true, false);
    expect(first).toContain('ONE half, from its end to its centre');
    expect(first).toContain('mark such a profile symmetric with its part and give the half\'s points.');
    const revision = agentSystemPrompt('SPEC', sizes, 1024, true, true, true);
    expect(revision).toContain('In finish, name such parts in symmetric.');
    expect(agentSystemPrompt('SPEC', sizes, 1024, true, false, false)).not.toContain('ONE half');
  });

  it('measure takes symmetric and part on a profile; an sc-3 revision\'s finish takes symmetric; a first round\'s does not', () => {
    const measure = agentTools(2, false, true, true).find((tool) => tool.name === 'measure')!;
    const items = ((measure.input_schema.properties as Record<string, { items: { properties: Record<string, unknown> } }>).profiles!.items.properties);
    expect(Object.keys(items)).toEqual(['edge', 'length_mm', 'photos', 'points', 'symmetric', 'part']);
    expect(measure.description).toContain('its points trace ONE half');
    const finishOf = (revision: boolean, sc3: boolean) => agentTools(1, revision, true, sc3).find((tool) => tool.name === 'finish')!;
    expect(Object.keys(finishOf(true, true).input_schema.properties as object)).toContain('symmetric');
    expect(finishOf(true, true).description).toContain('In symmetric, name each part');
    expect(Object.keys(finishOf(false, true).input_schema.properties as object)).not.toContain('symmetric');
    expect(Object.keys(finishOf(true, false).input_schema.properties as object)).not.toContain('symmetric');
  });

  it('a precision revision is told how to work for it; an ordinary one is not', () => {
    const product = { name: 'Sehpa', category: 'Sehpa', width: 0.64, depth: 0.64, height: 0.63 };
    const input = { product, baseN: 1, previousSize: null, previews: true, language: 'python' as const, source: 'print(1)', parts: null, summary: '', swatches: [], evidence: [], request: 'r' };
    expect(revisionOpeningTexts({ ...input, precision: true })[2]).toContain('The request asks for geometric precision (regular, symmetric, like the photo).');
    expect(revisionOpeningTexts(input)[2]).not.toContain('geometric precision');
  });
});
