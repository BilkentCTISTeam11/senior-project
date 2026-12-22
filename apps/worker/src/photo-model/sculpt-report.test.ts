/** OC-17 part B1: the same-material union's plan (spec §6.1) and what is read of forma's observation, on recorded shapes. */
import { describe, expect, it } from 'vitest';
import { PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS } from '@keyif/jobs/photo-model';
import { CLAY_TONES, clayEpilogue, cutTail, cutText, glbIsSelfContained, isPreviewPng, overlapNote, parseObservation, planUnion, unionEpilogue, type FormaContact } from './sculpt-report.js';

const parts = (volumes: Record<string, number>) => Object.entries(volumes).map(([name, volume]) => ({ name, volume }));
const hit = (a: string, b: string, kind = 'Intersecting'): FormaContact => ({ a, b, kind });

describe('planUnion', () => {
  // The sehpa of F0: four legs and four aprons of one walnut, a glass top; aprons run into the legs at the corners.
  const sehpa = parts({ top: 900, leg0: 50, leg1: 50, leg2: 50, leg3: 50, apron_f: 80, apron_b: 80, apron_l: 60, apron_r: 60, shelf: 400 });
  const material = new Map<string, string | null>([...sehpa.map((part) => [part.name, part.name === 'top' ? 'glass' : 'walnut'] as [string, string])]);
  const contacts = [hit('apron_f', 'leg0'), hit('apron_f', 'leg1'), hit('apron_b', 'leg2'), hit('apron_b', 'leg3'), hit('apron_l', 'leg0'), hit('apron_l', 'leg2'),
    hit('apron_r', 'leg1'), hit('apron_r', 'leg3'), hit('top', 'leg0'), hit('shelf', 'leg0', 'FlushContact')];

  it('joins every connected component of intersecting parts of one material under its largest part', () => {
    const { groups, dropped } = planUnion(sehpa, contacts, material);
    expect(dropped).toEqual([]);
    expect(groups).toEqual([{ keep: 'apron_b', material: 'walnut', members: ['apron_b', 'apron_f', 'apron_l', 'apron_r', 'leg0', 'leg1', 'leg2', 'leg3'] }]);
    expect(unionEpilogue(groups)).toBe('apron_b = apron_b | add(apron_f) | add(apron_l) | add(apron_r) | add(leg0) | add(leg1) | add(leg2) | add(leg3)\n'
      + 'del("apron_f")\ndel("apron_l")\ndel("apron_r")\ndel("leg0")\ndel("leg1")\ndel("leg2")\ndel("leg3")\n');
  });

  it('leaves alone: another material, a flush contact, a part without a material, a part forma did not report', () => {
    expect(planUnion(sehpa, [hit('top', 'leg0'), hit('shelf', 'leg0', 'FlushContact'), hit('leg0', 'ghost')], material).groups).toEqual([]);
    expect(planUnion(sehpa, [hit('leg0', 'leg1')], new Map([['leg0', 'walnut'], ['leg1', null]])).groups).toEqual([]);
  });

  it('never writes a name into the script that is not a plain identifier', () => {
    const odd = parts({ 'a | del("top")': 5, 'leg-1': 5, _tmp: 5, top: 9, 'x\ny': 5 });
    const all = new Map(odd.map((part) => [part.name, 'oak'] as [string, string]));
    expect(planUnion(odd, odd.map((part) => hit(part.name, 'top')), all)).toEqual({ groups: [], dropped: [] });
    expect(() => unionEpilogue([{ keep: 'top', members: ['top', 'a) | load("/etc/passwd"'], material: 'oak' }])).toThrow();
  });

  it('is the same plan whatever order forma lists the contacts in', () => {
    expect(planUnion(sehpa, [...contacts].reverse().map((contact) => hit(contact.b, contact.a, contact.kind)), material)).toEqual(planUnion(sehpa, contacts, material));
  });

  it('stays within the report\'s caps', () => {
    const many = parts(Object.fromEntries(Array.from({ length: 400 }, (_, index) => [`p${index}`, index + 1])));
    const pairs = Array.from({ length: 200 }, (_, index) => hit(`p${2 * index}`, `p${2 * index + 1}`));
    const { groups, dropped } = planUnion(many, pairs, new Map(many.map((part) => [part.name, 'm'] as [string, string])));
    expect(groups).toHaveLength(PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS / 2);
    // What did not fit is not forgotten: it is handed back for its overlap note.
    expect(dropped).toHaveLength(200 - PHOTO_MODEL_SCULPT_REPORT_MAX_PARTS / 2);
    expect(overlapNote(dropped[0]!)).toMatch(/^parts p\d+, p\d+ \(material m\) overlap; join them with add\(\) in your script$/);
    const long = overlapNote({ keep: 'a', members: Array.from({ length: 100 }, (_, index) => `part_number_${index}`), material: 'm' });
    expect(long.length).toBeLessThanOrEqual(400);
    expect(long.endsWith('... (material m) overlap; join them with add() in your script')).toBe(true);
  });
});

