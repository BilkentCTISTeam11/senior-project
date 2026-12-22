import { describe, expect, it } from 'vitest';
import { JOINT_DROPPED } from './agent-joints';
import { emptyGates, gateStateOf, MEASURE_SC4C_TEXT, MEASURE_SC4D_TEXT, MEASURE_SC4E_TEXT, parseMeasureInput, tableText, type MeasureTable } from './agent-gates';
import { MARK_PHOTOS, MARK_SLOTS, tableMarks } from './__fixtures__/marks-fixtures';
import { MARKS_DROPPED } from './agent-marks';
import { photoFrameViewsOf } from './frame-photos';
import { axisForm, declaresForm, mergeByKey, replaceByKey, resamplePoints, SHAPE_DROPPED, shapeOfInput, type PartShape } from './agent-shape';

/** OC-27 §5.0c (`sc-4c`, architect review of 5.0b/5.0c items 2-5, 10): each part's shape in the measurement table. */
const photos = [{ width: 1536, height: 2048 }, { width: 1536, height: 2048 }, { width: 1080, height: 1920 }];
const sc3 = { photos, size: { W: 640, D: 640, H: 630 } };
const sc4c = { ...sc3, shape: true };
const widths = (top: number, bottom = top) => [{ photo: 0, view: 'front', top_mm: top, bottom_mm: bottom }, { photo: 1, view: 'side', top_mm: top, bottom_mm: bottom }];
/** The approved sehpa's kind of table: a top over a pedestal over a plinth, one scalloped apron. */
const sehpa = (over: Record<string, unknown> = {}) => ({
  scales: [{ photo: 0, known: 'W', px: 800, mm_per_px: 0.8 }, { photo: 1, known: 'H', px: 900, mm_per_px: 0.7 }],
  parts: [
    { part: 'top', top_width_mm: 640, bottom_width_mm: 640, height_mm: 30, z0_mm: 600, photos: [0, 1], taper: 'none', widths: widths(640) },
    { part: 'pedestal', top_width_mm: 172, bottom_width_mm: 195, height_mm: 520, z0_mm: 80, photos: [0, 1], taper: 'outward', widths: widths(172, 195) },
    { part: 'plinth', top_width_mm: 212, bottom_width_mm: 260, height_mm: 80, z0_mm: 0, photos: [0, 1], taper: 'outward', widths: widths(212, 260) },
  ],
  profiles: [{ edge: 'apron', length_mm: 640, photos: [0], symmetric: true, part: 'top', points: Array.from({ length: 10 }, (_v, i) => [i * 32, 10 + (i % 3)]) }],
  thickness: [{ part: 'top', kind: 'top', thickness_mm: 25, photo: 0, method: 'edge_on' }],
  ...over,
});
const withShape = (rows: Record<string, unknown>[]) => sehpa({ parts: sehpa().parts.map((row, i) => ({ ...row, ...rows[i] })) });

