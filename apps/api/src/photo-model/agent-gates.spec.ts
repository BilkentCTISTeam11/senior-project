import { describe, expect, it } from 'vitest';
import type { PhotoModelSculptReport } from '@keyif/jobs/photo-model';
import {
  AGENT_GATE_MAX_REFUSALS, AGENT_GATE_TOTAL_REFUSALS, agentReviewCopy, sameFloorParts, coverageGap, dropOverallSizeDifferences, emptyGates, evidenceUnseen, evidenceZoomGaps, formaErrorClass, gateRefuses, gateStateOf, isOverallSizePart, measureDeltas,
  closeUpPhotos, parseMeasureInput, photoScales, unevenScales, patternedWithoutSwatch, smallSwatchRegions, swatchMinimums, swatchSizeFactor, SWATCH_MIN_REGION_PX, SWATCH_MIN_TEXTURE_EDGE, plainOf, responsesOf, reviewCount, reviewerAnswerGaps, sameLoosely, stabilityCheck, withZooms, zoomLabelOf, type GateState,
} from './agent-gates';
import { AGENT_ESCALATED_TIER, AGENT_TIERS, reviewerTierOf } from './agent-tier';

/** OC-20 (OC-18 §4, prompt version `sc-3`): the mandatory steps' pure rules. */
const ctx = { photos: [{ width: 1536, height: 2048 }, { width: 1536, height: 2048 }, { width: 1080, height: 1920 }], size: { W: 640, D: 640, H: 630 } };
const table = (over: Record<string, unknown> = {}) => ({
  scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.8 }, { photo: 1, known: 'H', px: 900, mm_per_px: 0.7 }],
  parts: [
    { part: 'top', top_width_mm: 640, bottom_width_mm: 620, height_mm: 30, z0_mm: 600, photos: [0, 1], taper: 'inward', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 620 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 620 }] },
    { part: 'pedestal', top_width_mm: 172, bottom_width_mm: 195, height_mm: 520, z0_mm: 80, photos: [0, 1], taper: 'outward', widths: [{ photo: 0, view: 'front', top_mm: 172, bottom_mm: 195 }, { photo: 1, view: 'side', top_mm: 172, bottom_mm: 195 }] },
    { part: 'plinth', top_width_mm: 212, bottom_width_mm: 260, height_mm: 80, z0_mm: 0, photos: [1], single: true, taper: 'outward', widths: [{ photo: 1, view: 'front', top_mm: 212, bottom_mm: 260 }] },
  ],
  profiles: [{ edge: 'apron', length_mm: 640, photos: [0], points: Array.from({ length: 10 }, (_v, i) => [i * 64, 10 + (i % 3)]) }],
  thickness: [{ part: 'top', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }],
  ...over,
});
const part = (name: string, min: [number, number, number], max: [number, number, number], material = 'walnut') =>
  ({ name, material, tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 1, bboxMin: min, bboxMax: max }) as PhotoModelSculptReport['parts'][number];

