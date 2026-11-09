import { describe, expect, it } from 'vitest';
import type { CapturedEdit } from '@keyif/scene-schema';
import { kitchenFromScan } from './index';
import type { KitchenFromScanInput, KitchenFromScanResult } from './types';
import { expectCleanKitchen } from './expectClean.testkit';
import { lineCatalog } from './kitchenFromScan.testkit';
import { OWNER_LABELS, ownerRoom } from './ownerRoomBd1f.fixture';

const room = ownerRoom();
const input: KitchenFromScanInput = { room, catalog: lineCatalog(), labels: OWNER_LABELS };
const result = kitchenFromScan(input);
const box = (id: string, r: KitchenFromScanResult = result) => r.report.boxes.find((b) => b.objectId === id)!;
const modulesOf = (id: string, r: KitchenFromScanResult = result) =>
  box(id, r).moduleIds.map((m) => {
    const item = r.items.find((i) => i.id === m)!;
    return `${item.productId.replace('tpl-', '')}:${item.config!.width}`;
  });

describe('owner room 01a1bd1f (real scan, owner labels of 2026-11-09)', () => {
  it('is a clean kitchen: no CV3 BLOCK, poses final, configs valid', () => {
    expect(result.reason).toBeUndefined();
    expectCleanKitchen(room, input, result);
    expect(result.validation.cv3Blocks).toEqual([]);
    expect(result.validation.otherBlocks).toEqual([]);
  });

  it('builds 4 runs: BASE south and west linked at the corner, WALL south and west implicit', () => {
    const byId = new Map(result.kitchenRuns.map((r) => [r.id, r]));
    expect([...byId.keys()]).toEqual(['kit-w6-base', 'kit-w6-wall', 'kit-w7-base', 'kit-w7-wall']);
    expect(byId.get('kit-w6-base')).toMatchObject({ kind: 'BASE', wall: { wallId: 'w6' }, fixedEnd: 'END', inset: 0, corners: { end: 'kit-w7-base' } });
    expect(byId.get('kit-w7-base')).toMatchObject({ kind: 'BASE', wall: { wallId: 'w7' }, fixedEnd: 'START', inset: 0, corners: { start: 'kit-w6-base' } });
    expect(byId.get('kit-w6-wall')).toMatchObject({ kind: 'WALL', fixedEnd: 'END' });
    expect(byId.get('kit-w6-wall')!.inset).toBeGreaterThan(0.35);
    expect(byId.get('kit-w6-wall')!.corners).toBeUndefined();
    expect(byId.get('kit-w7-wall')).toMatchObject({ kind: 'WALL', fixedEnd: 'START', inset: 0 });
    expect(byId.get('kit-w7-wall')!.corners).toBeUndefined();
    const members = Object.fromEntries(result.report.runs.map((r) => [r.id, r.members]));
    expect(members).toEqual({ 'kit-w6-base': 5, 'kit-w6-wall': 4, 'kit-w7-base': 6, 'kit-w7-wall': 2 });
    expect(result.items).toHaveLength(17);
  });

  it('chooses grey-light fronts, the first visible worktop and flags it', () => {
    expect(result.report.finishes).toMatchObject({ frontFinish: 'grey-light', carcass: 'white', handle: 'bar-steel', worktop: 'white-stone' });
    expect(result.report.finishes.notes).toContain('WORKTOP_DEFAULTED');
    for (const run of result.kitchenRuns.filter((r) => r.kind === 'BASE'))
      expect(run).toMatchObject({ plinth: { height: 0.1, recess: 0.05, finish: 'grey-light' }, worktop: { finish: 'white-stone' } });
    // Every module that offers a front finish carries it (the end panel offers the carcass only).
    expect(new Set(result.items.map((i) => i.config!.frontFinish).filter(Boolean))).toEqual(new Set(['grey-light']));
    expect(result.items.filter((i) => i.config!.frontFinish === undefined).map((i) => i.productId)).toEqual(['tpl-yan-panel']);
  });

  it('reports every box as the owner described it', () => {
    expect(box('995bb992')).toMatchObject({ status: 'matched', runId: 'kit-w6-base', hidden: true });
    expect(modulesOf('995bb992')).toEqual(['alt-dolap:0.8', 'alt-dolap:0.5']);
    expect(box('f0e88667')).toMatchObject({ status: 'partial', hidden: false });
    expect(box('f0e88667').reasons).toEqual(expect.arrayContaining(['OVEN_TYPE_ASSUMED', 'SLOT_PENDING', 'HEIGHT_CLAMPED']));
    expect(modulesOf('f0e88667')).toEqual(['firin-alti:0.6']);
    expect(box('09f4abf0')).toMatchObject({ status: 'partial', hidden: true });
    expect(box('09f4abf0').reasons).toContain('DRAWER_CONVENTION');
    expect(modulesOf('09f4abf0')).toEqual(['cekmeceli-alt:0.8', 'alt-dolap:0.5']);
    expect(box('58c8a757')).toMatchObject({ status: 'partial', hidden: true });
    expect(box('58c8a757').reasons).toContain('SINK_INFERRED');
    expect(modulesOf('58c8a757')).toEqual(['evye-alti:0.6', 'alt-dolgu:0.04']);
    expect(box('ecf05882')).toMatchObject({ status: 'matched', hidden: false });
    expect(box('ecf05882').reasons).toContain('SLOT_PENDING');
    expect(modulesOf('ecf05882')).toEqual(['bulasik-makinesi-kapagi:0.6']);
    expect(box('73262603')).toMatchObject({ status: 'matched', hidden: true });
    expect(modulesOf('73262603')).toEqual(['alt-dolap:0.4']);
    expect(box('802ed723')).toMatchObject({ status: 'partial', hidden: false });
    expect(box('802ed723').reasons).toEqual(expect.arrayContaining(['WIDTH_EXCEEDS_TEMPLATE', 'SLOT_PENDING']));
    expect(modulesOf('802ed723')).toEqual(['buzdolabi-boy:0.6', 'yan-panel:0.018']);
    expect(box('802ed723').errCm.widthSpan).toBeCloseTo(-17.8, 1);
    const [fridge, panel] = box('802ed723').moduleIds.map((m) => result.items.find((i) => i.id === m)!);
    expect(panel!.config!.height).toBe(fridge!.config!.height);
    expect(box('09e17de1')).toMatchObject({ status: 'partial', hidden: true });
    expect(box('09e17de1').reasons).toContain('WALL_BOTTOM_FIXED');
    expect(box('09e17de1').errCm.wallBottom).toBeCloseTo(-26.3, 1);
    // The 2.4 m scanned wall box is split around the range hood (1.29..2.16 m): 0.85 m before it, 0.62 m after it.
    expect(modulesOf('09e17de1')).toEqual(['ust-dolap:0.45', 'ust-dolap:0.4', 'ust-dolap:0.5', 'ust-dolgu:0.12']);
    expect(box('e98c442e')).toMatchObject({ status: 'partial', hidden: true });
    expect(modulesOf('e98c442e')).toEqual(['ust-dolap:0.6', 'ust-dolgu:0.11']);
    expect(result.items.filter((i) => i.config!.height === 0.9 && i.productId === 'tpl-ust-dolap')).toHaveLength(4);
  });

  it('keeps the non-kitchen and unmatched boxes visible with their reasons', () => {
    // The two hood boxes are one hood: the first is the one over the oven, the second a shifted duplicate (reported as such).
    expect(box('37ccc975')).toMatchObject({ status: 'unmatched', reasons: ['NO_TEMPLATE'], hidden: false });
    expect(box('64f101c1')).toMatchObject({ status: 'unmatched', reasons: ['NO_TEMPLATE', 'DUPLICATE_HOOD'], hidden: false });
    expect(box('f9e351dd')).toMatchObject({ status: 'unmatched', reasons: ['ISLAND_NOT_IN_V1'], hidden: false });
    expect(box('aad23b5f')).toMatchObject({ status: 'unmatched', hidden: false });
    expect(box('aad23b5f').reasons).toEqual(expect.arrayContaining(['TOO_SHALLOW', 'OFF_WALL_END']));
    for (const id of ['a5162ba4', '852aa2f6']) expect(box(id)).toMatchObject({ status: 'unmatched', reasons: ['NOT_KITCHEN'], hidden: false });
    // The bookcase and the rest of the living room are not kitchen classes: not in the report at all.
    expect(result.report.boxes.find((b) => b.objectId === '5ef713ba')).toBeUndefined();
    expect(result.report.summary).toMatchObject({ matched: 3, partial: 6, unmatched: 6 });
  });

  it('hides exactly the consumed boxes whose slot is filled; oven, dishwasher and fridge stay visible', () => {
    const hidden = result.capturedEdits.filter((e) => e.hidden).map((e) => e.capturedId).sort();
    expect(hidden).toEqual(['09e17de1', '09f4abf0', '58c8a757', '73262603', '995bb992', 'e98c442e']);
    for (const id of ['f0e88667', 'ecf05882', '802ed723', 'f9e351dd', 'aad23b5f']) expect(result.capturedEdits.find((e) => e.capturedId === id)).toBeUndefined();
  });

  it('leaves the range hood span free in the back-wall wall band (the shifted duplicate carves no second gap)', () => {
    const hood = room.capturedObjects.find((b) => b.id === '37ccc975')!;
    const [h0, h1] = [hood.position.x - hood.width / 2, hood.position.x + hood.width / 2];
    const spans = result.items
      .filter((i) => i.runId === 'kit-w6-wall')
      .map((i) => [i.position.x - i.config!.width / 2, i.position.x + i.config!.width / 2] as const)
      .sort((a, b) => a[0] - b[0]);
    expect(spans).toHaveLength(4);
    for (const [a, b] of spans) expect(b <= h0 + 1e-6 || a >= h1 - 1e-6, `module ${a}..${b} overlaps the hood ${h0}..${h1}`).toBe(true);
    // Modules on both sides of the hood; the second hood box (x 2.08..3.00) has wall cabinets in front of it: no second gap.
    expect(spans.filter(([, b]) => b <= h0 + 1e-6)).toHaveLength(2);
    expect(spans.filter(([a]) => a >= h1 - 1e-6)).toHaveLength(2);
    expect(box('09e17de1').reasons).toContain('HOOD_GAP');
    expect(result.validation.warnings.filter((w) => w.code === 'RUN_GAP').map((w) => w.details?.runId)).toEqual(['kit-w6-wall']);
  });

  it('accepts the visible slot boxes: they overlap their modules as warnings only (implementation note 2)', () => {
    const codes = new Set(result.validation.warnings.map((w) => w.code));
    expect(codes.has('CAPTURED_OVERLAP')).toBe(true);
    expect(result.validation.cv3Blocks).toEqual([]);
    expect(result.validation.otherBlocks).toEqual([]);
  });

  it('merges existing capture edits and never overrides a replacement', () => {
    const existing: CapturedEdit[] = [
      { capturedId: '995bb992', colorHex: '#aabbcc', move: { dx: 0.1, dz: 0, dRotationY: 0 } },
      { capturedId: '09f4abf0', replacedByItemId: 'someone-elses-item' },
      { capturedId: '4412e34e', hidden: true },
    ];
    const merged = kitchenFromScan({ ...input, existing: { capturedEdits: existing } });
    expect(merged.capturedEdits.find((e) => e.capturedId === '995bb992')).toEqual({
      capturedId: '995bb992', colorHex: '#aabbcc', move: { dx: 0.1, dz: 0, dRotationY: 0 }, hidden: true,
    });
    expect(merged.capturedEdits.find((e) => e.capturedId === '09f4abf0')).toEqual({ capturedId: '09f4abf0', replacedByItemId: 'someone-elses-item' });
    expect(merged.capturedEdits.find((e) => e.capturedId === '4412e34e')).toEqual({ capturedId: '4412e34e', hidden: true });
    expect(merged.capturedEdits.map((e) => e.capturedId).slice(0, 3)).toEqual(['995bb992', '09f4abf0', '4412e34e']);
    expect(new Set(merged.capturedEdits.map((e) => e.capturedId)).size).toBe(merged.capturedEdits.length);
  });

  it('finds the same four cabinets without owner labels (touching-joiner rule) and keeps the island and console out', () => {
    const unlabelled = kitchenFromScan({ room, catalog: input.catalog });
    expectCleanKitchen(room, { room, catalog: input.catalog }, unlabelled);
    for (const id of ['995bb992', '09f4abf0', '58c8a757', '73262603']) expect(box(id, unlabelled).status).not.toBe('unmatched');
    expect(box('f9e351dd', unlabelled)).toMatchObject({ status: 'unmatched', reasons: ['NOT_KITCHEN'] });
    expect(box('a5162ba4', unlabelled)).toMatchObject({ status: 'unmatched', reasons: ['NOT_KITCHEN'] });
    expect(box('852aa2f6', unlabelled)).toMatchObject({ status: 'unmatched', reasons: ['NOT_KITCHEN'] });
    expect(unlabelled.items.map((i) => [i.id, i.productId, i.runOffset, i.config])).toEqual(result.items.map((i) => [i.id, i.productId, i.runOffset, i.config]));
  });

  it('is deterministic and independent of the box order', () => {
    const again = kitchenFromScan({ ...input, boxes: [...room.capturedObjects].reverse() });
    expect(JSON.stringify(again)).toBe(JSON.stringify(result));
  });

  it('golden: runs, item configs and summary', () => {
    expect({
      kitchenRuns: result.kitchenRuns,
      items: result.items.map((i) => ({ id: i.id, productId: i.productId, runOffset: i.runOffset, config: i.config })),
      summary: result.report.summary,
    }).toMatchSnapshot();
  });
});