describe('OC-27 sc-4c: shape fields in measure', () => {
  it('the sehpa control: no shape field is required; the table, its answer and its text for the reviewer are sc-3\'s', () => {
    const old = parseMeasureInput(sehpa(), sc3);
    const now = parseMeasureInput(sehpa(), sc4c);
    expect(old.table).not.toBeNull();
    expect(now.text).toBe(old.text);
    // The only difference: sc-4c keeps the profile's traced points.
    expect(now.table!.parts).toEqual(old.table!.parts);
    expect(now.table!.profiles[0]).toEqual({ ...old.table!.profiles[0], pointsMm: Array.from({ length: 10 }, (_v, i) => [i * 32, 10 + (i % 3)]) });
    expect(tableText(now.table!)).toBe(tableText(old.table!));
  });

  it('the sehpa control: "straight, flat, sharp" answers are accepted with no line and declare no form', () => {
    const flat = withShape([
      { section: 'rect', crown_mm: 0, edges: { front: 0, back: 0, sides: 0 } },
      { section: 'rect', axis: [[0, 0, 80], [0, 0, 340], [0, 0, 600]] },
      { section: 'rect', crown_mm: 0 },
    ]);
    const read = parseMeasureInput(flat, sc4c);
    expect(read.table).not.toBeNull();
    expect(read.text).toBe(parseMeasureInput(sehpa(), sc3).text);
    expect(read.table!.parts[0]).toMatchObject({ section: 'rect', crownMm: 0, crownFace: 'top', edges: { front: 0, back: 0, sides: 0 } });
    expect(read.table!.parts[1]!.axis).toEqual([[0, 0, 80], [0, 0, 340], [0, 0, 600]]);
    for (const row of read.table!.parts) expect(declaresForm(row), row.part).toBe(false);
  });

  it('shape values are stored (0.1 mm), crown_face top unless named; a curved or soft row declares a form', () => {
    const read = parseMeasureInput(withShape([
      { section: 'superellipse', crown_mm: 12.34, edges: { front: 40, top: 8.06 } },
      { axis: [[0, -20, 80], [0, 15.55, 340], [0, -20, 600]], section: 'round' },
      { crown_mm: 5, crown_face: 'front' },
    ]), sc4c);
    expect(read.table).not.toBeNull();
    expect(read.text).not.toContain('not read');
    const [top, pedestal, plinth] = read.table!.parts;
    expect(top).toMatchObject({ section: 'superellipse', crownMm: 12.3, crownFace: 'top', edges: { front: 40, top: 8.1 } });
    expect(pedestal!.axis).toEqual([[0, -20, 80], [0, 15.6, 340], [0, -20, 600]]);
    expect(plinth).toMatchObject({ crownMm: 5, crownFace: 'front' });
    for (const row of read.table!.parts) expect(declaresForm(row), row.part).toBe(true);
    expect(tableText(read.table!)).toContain('- top: top width 640, bottom width 640, height 30, from z 600 mm; photos 0, 1; taper none (read: photo 0 front 640 -> 640, photo 1 side 640 -> 640); '
      + 'shape: section superellipse; crown 12.3 (top); edge radii front 40, top 8.1 mm');
    expect(tableText(read.table!)).toContain('shape: section round; axis (0, -20, 80) (0, 15.6, 340) (0, -20, 600) mm');
  });

  it('a shape value that does not read is dropped with a line, never refused (item 3)', () => {
    const read = parseMeasureInput(withShape([
      { section: 'oval', crown_mm: -3, edges: { front: 'round', bottom: 5, sides: 12 } },
      { axis: [[0, 0, 80], [0, 0]], crown_mm: 10, crown_face: 'underneath' },
      { axis: Array.from({ length: 9 }, (_v, i) => [0, 0, i * 10]), edges: 30 },
    ]), sc4c);
    expect(read.table).not.toBeNull();
    expect(read.text.startsWith('Measurements accepted: 3 parts')).toBe(true);
    expect(read.text).toContain(MEASURE_SC4C_TEXT.dropped([]).split('\n- ')[0]!);
    for (const line of [
      `top: ${SHAPE_DROPPED.section}`, `top: ${SHAPE_DROPPED.crown(320)}`, `top: ${SHAPE_DROPPED.edge('front', 320)}`, `top: ${SHAPE_DROPPED.edge('bottom', 320)}`,
      `pedestal: ${SHAPE_DROPPED.axis(sc4c.size)}`, `pedestal: ${SHAPE_DROPPED.crownFace}`, `plinth: ${SHAPE_DROPPED.axis(sc4c.size)}`, `plinth: ${SHAPE_DROPPED.edges}`,
    ]) expect(read.text).toContain(`- ${line}`);
    const [top, pedestal, plinth] = read.table!.parts;
    expect(top).toMatchObject({ edges: { sides: 12 } });
    expect(top).not.toHaveProperty('section');
    expect(top).not.toHaveProperty('crownMm');
    expect(pedestal).toMatchObject({ crownMm: 10, crownFace: 'top' });
    expect(pedestal).not.toHaveProperty('axis');
    expect(plinth).not.toHaveProperty('edges');
    // Outside the product's box, or a radius larger than half the part.
    expect(parseMeasureInput(withShape([{ axis: [[0, 0, 0], [900, 0, 300], [0, 0, 630]] }]), sc4c).text).toContain(`top: ${SHAPE_DROPPED.axis(sc4c.size)}`);
    expect(parseMeasureInput(withShape([{ edges: { front: 400 } }]), sc4c).text).toContain(`top: ${SHAPE_DROPPED.edge('front', 320)}`);
    // A table the rules refuse still says which shape values were not read.
    const refused = parseMeasureInput(withShape([{ section: 'oval', height_mm: 10 }]), sc4c);
    expect(refused.table).toBeNull();
    expect(refused.text).toContain(`- top: ${SHAPE_DROPPED.section}`);
  });

  it('before sc-4c the shape fields are not read at all', () => {
    const shaped = withShape([{ section: 'round', crown_mm: 10, edges: { front: 9 } }, { axis: 'nonsense' }]);
    const read = parseMeasureInput(shaped, sc3);
    expect(read).toEqual(parseMeasureInput(sehpa(), sc3));
    expect(read.table!.parts[0]).not.toHaveProperty('section');
  });

  it('profiles may name their part and z_mm; their points are kept, at most 64 (resampled); a part not in the table or a height outside is dropped with a line', () => {
    const outline = Array.from({ length: 200 }, (_v, i) => [i * 3.2, 20 * Math.sin(i / 20)]);
    const read = parseMeasureInput(sehpa({ profiles: [
      { edge: 'outline_low', length_mm: 640, photos: [0], points: outline, part: 'pedestal', z_mm: 150 },
      { edge: 'outline_high', length_mm: 640, photos: [0], points: outline.slice(0, 50).map(([a, d]) => [a! * 4, d]), part: 'cushion', z_mm: 900 },
    ] }), sc4c);
    expect(read.table).not.toBeNull();
    const [low, high] = read.table!.profiles;
    expect(low).toMatchObject({ edge: 'outline_low', points: 200, part: 'pedestal', zMm: 150 });
    expect(low).not.toHaveProperty('symmetric');
    expect(low!.pointsMm).toHaveLength(64);
    expect(low!.pointsMm![0]).toEqual([0, 0]);
    expect(low!.pointsMm![63]![0]).toBeCloseTo(636.8, 1);
    expect(high).not.toHaveProperty('part');
    expect(high).not.toHaveProperty('zMm');
    expect(read.text).toContain(`- ${SHAPE_DROPPED.profilePart('outline_high', 'cushion')}`);
    expect(read.text).toContain(`- ${SHAPE_DROPPED.profileZ('outline_high', 630)}`);
    // Named but not symmetric: never held to the mirror check.
    expect(read.text).not.toContain('Mirror-symmetric');
  });
});