describe('OC-20 C3: the measurement table', () => {
  it('accepts a table whose scales add up, whose parts reach 0..H and whose profile covers its edge', () => {
    const read = parseMeasureInput(table(), ctx);
    expect(read.table).not.toBeNull();
    expect(read.text).toBe('Measurements accepted: 3 parts, 2 scales, 1 profiles, 1 thicknesses (single-photo: plinth). Build to them; every build is compared with this table. '
      + 'Tapered (build its sides sloped from its top to its bottom width; every build is checked): top inward, pedestal outward, plinth outward.');
    expect(read.table!.parts[2]).toEqual({ part: 'plinth', topMm: 212, bottomMm: 260, heightMm: 80, z0Mm: 0, photos: [1], single: true, taper: 'outward', widths: [{ photo: 1, view: 'front', topMm: 212, bottomMm: 260 }] });
    expect(read.table!.profiles).toEqual([{ edge: 'apron', points: 10, photos: [0] }]);
  });

  it('refuses each rule with a line that names it', () => {
    const lines = (input: unknown) => parseMeasureInput(input, ctx).text;
    expect(lines(table({ scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.5 }, { photo: 1, known: 'H', px: 900, mm_per_px: 0.7 }] }))).toContain('scale of photo 0: W 640 mm over 800 px is 0.800 mm per px, not 0.5');
    expect(lines(table({ scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.8 }] }))).toContain('give a scale for every photo you measured in: 1');
    expect(lines(table({ scales: [{ photo: 0, known: 'W', px: 9000, mm_per_px: 640 / 9000 }, { photo: 1, known: 'H', px: 900, mm_per_px: 0.7 }] }))).toContain('more than the photo\'s diagonal');
    // Sonnet's "stretch": the parts do not reach the declared height.
    const short = table({ parts: [{ part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 30, z0_mm: 420, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] }, { part: 'base', top_width_mm: 200, bottom_width_mm: 200, height_mm: 420, z0_mm: 0, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 200, bottom_mm: 200 }, { photo: 1, view: 'side', top_mm: 200, bottom_mm: 200 }] }] });
    expect(lines(short)).toContain('the parts reach z 0..450 mm, the declared height is 0..630 mm. The declared size is correct');
    expect(lines(table({ parts: [{ part: 'top', top_width_mm: 640, bottom_width_mm: 0, height_mm: 630, z0_mm: 0, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] }] }))).toContain('top: top_width_mm, bottom_width_mm and height_mm must be above 0');
    expect(lines(table({ parts: [{ part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 630, z0_mm: 0, photos: [0], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }] }] }))).toContain('top: measure it in at least two photos, or say single: true');
    expect(lines(table({ parts: [{ part: 'top', top_width_mm: 1000, bottom_width_mm: 640, height_mm: 630, z0_mm: 0, photos: [0, 1], taper: 'inward', widths: [{ photo: 0, view: 'front', top_mm: 1000, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 1000, bottom_mm: 640 }] }] }))).toContain('a width of 1000 mm is more than the product\'s diagonal of 905.1 mm');
    // A diagonal brace up to the footprint's diagonal passes.
    expect(parseMeasureInput(table({ parts: [{ part: 'brace', top_width_mm: 900, bottom_width_mm: 900, height_mm: 630, z0_mm: 0, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 900, bottom_mm: 900 }, { photo: 1, view: 'side', top_mm: 900, bottom_mm: 900 }] }] }), ctx).table).not.toBeNull();
    expect(lines(table({ profiles: [{ edge: 'apron', length_mm: 640, photos: [0], points: [[0, 1], [10, 2]] }] }))).toContain('profile apron: 2 points; trace it with 8 to 200');
    expect(lines(table({ profiles: [{ edge: 'apron', length_mm: 640, photos: [0], points: Array.from({ length: 8 }, (_v, i) => [i * 10, 1]) }] }))).toContain('profile apron: the points cover 70 of its 640 mm');
    expect(lines({ parts: [] })).toBe('Measurements not accepted:\n- measure needs scales and parts (and profiles, which may be empty).');
    expect(lines(table({ parts: [{ part: 'top', photos: [0] }] }))).toContain('each part needs part');
  });

  it('parts side by side pass: only the highest top and the lowest bottom are held to 0..H', () => {
    const side = table({ parts: [
      { part: 'left_leg', top_width_mm: 40, bottom_width_mm: 40, height_mm: 600, z0_mm: 0, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 40, bottom_mm: 40 }, { photo: 1, view: 'side', top_mm: 40, bottom_mm: 40 }] },
      { part: 'right_leg', top_width_mm: 40, bottom_width_mm: 40, height_mm: 600, z0_mm: 0, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 40, bottom_mm: 40 }, { photo: 1, view: 'side', top_mm: 40, bottom_mm: 40 }] },
      { part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 30, z0_mm: 600, photos: [0, 1], taper: 'none', widths: [{ photo: 0, view: 'front', top_mm: 640, bottom_mm: 640 }, { photo: 1, view: 'side', top_mm: 640, bottom_mm: 640 }] },
    ] });
    expect(parseMeasureInput(side, ctx).table).not.toBeNull();
  });

  it('the build is compared on z only; a row without its part is named', () => {
    const accepted = parseMeasureInput(table(), ctx).table!;
    const lines = measureDeltas(accepted, { parts: [part('top', [-320, -320, 600], [320, 320, 630]), part('pedestal', [-90, -90, 80], [90, 90, 400])], merged: [] });
    expect(lines).toEqual(['pedestal is 320 high, measured 520 mm', 'plinth: no part of the build has this name']);
  });
});