describe('parseObservation', () => {
  const part = { tris: 12, watertight: true, non_manifold_edges: 0, boundary_edges: 0, components: 1, volume: 5, bbox_min: [0, 0, 0], bbox_max: [1, 1, 1] };
  const text = (value: unknown) => Buffer.from(JSON.stringify(value));

  it('reads parts, contacts and findings; a two-part finding longer than a name loses its part', () => {
    const long = `${'a'.repeat(40)}<->${'b'.repeat(40)}`;
    const observation = parseObservation(text({ ok: true, parts: { top: part }, lint: { contacts: [{ a: 'top', b: 'leg', kind: 'Intersecting' }, { a: 1 }],
      findings: [{ code: 'NEAR_GAP', part: long, severity: 'warn' }, { code: 'bad\ncode', part: 'top', severity: 'warn' }, { code: 'DISJOINT', part: 'top', severity: 7 }] }, warnings: ['w', 3] }))!;
    expect(observation).toMatchObject({ ok: true, namesOk: true, contacts: [{ a: 'top', b: 'leg', kind: 'Intersecting' }], warnings: ['w'],
      findings: [{ code: 'NEAR_GAP', part: null, severity: 'warn' }, { code: 'DISJOINT', part: 'top', severity: 'unknown' }] });
    expect(observation.parts).toEqual([{ name: 'top', tris: 12, watertight: true, nonManifoldEdges: 0, boundaryEdges: 0, components: 1, volume: 5, bboxMin: [0, 0, 0], bboxMax: [1, 1, 1] }]);
  });

  it('refuses what is not an observation: other JSON, a number that is not finite or not a count, bytes that are not text', () => {
    expect(parseObservation(Buffer.from('OK [1ms]'))).toBeNull();
    expect(parseObservation(text({ parts: {} }))).toBeNull();
    expect(parseObservation(text({ ok: true, parts: { top: { ...part, tris: -1 } } }))).toBeNull();
    expect(parseObservation(text({ ok: true, parts: { top: { ...part, volume: 'big' } } }))).toBeNull();
    expect(parseObservation(Buffer.from('{"ok":true,"parts":{"top":{"volume":1e999}}}'))).toBeNull();
    expect(parseObservation(Buffer.from([0xff, 0x7b, 0x7d]))).toBeNull();
  });

  it('marks a name the report cannot carry', () => {
    expect(parseObservation(text({ ok: true, parts: { ['x'.repeat(65)]: part } }))).toMatchObject({ namesOk: false, parts: [] });
    expect(parseObservation(text({ ok: true, parts: { 'sandalye-ç': part } }))).toMatchObject({ namesOk: false });
  });
});

describe('text for the agent', () => {
  it('is cut without leaving half a character, and holds no control character', () => {
    expect(cutText(`ab😀`, 3)).toBe('ab�');
    expect(cutTail(`😀ab`, 3)).toBe('�ab');
    expect(cutText('a\u0000b\u001bc\nd', 99)).toBe('a b c\nd');
  });
});