describe('OC-27 sc-4c: the partial update (item 4)', () => {
  const accepted = (): MeasureTable => parseMeasureInput(sehpa(), sc4c).table!;
  const pedestalRow = { part: 'pedestal', top_width_mm: 172, bottom_width_mm: 195, height_mm: 520, z0_mm: 80, photos: [0, 1], taper: 'outward', widths: widths(172, 195), axis: [[0, -10, 80], [0, 10, 340], [0, -10, 600]] };

  it('rows merge by part, profiles by edge, thickness by part, scales by photo; the lists not given stay; the whole table is checked again', () => {
    const previous = accepted();
    const read = parseMeasureInput({ update: true, parts: [pedestalRow, { part: 'foot', top_width_mm: 40, bottom_width_mm: 40, height_mm: 20, z0_mm: 0, photos: [0, 1], taper: 'none', widths: widths(40) }] }, { ...sc4c, previous });
    expect(read.table).not.toBeNull();
    expect(read.text.startsWith(MEASURE_SC4C_TEXT.updated(['pedestal', 'foot']))).toBe(true);
    expect(read.text).toContain('Measurements accepted: 4 parts, 2 scales, 1 profiles, 1 thicknesses.');
    expect(read.table!.parts.map((row) => row.part)).toEqual(['top', 'pedestal', 'plinth', 'foot']);
    expect(read.table!.parts[1]!.axis).toEqual([[0, -10, 80], [0, 10, 340], [0, -10, 600]]);
    expect(read.table!.profiles).toEqual(previous.profiles);
    expect(read.table!.thickness).toEqual(previous.thickness);
    // A profile replaced by its edge; a thickness by its part; a scale by its photo.
    const second = parseMeasureInput({
      update: true, profiles: [{ edge: 'apron', length_mm: 640, photos: [0], symmetric: true, part: 'top', points: Array.from({ length: 12 }, (_v, i) => [i * 28, 9]) }],
      thickness: [{ part: 'top', kind: 'top', thickness_mm: 28, photo: 0, method: 'edge_on' }], scales: [{ photo: 1, known: 'H', px: 630 / 0.7, mm_per_px: 0.7 }],
    }, { ...sc4c, previous: read.table });
    expect(second.table!.profiles).toHaveLength(1);
    expect(second.table!.profiles[0]).toMatchObject({ edge: 'apron', points: 12 });
    expect(second.table!.thickness).toEqual([{ part: 'top', kind: 'top', thicknessMm: 28, photo: 0, method: 'edge_on' }]);
    expect(second.table!.scales).toHaveLength(2);
    expect(second.table!.parts).toEqual(read.table!.parts);
  });

  it('applying the same update twice gives the same table and answer (the loop reads a measure twice, the second time with the merged table)', () => {
    const update = { update: true, parts: [pedestalRow, { part: 'foot', top_width_mm: 40, bottom_width_mm: 40, height_mm: 20, z0_mm: 0, photos: [0, 1], taper: 'none', widths: widths(40) }] };
    const once = parseMeasureInput(update, { ...sc4c, previous: accepted() });
    const twice = parseMeasureInput(update, { ...sc4c, previous: once.table });
    expect(twice).toEqual(once);
  });

  it('an update the merged table fails is refused and changes nothing; with no accepted table, update is refused; lists that are not lists are refused', () => {
    const previous = accepted();
    const broken = parseMeasureInput({ update: true, parts: [{ ...pedestalRow, part: 'top', z0_mm: 0, height_mm: 30 }] }, { ...sc4c, previous });
    expect(broken.table).toBeNull();
    expect(broken.text).toContain('the parts reach z 0..600 mm, the declared height is 0..630 mm');
    expect(previous.parts[0]).toMatchObject({ part: 'top', z0Mm: 600 });
    expect(parseMeasureInput({ update: true, parts: [pedestalRow] }, { ...sc4c, previous: null }).text).toBe(`Measurements not accepted:\n- ${MEASURE_SC4C_TEXT.updateNone}`);
    expect(parseMeasureInput({ update: true, parts: {} }, { ...sc4c, previous }).text).toBe(`Measurements not accepted:\n- ${MEASURE_SC4C_TEXT.updateLists}`);
    // Before sc-4c, update is not a form: the lists are required as before.
    expect(parseMeasureInput({ update: true, parts: [pedestalRow] }, { ...sc3, previous } as never).text).toBe('Measurements not accepted:\n- measure needs scales and parts (and profiles, which may be empty).');
  });

  it('mergeByKey replaces in place and adds at the end', () => {
    expect(mergeByKey([{ k: 'a', v: 1 }, { k: 'b', v: 2 }], [{ k: 'b', v: 3 }, { k: 'c', v: 4 }], (e) => e.k)).toEqual([{ k: 'a', v: 1 }, { k: 'b', v: 3 }, { k: 'c', v: 4 }]);
  });

  it('review of step 2: replaceByKey puts the update\'s entries in place of every accepted entry of their key; twice is once', () => {
    const previous = [{ k: 'a', v: 1 }, { k: 'b', v: 2 }, { k: 'a', v: 3 }];
    const update = [{ k: 'a', v: 4 }, { k: 'c', v: 5 }];
    expect(replaceByKey(previous, update, (e) => e.k)).toEqual([{ k: 'a', v: 4 }, { k: 'b', v: 2 }, { k: 'c', v: 5 }]);
    expect(replaceByKey(replaceByKey(previous, update, (e) => e.k), update, (e) => e.k)).toEqual(replaceByKey(previous, update, (e) => e.k));
  });

  it('review of step 2: an update\'s scale replaces the accepted one of its photo and known side only; a part\'s thickness rows are replaced together', () => {
    const previous = accepted();
    // Photo 0 gains an H scale beside the accepted ones (keyed by photo only, it would have replaced photo 0's).
    const scaled = parseMeasureInput({ update: true, scales: [{ photo: 0, known: 'H', px: 630 / 1.5, mm_per_px: 1.5 }] }, { ...sc4c, previous });
    expect(scaled.table).not.toBeNull();
    expect(scaled.table!.scales.map((scale) => `${scale.photo}${scale.known}`)).toEqual([...previous.scales.map((scale) => `${scale.photo}${scale.known}`), '0H']);
    expect(scaled.text.startsWith(MEASURE_SC4C_TEXT.updated(['scale H of photo 0']))).toBe(true);
    // A table holding two thickness rows of the top (read in two photos): an update of the top leaves one, the new one.
    const twice = { ...previous, thickness: [...previous.thickness, { ...previous.thickness[0]!, photo: 1 }] };
    const thick = parseMeasureInput({ update: true, thickness: [{ part: 'top', kind: 'top', thickness_mm: 28, photo: 0, method: 'edge_on' }] }, { ...sc4c, previous: twice });
    expect(thick.table!.thickness).toEqual([{ part: 'top', kind: 'top', thicknessMm: 28, photo: 0, method: 'edge_on' }]);
  });
});