describe('OC-20 C2: zoom coverage and labelled evidence', () => {
  it('the first build needs N zooms in three photos; the line says what is missing', () => {
    expect(coverageGap({ n: 10, photos: [0, 1, 2] }, 10, 11)).toBeNull();
    expect(coverageGap({ n: 4, photos: [0, 1] }, 10, 11)).toContain('zoom at least 10 regions in at least 3 different photos (so far 4 zooms, photos 0, 1)');
    expect(coverageGap({ n: 10, photos: [0, 1] }, 10, 11)).not.toBeNull();
    // A set of two photos needs both, not three.
    expect(coverageGap({ n: 6, photos: [0, 1] }, 6, 2)).toBeNull();
  });

  it('the zoom log keeps counts, photos and labels (bounded) and the newest check tag', () => {
    let zooms = emptyGates().zooms;
    zooms = withZooms(zooms, [{ photo: 0, part: 'top' }, { photo: 1, part: 'top' }, { photo: 1, part: null }], 0);
    zooms = withZooms(zooms, [{ photo: 2, part: 'legs' }], 1);
    expect(zooms).toEqual({ n: 4, photos: [0, 1, 2], parts: [{ part: 'top', photos: [0, 1] }, { part: 'legs', photos: [2] }], after: 1 });
    expect(zoomLabelOf({ part: '  apron front ' })).toBe('apron front');
    expect(zoomLabelOf({ part: 'x\u0007' })).toBeNull();
    expect(zoomLabelOf({})).toBeNull();
  });

  it('OC-34 (sc-5g): evidence counts when its photo was enlarged under any name; a photo never enlarged is still asked for', () => {
    const report = { parts: [part('handle_ring_1', [0, 0, 0], [1, 1, 1]), part('back_panel', [0, 0, 0], [1, 1, 1]), part('apron', [0, 0, 0], [1, 1, 1])], merged: [{ keep: 'apron', members: ['apron', 'apron_front'] }] };
    const evidence = [{ part: 'handle_ring_1', photos: [0] }, { part: 'back_panel', photos: [2, 3] }, { part: 'apron_front', photos: [4] }];
    expect(evidenceUnseen(evidence, report, [0, 2, 4])).toEqual([]);
    expect(evidenceUnseen(evidence, report, [0, 1])).toEqual(['back_panel', 'apron']);
  });

  it('evidence photos must include one zoomed for that part (loose names, merged members count)', () => {
    const report = { parts: [part('top', [0, 0, 0], [1, 1, 1]), part('legs', [0, 0, 0], [1, 1, 1]), part('apron', [0, 0, 0], [1, 1, 1])], merged: [{ keep: 'apron', members: ['apron', 'apron_front'] }] };
    const evidence = [{ part: 'top', photos: [0, 1] }, { part: 'legs', photos: [1, 2] }, { part: 'apron_front', photos: [3, 4] }];
    expect(evidenceZoomGaps(evidence, report, [{ part: 'Top slab', photos: [1] }, { part: 'leg', photos: [5] }, { part: 'front apron', photos: [4] }])).toEqual(['legs']);
    expect(evidenceZoomGaps(evidence, report, [{ part: 'Top slab', photos: [1] }, { part: 'leg', photos: [2] }, { part: 'shelf', photos: [3, 4] }])).toEqual(['apron']);
    expect(evidenceZoomGaps(evidence, report, [{ part: 'top', photos: [0] }, { part: 'legs', photos: [2] }, { part: 'apron_front', photos: [3] }])).toEqual([]);
    expect(sameLoosely('Legs', 'leg_2')).toBe(true);
    expect(sameLoosely('door_l', 'left door')).toBe(true);
    expect(sameLoosely('leg_fl', 'front left leg')).toBe(true);
    expect(sameLoosely('door_l', 'right door')).toBe(false);
    expect(evidenceZoomGaps([{ part: 'door_l', photos: [2] }], { parts: [part('door_l', [0, 0, 0], [1, 1, 1])], merged: [] }, [{ part: 'left door', photos: [2] }])).toEqual([]);
    expect(sameLoosely('top', 'pedestal')).toBe(false);
  });
});