describe('what may be stored', () => {
  it('a GLB is one file: no uri on a buffer or an image, one buffer at the most, no absurd count', () => {
    expect(glbIsSelfContained({ buffers: [{ byteLength: 8 }], accessors: [{ count: 36 }], images: [{ bufferView: 0 }] })).toBe(true);
    expect(glbIsSelfContained({})).toBe(true);
    for (const json of [{ buffers: [{ byteLength: 8, uri: 'a.bin' }] }, { buffers: [{ uri: 'data:application/octet-stream;base64,AAAA' }] }, { images: [{ uri: '../../etc/passwd' }] },
      { buffers: [{ byteLength: 1 }, { byteLength: 1 }] }, { accessors: [{ count: 10_000_001 }] }, { accessors: [{ count: -1 }] }, { accessors: [{ count: 1.5 }] }, { accessors: [{}] },
      { nodes: { length: 3 } }, { meshes: Array.from({ length: 100_001 }, () => ({})) }]) {
      expect(glbIsSelfContained(json as Record<string, unknown>)).toBe(false);
    }
  });

  it('a preview is a PNG of exactly the asked size', () => {
    const png = (width: number, height: number): Buffer => {
      const head = Buffer.alloc(40);
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(head);
      head.writeUInt32BE(13, 8); head.write('IHDR', 12, 'latin1'); head.writeUInt32BE(width, 16); head.writeUInt32BE(height, 20);
      return head;
    };
    expect(isPreviewPng(png(768, 768), 768)).toBe(true);
    for (const bytes of [png(768, 767), png(60_000, 60_000), png(0, 0), png(768, 768).subarray(0, 20), Buffer.from('GIF89a'), Buffer.concat([Buffer.from('x'), png(768, 768)])]) expect(isPreviewPng(bytes, 768)).toBe(false);
  });
});

describe('OC-27 step 2: the clay epilogue of a plan build\'s previews', () => {
  it('gives every identifier-named part its material\'s tone, one tone per material in name order; a part without a material takes the first', () => {
    const materials = new Map<string, string | null>([['shell', 'fabric'], ['roll_1', 'fabric'], ['front_post_left', 'wood'], ['seat', 'seat_fabric'], ['pin', null]]);
    const text = clayEpilogue(['shell', 'roll_1', 'front_post_left', 'seat', 'pin'], materials);
    // fabric, seat_fabric, wood -> clay_0, clay_1, clay_2.
    expect(text).toBe([
      'shell = shell | mat("clay_0", color=(0.8,0.77,0.72), roughness=0.9)',
      'roll_1 = roll_1 | mat("clay_0", color=(0.8,0.77,0.72), roughness=0.9)',
      'front_post_left = front_post_left | mat("clay_2", color=(0.78,0.66,0.56), roughness=0.9)',
      'seat = seat | mat("clay_1", color=(0.62,0.7,0.78), roughness=0.9)',
      'pin = pin | mat("clay_0", color=(0.8,0.77,0.72), roughness=0.9)',
      '',
    ].join('\n'));
  });

  it('never writes a name that is not an identifier into the script; nothing to recolour is empty; tones wrap after the last', () => {
    expect(clayEpilogue(['a b', '_tmp', '1x', 'x"); del("top'], new Map([['a b', 'oak']]))).toBe('');
    const many = Array.from({ length: CLAY_TONES.length + 1 }, (_v, i) => `p${i}`);
    const text = clayEpilogue(many, new Map(many.map((name, i) => [name, `m${String(i).padStart(2, '0')}`])));
    expect(text.split('\n')[CLAY_TONES.length]).toContain('mat("clay_0", color=(0.8,0.77,0.72)');
    for (const [r, g, b] of CLAY_TONES) expect(Math.min(r, g, b)).toBeGreaterThanOrEqual(0.55);
  });
});