describe('OC-27 sc-4c: the shape survives a reload, with its caps (item 2)', () => {
  it('gateStateOf reads the shape fields and the profiles\' part, height and points back', () => {
    const table = parseMeasureInput(sehpa({
      parts: sehpa().parts.map((row, i) => (i === 1 ? { ...row, axis: [[0, -10, 80], [0, 10, 340], [0, -10, 600]], section: 'round', crown_mm: 4, edges: { top: 6 } } : row)),
      profiles: [...sehpa().profiles, { edge: 'outline', length_mm: 640, photos: [0], points: Array.from({ length: 100 }, (_v, i) => [i * 6.4, 3]), part: 'pedestal', z_mm: 200 }],
    }), sc4c).table!;
    const state = { ...emptyGates(), table };
    expect(gateStateOf(JSON.parse(JSON.stringify(state)))).toEqual(state);
  });

  it('a stored axis over 8 points, profile points over 64 or that do not read, and bad shape values are left out on reload', () => {
    const stored = {
      table: {
        scales: [], thickness: [],
        parts: [{
          part: 'leg', topMm: 40, bottomMm: 40, heightMm: 400, z0Mm: 0, photos: [0, 1], single: false,
          axis: Array.from({ length: 9 }, (_v, i) => [0, 0, i * 50]), section: 'oval', crownMm: -1, edges: { front: 'x', top: 4, bottom: 9 },
        }],
        profiles: [
          { edge: 'a', points: 100, photos: [0], pointsMm: Array.from({ length: 65 }, () => [1, 2]), zMm: 'high', part: 'leg' },
          { edge: 'b', points: 10, photos: [0], pointsMm: [[1, 2], [3]] },
        ],
      },
    };
    const read = gateStateOf(stored).table!;
    expect(read.parts[0]).toEqual({ part: 'leg', topMm: 40, bottomMm: 40, heightMm: 400, z0Mm: 0, photos: [0, 1], single: false, edges: { top: 4 } });
    expect(read.profiles).toEqual([{ edge: 'a', points: 100, photos: [0], part: 'leg' }, { edge: 'b', points: 10, photos: [0] }]);
  });
});