describe('OC-20 gates: bounded, never near the end, state read back', () => {
  it('a gate refuses up to its bound, then lets the use through and records the bypass', () => {
    let state = emptyGates();
    for (let i = 0; i < AGENT_GATE_MAX_REFUSALS.coverage; i++) {
      const decided = gateRefuses(state, 'coverage', false);
      expect(decided.refuse).toBe(true);
      state = decided.state;
    }
    const last = gateRefuses(state, 'coverage', false);
    expect(last.refuse).toBe(false);
    expect(last.state).toMatchObject({ refusals: { coverage: 2 }, bypassed: { coverage: 1 } });
    expect(gateRefuses(last.state, 'coverage', false).state.bypassed).toEqual({ coverage: 2 });
    const near = gateRefuses(emptyGates(), 'measure', true);
    expect(near).toMatchObject({ refuse: false, state: { refusals: {}, bypassed: { measure: 1 } } });
    expect(AGENT_GATE_MAX_REFUSALS.stability).toBe(1);
  });

  it('all gates together refuse at most eight times in a round (OC-21: six before the stretch and colour gates)', () => {
    let state: GateState = { ...emptyGates(), refusals: { coverage: 2, measure: 3, stretch: 2 } };
    const eighth = gateRefuses(state, 'units', false);
    expect(eighth.refuse).toBe(true);
    state = eighth.state;
    expect(gateRefuses(state, 'colour', false)).toMatchObject({ refuse: false, state: { bypassed: { colour: 1 } } });
    expect(AGENT_GATE_TOTAL_REFUSALS).toBe(8);
  });

  it('gateStateOf reads its own shape back and drops what does not read', () => {
    const accepted = parseMeasureInput(table(), ctx).table!;
    const state = { ...emptyGates(), zooms: { n: 3, photos: [0, 2], parts: [{ part: 'top', photos: [0] }], after: 1 }, table: accepted, checkedBuild: 2, claims: { j: 1, count: 2 }, refusals: { coverage: 1 }, bypassed: { measure: 2 }, splitHinted: true };
    expect(gateStateOf(JSON.parse(JSON.stringify(state)))).toEqual(state);
    expect(gateStateOf({ zooms: { n: -1, photos: ['x', 99, 1], parts: [{ part: 7 }] }, refusals: { coverage: 'a', nope: 1 }, bypassed: { coverage: 1, other: 2, measure: -1 }, claims: { j: 0 } })).toEqual({
      ...emptyGates(), zooms: { n: 0, photos: [1], parts: [], after: 0 }, bypassed: { coverage: 1 },
    });
    expect(gateStateOf('garbage')).toEqual(emptyGates());
  });
});

describe('OC-20 C4 and C7: the reviewer', () => {
  it('drops overall-size differences (the declared size is correct) and re-serialises only then', () => {
    const answer = 'Here: {"differences":[{"part":"Overall height","fix":"shorten"},{"part":"legs","fix":"4 not 2"}],"parts":[{"part":"overall size","verdict":"differs"},{"part":"legs","verdict":"differs"}]}';
    const dropped = dropOverallSizeDifferences(answer);
    expect(dropped.dropped).toBe(2);
    expect(JSON.parse(dropped.answer)).toEqual({ differences: [{ part: 'legs', fix: '4 not 2' }], parts: [{ part: 'legs', verdict: 'differs' }] });
    expect(dropOverallSizeDifferences('{"differences":[]}')).toEqual({ answer: '{"differences":[]}', dropped: 0 });
    expect(dropOverallSizeDifferences('not json')).toEqual({ answer: 'not json', dropped: 0 });
    for (const name of ['height', 'Overall size', 'the overall dimensions', 'proportions', 'whole product', 'bounding box', 'table height', 'total height of the product', 'Height (overall)']) {
      expect(isOverallSizePart(name)).toBe(true);
    }
    for (const name of ['leg height', 'top', 'apron depth', 'table', 'top thickness']) expect(isOverallSizePart(name)).toBe(false);
  });

  it('counts differences plus differs verdicts, missing and invented parts not already listed', () => {
    const answer = JSON.stringify({
      parts: [{ part: 'top', verdict: 'ok' }, { part: 'legs', verdict: 'differs' }, { part: 'apron', verdict: 'differs' }],
      missing: ['back legs'], invented: ['shelf'], differences: [{ part: 'legs', fix: 'taper' }],
    });
    // legs, apron, back legs (the same part as legs, loosely), shelf: three distinct; more than the one difference.
    expect(reviewCount(answer)).toBe(3);
    expect(reviewCount(answer, ['apron', 'shelf'])).toBe(1);
    // The architect's probe: a part named in differences and again as a differs verdict is counted once.
    const probe = JSON.stringify({ parts: [{ part: 'leg_fl', verdict: 'differs' }, { part: 'top', verdict: 'differs' }], differences: [{ part: 'leg_fl' }, { part: 'top' }] });
    expect(reviewCount(probe)).toBe(2);
    expect(reviewCount('{"differences":[]}')).toBe(0);
    expect(reviewCount('no')).toBeNull();
    // No differences list: the verdicts still count.
    expect(reviewCount(JSON.stringify({ parts: [{ part: 'legs', verdict: 'differs' }], missing: ['shelf'] }))).toBe(2);
  });

  it('asks again when a part has no verdict or the reviewer zoomed fewer regions than parts (at most 8)', () => {
    const answer = JSON.stringify({ parts: [{ part: 'Top', verdict: 'ok' }], differences: [] });
    expect(reviewerAnswerGaps(answer, ['top', 'legs'], 2)).toBe('Not complete: your answer has no verdict for these parts: legs. Zoom into the original photos to verify, then answer again with the JSON only, a verdict for every part.');
    expect(reviewerAnswerGaps(JSON.stringify({ parts: [{ part: 'top' }, { part: 'legs' }], differences: [] }), ['top', 'legs'], 1)).toContain('you zoomed 1 regions for 2 parts; zoom at least 2');
    expect(reviewerAnswerGaps(JSON.stringify({ parts: Array.from({ length: 12 }, (_v, i) => ({ part: `p${i}x` })) }), Array.from({ length: 12 }, (_v, i) => `p${i}x`), 8)).toBeNull();
  });

  it('the reviewer row: Opus medium when Sonnet builds, Opus high when Opus builds', () => {
    expect(reviewerTierOf(AGENT_TIERS.SIMPLE)).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium', callCap: 24, budgetMicroUsd: 1_000_000n });
    expect(reviewerTierOf(AGENT_TIERS.MODERATE)).toMatchObject({ model: 'claude-opus-5-6', effort: 'medium' });
    expect(reviewerTierOf(AGENT_TIERS.COMPLEX)).toMatchObject({ model: 'claude-opus-5-6', effort: 'high' });
    expect(reviewerTierOf(AGENT_ESCALATED_TIER)).toMatchObject({ model: 'claude-opus-5-6', effort: 'high' });
    // The reserve is about two agent calls at the builder's price, and below every budget.
    for (const tier of [...Object.values(AGENT_TIERS), AGENT_ESCALATED_TIER]) expect(tier.finishReserveMicroUsd * 4n).toBeLessThan(tier.budgetMicroUsd);
    expect([AGENT_TIERS.SIMPLE.minZooms, AGENT_TIERS.MODERATE.minZooms, AGENT_TIERS.COMPLEX.minZooms]).toEqual([6, 10, 8]);
  });
});

describe('OC-20 C7.2: the agent\'s copy of the review', () => {
  it('differences first, then missing and invented, then only the differs verdicts', () => {
    const answer = JSON.stringify({ parts: [{ part: 'top', verdict: 'ok' }, { part: 'legs', verdict: 'differs' }], invented: [], differences: [{ part: 'legs' }], missing: ['shelf'] });
    expect(agentReviewCopy(answer)).toBe('{"differences":[{"part":"legs"}],"missing":["shelf"],"invented":[],"parts":[{"part":"legs","verdict":"differs"}]}');
    expect(agentReviewCopy('plain words')).toBe('plain words');
  });
});