describe('OC-27 sc-4c: the shape helpers', () => {
  it('axisForm: a straight upright axis neither bends nor leans; a splayed one leans; a C-shaped one bends', () => {
    expect(axisForm([[0, 0, 0], [0, 0, 200], [0, 0, 400]])).toEqual({ bendMm: 0, leanDeg: 0 });
    expect(axisForm([[0, 0, 0], [0, 30, 200], [0, 60, 400]]).leanDeg).toBeCloseTo(8.5, 1);
    expect(axisForm([[0, 0, 0], [0, 40, 200], [0, 0, 400]])).toEqual({ bendMm: 40, leanDeg: 0 });
    const none: PartShape = { section: 'rect', crownMm: 0, edges: { front: 0 }, axis: [[0, 0, 0], [0, 2, 200], [0, 0, 400]] };
    expect(declaresForm(none)).toBe(false);
    expect(declaresForm({ ...none, edges: { front: 3 } })).toBe(true);
  });

  it('resamplePoints keeps a short trace as it is (0.1 mm) and resamples a long one evenly, ends kept', () => {
    expect(resamplePoints([[0, 0.04], [1.26, 2]])).toEqual([[0, 0], [1.3, 2]]);
    const long = resamplePoints(Array.from({ length: 129 }, (_v, i) => [i, 0] as [number, number]), 5);
    expect(long).toEqual([[0, 0], [32, 0], [64, 0], [96, 0], [128, 0]]);
  });

  it('shapeOfInput reads nothing from a row without shape fields', () => {
    expect(shapeOfInput({ part: 'top' }, 'top', { size: sc4c.size, row: { topMm: 640, bottomMm: 640, heightMm: 30 } })).toEqual({ shape: {}, dropped: [] });
  });
});

describe('OC-27 §5.0g (sc-4d): joints in measure', () => {
  const sc4d = { ...sc4c, joints: true };
  const joints = [{ a: 'pedestal', b: 'top', rel: 'mounted_on', face: 'bottom' }, { a: 'plinth', b: 'pedestal', rel: 'flush_with', face: 'front' }, { a: 'lamp', b: 'top', rel: 'mounted_on', face: 'top' }];

  it('sc-4c ignores joints (its table and answer are unchanged); sc-4d keeps the ones that read, drops the others with a line, and says how many', () => {
    expect(parseMeasureInput(sehpa({ joints }), sc4c)).toEqual(parseMeasureInput(sehpa(), sc4c));
    const read = parseMeasureInput(sehpa({ joints }), sc4d);
    expect(read.table!.joints).toEqual([{ a: 'pedestal', b: 'top', relation: 'mounted_on', face: 'bottom' }, { a: 'plinth', b: 'pedestal', relation: 'flush_with', face: 'front' }]);
    expect(read.text).toContain('Joints (2): every build is checked against them.');
    expect(read.text).toContain(MEASURE_SC4D_TEXT.jointsDropped([JOINT_DROPPED.name(3, 'lamp')]));
    // Without joints, an sc-4d table is sc-4c's; its answer asks for them once.
    const none = parseMeasureInput(sehpa(), sc4d);
    expect(none.table).toEqual(parseMeasureInput(sehpa(), sc4c).table);
    expect(none.text).toBe(`${parseMeasureInput(sehpa(), sc4c).text}${MEASURE_SC4D_TEXT.none}`);
  });

  it('an update keeps the last joints unless it gives new ones; joints survive a reload and reach the reviewer\'s table', () => {
    const first = parseMeasureInput(sehpa({ joints }), sc4d).table!;
    const kept = parseMeasureInput({ update: true, parts: [{ ...sehpa().parts[0], height_mm: 31 }] }, { ...sc4d, previous: first }).table!;
    expect(kept.joints).toEqual(first.joints);
    const replacing = parseMeasureInput({ update: true, joints: [joints[1]] }, { ...sc4d, previous: first });
    expect(replacing.table!.joints).toEqual([{ a: 'plinth', b: 'pedestal', relation: 'flush_with', face: 'front' }]);
    expect(replacing.text.startsWith('Update merged (joints); the whole table was checked again.')).toBe(true);
    // An update whose joints all fail to read keeps the last list (and says why each was left out).
    const typo = parseMeasureInput({ update: true, joints: [{ a: 'pedestl', b: 'top', rel: 'mounted_on', face: 'bottom' }] }, { ...sc4d, previous: first });
    expect(typo.table!.joints).toEqual(first.joints);
    expect(typo.text).toContain(JOINT_DROPPED.name(1, 'pedestl'));
    const back = gateStateOf(JSON.parse(JSON.stringify({ ...emptyGates(), table: first }))).table!;
    expect(back.joints).toEqual(first.joints);
    expect(tableText(first)).toContain('- joint: pedestal mounted_on top (bottom)');
    // A refused table keeps its joints in the draft an update merges into.
    const refused = parseMeasureInput(sehpa({ joints, thickness: [] }), sc4d);
    expect(refused.table).toBeNull();
    expect(refused.draft!.joints).toHaveLength(2);
  });
});