describe('OC-20 C8, C9, C10, C11', () => {
  it('a build\'s responses are counted, never kept as text', () => {
    expect(responsesOf({ responses: [{ difference: 'a', action: 'apply' }, { difference: 'b', action: 'reject' }, { action: 'apply' }, 'x'] })).toEqual({ apply: 2, reject: 1 });
    expect(responsesOf({})).toBeNull();
  });

  it('a patterned material without a swatch, unless plain', () => {
    expect(patternedWithoutSwatch(['walnut', 'steel', 'cream_boucle', 'glass'], [{ material: 'walnut' }], [])).toEqual(['cream_boucle']);
    expect(patternedWithoutSwatch(['oak_top', 'champagne'], [], ['oak_top'])).toEqual([]);
    expect(patternedWithoutSwatch(['brass', 'cashmere_grey'], [], [])).toEqual([]);
    expect(plainOf({ plain: ['oak', 3, 'x\u0000'] })).toEqual(['oak']);
  });

  it('forma errors as closed classes', () => {
    expect(formaErrorClass('line 2: mat(): expected mesh')).toBe('EXPECTED_MESH');
    expect(formaErrorClass('cut produced non-manifold result; extend cutter/overlap by +1.000')).toBe('NON_MANIFOLD');
    expect(formaErrorClass('empty scene')).toBe('EMPTY');
    expect(formaErrorClass(undefined)).toBe('OTHER');
  });

  it('stability: four legs stand, two front legs do not, a pedestal stands', () => {
    const top = part('top', [-900, -225, 760], [900, 225, 800]);
    const leg = (x: number, y: number, name: string) => part(name, [x - 20, y - 20, 0], [x + 20, y + 20, 760]);
    expect(stabilityCheck({ parts: [top, leg(-850, -200, 'leg_fl'), leg(850, -200, 'leg_fr'), leg(-850, 200, 'leg_bl'), leg(850, 200, 'leg_br')] })).toBeNull();
    expect(stabilityCheck({ parts: [top, leg(-850, -200, 'leg_fl'), leg(850, -200, 'leg_fr')] })).toContain('it would tip over');
    expect(stabilityCheck({ parts: [part('top', [-320, -320, 600], [320, 320, 630]), part('plinth', [-130, -130, 0], [130, 130, 80])] })).toBeNull();
    expect(stabilityCheck({ parts: [part('shelf', [-300, -100, 100], [300, 100, 400])] })).toContain('no part stands on the floor');
    // An arc floor lamp: a weighted base to one side, the shade far over the floor. Flagged, with the way out.
    const lamp = [part('base', [-400, -150, 0], [-100, 150, 30]), part('arc', [-260, -20, 30], [380, 20, 1900]), part('shade', [200, -200, 1500], [600, 200, 1800])];
    const said = stabilityCheck({ parts: lamp });
    expect(said).toContain('it would tip over');
    expect(said).toContain('If the photos show the product like this (a weighted base, wall-mounted, hanging), say so in the summary and finish again.');
    // A revision that left the base where it was skips the check.
    expect(sameFloorParts([{ name: 'base', min: [-400, -150, 0], max: [-100, 150, 30] }], { parts: lamp })).toBe(true);
    expect(sameFloorParts([{ name: 'base', min: [-300, -150, 0], max: [-100, 150, 30] }], { parts: lamp })).toBe(false);
  });
});