describe('OC-27 D (§5.0h, sc-4e): marks in measure and the front camera', () => {
  const sc4d = { ...sc4c, photos: MARK_PHOTOS, joints: true };
  const views = photoFrameViewsOf({ slots: MARK_SLOTS, frames: MARK_PHOTOS }, [0, 1, 2]);
  const sc4e = { ...sc4d, marks: { views } };
  const { marks } = tableMarks({ W: 640, D: 640, H: 630 });

  it('sc-4d ignores marks; sc-4e keeps them, solves the front camera from them and says so; without marks it asks once', () => {
    expect(parseMeasureInput(sehpa({ marks }), sc4d)).toEqual(parseMeasureInput(sehpa(), sc4d));
    const read = parseMeasureInput(sehpa({ marks }), sc4e);
    expect(read.table!.marks).toHaveLength(8);
    const camera = read.table!.camera!;
    expect(camera.photo).toBe(0);
    expect(read.text).toContain(MEASURE_SC4E_TEXT.fitted(0, camera.marks, camera.rmsMm));
    const none = parseMeasureInput(sehpa(), sc4e);
    expect(none.table).toEqual(parseMeasureInput(sehpa(), sc4d).table);
    expect(none.text).toBe(`${parseMeasureInput(sehpa(), sc4d).text}${MEASURE_SC4E_TEXT.none}`);
    // The same input reads the same (measure is answered twice a turn).
    expect(parseMeasureInput(sehpa({ marks }), sc4e)).toEqual(read);
  });

  it('marks that cannot fit the front camera leave no camera and a line why; unreadable marks are dropped with a line', () => {
    const noFront = marks.map((mark) => ({ ...mark, at: (mark.at as number[][]).filter(([photo]) => photo !== 0) }));
    const read = parseMeasureInput(sehpa({ marks: [...noFront, { point: 'x', at: [[7, 1, 1]] }] }), sc4e);
    expect(read.table!.camera).toBeUndefined();
    expect(read.text).toContain(MEASURE_SC4E_TEXT.notFitted('no mark is in the front photo (photo 0)'));
    expect(read.text).toContain(MEASURE_SC4E_TEXT.marksDropped([MARKS_DROPPED.outside('x', 7), MARKS_DROPPED.shape(9)]));
  });

  it('an update keeps the marks and camera unless it gives new marks; both survive a reload; the reviewer\'s table text is unchanged', () => {
    const first = parseMeasureInput(sehpa({ marks }), sc4e).table!;
    const kept = parseMeasureInput({ update: true, parts: [{ ...sehpa().parts[0], height_mm: 31 }] }, { ...sc4e, previous: first }).table!;
    expect(kept.marks).toEqual(first.marks);
    expect(kept.camera).toEqual(first.camera);
    const replaced = parseMeasureInput({ update: true, marks: marks.slice(0, 2) }, { ...sc4e, previous: first });
    expect(replaced.table!.marks).toHaveLength(2);
    expect(replaced.table!.camera).toBeUndefined();
    expect(replaced.text.startsWith('Update merged (marks); the whole table was checked again.')).toBe(true);
    const back = gateStateOf(JSON.parse(JSON.stringify({ ...emptyGates(), table: first, overlaid: 3 })));
    expect(back.table!.marks).toEqual(first.marks);
    expect(back.table!.camera).toEqual(first.camera);
    expect(back.overlaid).toBe(3);
    const { marks: _m, camera: _c, ...plain } = first;
    expect(tableText(first)).toBe(tableText(plain as MeasureTable));
  });
});

describe('OC-40: the added photo views and the camera fit', () => {
  it('a side said to be the left or the right one is fitted as a side; the other new views are evidence only', () => {
    const slots = ['FRONT', 'SIDE_LEFT', 'SIDE_RIGHT', 'SIDE', 'BACK_DIAGONAL_LEFT', 'BACK_DIAGONAL_RIGHT', 'TOP', 'BOTTOM', 'CLOSEUP', null];
    const views = photoFrameViewsOf({ slots, frames: slots.map(() => ({ width: 960, height: 1280 })) }, slots.map((_slot, index) => index));
    expect(views.map(({ photo, slot }) => [photo, slot])).toEqual([[0, 'FRONT'], [1, 'SIDE'], [2, 'SIDE'], [3, 'SIDE']]);
  });
});