describe('OC-21c (sc-3): the swatch size rule and the close-up photos', () => {
  it('the minimums: 600 px region, 512 px texture edge, 640 advised, for a photo of 1536 px or more on its short side; scaled down below it', () => {
    expect([SWATCH_MIN_REGION_PX, SWATCH_MIN_TEXTURE_EDGE]).toEqual([600, 512]);
    expect(swatchMinimums({ width: 1536, height: 2048 })).toEqual({ region: 600, advised: 640, edge: 512 });
    expect(swatchMinimums({ width: 4000, height: 3000 })).toEqual({ region: 600, advised: 640, edge: 512 });
    expect(swatchMinimums({ width: 1024, height: 768 })).toEqual({ region: 300, advised: 320, edge: 256 });
    expect(swatchSizeFactor({ width: 1080, height: 1920 })).toBeCloseTo(1080 / 1536, 9);
    expect(swatchMinimums({ width: 0, height: 0 })).toBeNull();
    expect(swatchMinimums(undefined)).toBeNull();
  });

  it('smallSwatchRegions: the shorter side, clamped to the photo, against that photo\'s minimum; a photo of unknown size is not held to it', () => {
    const sizes = [{ width: 1536, height: 2048 }, { width: 768, height: 1024 }, { width: 0, height: 0 }];
    const s = (photo: number, x0: number, y0: number, x1: number, y1: number) => ({ material: 'walnut', photo, x0, y0, x1, y1, widthMm: 100 });
    const evidence = s(0, 0, 0, 400, 250); // run 57f62c09: a 400 x 250 region of a general photo
    expect(smallSwatchRegions([evidence], sizes)).toEqual([evidence]);
    expect(smallSwatchRegions([s(0, 100, 100, 800, 800), s(0, 0, 0, 600, 1200)], sizes)).toEqual([]);
    // Clamped: a region running past the right edge counts only the part inside the photo.
    expect(smallSwatchRegions([s(0, 1000, 0, 2000, 900)], sizes)).toHaveLength(1);
    // A 768 px photo: 300 px suffices.
    expect(smallSwatchRegions([s(1, 0, 0, 300, 300)], sizes)).toEqual([]);
    expect(smallSwatchRegions([s(1, 0, 0, 299, 400)], sizes)).toHaveLength(1);
    expect(smallSwatchRegions([s(2, 0, 0, 10, 10), s(9, 0, 0, 10, 10)], sizes)).toEqual([]);
  });

  it('closeUpPhotos: the indices whose slot is CLOSEUP', () => {
    expect(closeUpPhotos(['FRONT', 'DIAGONAL_LEFT', 'SIDE', null, 'CLOSEUP', 'BACK', 'CLOSEUP'])).toEqual([4, 6]);
    expect(closeUpPhotos(['FRONT', 'SIDE'])).toEqual([]);
    // OC-40: the views phones used to send as a close-up have names of their own; a colour may be read from them.
    expect(closeUpPhotos(['TOP', 'BOTTOM', 'SIDE_LEFT', 'SIDE_RIGHT', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT'])).toEqual([]);
  });
});

describe('OC-21c: revisionHeldMaterials', () => {
  it('the sentence\'s texture materials, a base report\'s lowResolution and a base swatch under its photo\'s minimum', async () => {
    const { revisionHeldMaterials } = await import('./agent-loop');
    const parts = [{ name: 'top', material: 'walnut' }, { name: 'seat', material: 'linen' }, { name: 'legs', material: 'steel' }];
    const sizes = [{ width: 2048, height: 1536 }];
    const sw = (material: string, side: number) => ({ material, photo: 0, x0: 0, y0: 0, x1: side, y1: side, widthMm: 100 });
    expect(revisionHeldMaterials('Tabla daha kalın olmalı.', parts, [sw('walnut', 700)], { swatches: [{ material: 'walnut', code: 'APPLIED' }] }, sizes)).toEqual([]);
    expect(revisionHeldMaterials('Oturak deseni net olsun', parts, [], null, sizes)).toEqual(['linen']);
    expect(revisionHeldMaterials('Tabla daha kalın olmalı.', parts, [sw('walnut', 700)], { swatches: [{ material: 'walnut', code: 'APPLIED', lowResolution: { edge: 496, min: 512 } }] }, sizes)).toEqual(['walnut']);
    expect(revisionHeldMaterials('Tabla daha kalın olmalı.', parts, [sw('oak', 300)], null, sizes)).toEqual(['oak']);
  });
});

it('OC-34 (R13): photoScales: one scale a photo, the mean of the table\'s', () => {
  const scale = (photo: number, mmPerPx: number) => ({ photo, known: 'width', px: 100, mmPerPx }) as unknown as Parameters<typeof photoScales>[0]['scales'][number];
  expect(photoScales({ scales: [scale(0, 1), scale(0, 3), scale(2, 1.5)] })).toEqual({ 0: 2, 2: 1.5 });
  expect(photoScales({ scales: [] })).toEqual({});
  // OC-35: two readings of one photo over 15 % apart.
  expect(unevenScales({ scales: [scale(0, 1), scale(0, 1.2), scale(1, 1), scale(1, 1.1), scale(2, 3)] })).toEqual([0]);
});
