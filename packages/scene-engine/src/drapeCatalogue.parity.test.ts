/**
 * 66-E E7a: engine parity with the catalogue's canonical drape data (read-only copies in `__fixtures__/`, see `drape-catalogue.source.md`):
 * the rules table, the guard matrix, the explicit-size matrix and the fit matrix. A disagreement is never bent into a test: it is fixed
 * in the engine or kept as `it.fails` with the reason.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DRAPE_TOLERANCE,
  DRAPE_UNDERSIZE_MAX,
  DRAPE_RULES_BY_VERSION,
  DRAPE_PENDING_LEAVES_BY_VERSION,
  drapeDescribesBounds,
  drapeRuleFor,
  supportDimsOf,
  type DrapeMeta,
} from './drape';
import { beddingStateOf, headOffsetOf } from './beddingState';
import { beddingFitMode, pickBedding, pickFittingMember } from './bedding';
import type { ProductDims } from './validation';
import drapeV1 from './__fixtures__/drape-v1.json';
import guestMatrix from './__fixtures__/drape-guard-matrix-24b2.json';
import explicitMatrix from './__fixtures__/explicit-size-matrix-24b2.json';

// The 1.7 MB fit matrix is read at runtime (no JSON type inference over it).
const fitMatrix = JSON.parse(readFileSync(new URL('./__fixtures__/fit-matrix-24b2.json', import.meta.url), 'utf8')) as FitRow[];

interface Hostrow { d: number; h: number; id: string; seat: number; seatFraction: number; seatSource: string; softHostGuests: string[]; w: number }
interface MemberRow {
  assetId: string; member: string; w: number; l: number; outerH?: number;
  drape?: { down: number; foot: number; side: number }; drapeVersion?: number;
  fold?: { h: number; l: number; w: number }; ref?: { l: number; w: number };
}
interface FitRow {
  bed: string; leaf: string; mode: 'match' | 'fitDown'; current: string; host: Hostrow; members: MemberRow[];
  expectedPick: string | null; expectedState: 'draped' | 'folded' | null; expectedWhenCurrentIsSmallest: string | null; branch?: string;
}
interface ExplicitRow extends MemberRow { bed: string; leaf: string; host: Hostrow; expectedState: 'draped' | 'folded' | null; realSize: { l: number; w: number } }
interface GuardRow {
  name: string; leaf: string; expect: string[];
  bounds: { depth: number; height: number; width: number };
  drape: { down: number; foot: number; refL: number; refW: number; side: number; version: number };
}

const hostDims = (h: Hostrow): ProductDims => ({
  productId: h.id, width: h.w, depth: h.d, height: h.h, anchorType: 'FLOOR', categorySlug: 'yatak',
  softHostGuests: h.softHostGuests, softHostSeatFraction: h.seatFraction,
});
const memberDims = (leaf: string, m: MemberRow): ProductDims => ({
  productId: m.assetId, width: m.w, depth: m.l, height: m.outerH ?? 0.15, anchorType: 'SURFACE', categorySlug: leaf,
  ...(m.drape && m.ref ? { drape: { version: m.drapeVersion ?? 4, side: m.drape.side, foot: m.drape.foot, down: m.drape.down, refW: m.ref.w, refL: m.ref.l } satisfies DrapeMeta } : {}),
  ...(m.fold ? { fold: { width: m.fold.w, depth: m.fold.l, height: m.fold.h } } : {}),
});

describe('E7a drape rules table equals rules["4"] of the real drape-v1.json', () => {
  const table = drapeV1.rules['4'];
  it('has exactly version 4, the toleranceM of the engine and the two accepted leaves; the bedspread is pending', () => {
    expect(drapeV1.version).toBe(4);
    expect(Object.keys(drapeV1.rules)).toEqual(['4']);
    expect(Object.keys(DRAPE_RULES_BY_VERSION)).toEqual(['4']);
    expect(table.toleranceM).toBe(DRAPE_TOLERANCE);
    expect(Object.keys(table.leaves).sort()).toEqual(Object.keys(DRAPE_RULES_BY_VERSION[4]!).sort());
    expect(Object.keys(table.headOffsetM).sort()).toEqual(Object.keys(table.leaves).sort());
    expect(DRAPE_PENDING_LEAVES_BY_VERSION[4]).toEqual(['yatak-ortusu']);
    expect(Object.keys(table.leaves)).not.toContain('yatak-ortusu');
  });
  for (const leaf of ['yorgan-nevresim', 'carsaf'] as const) {
    it(`${leaf}: head offset, support margins, overhang and height-above-rest equal the file's row`, () => {
      const row = table.leaves[leaf];
      const rule = DRAPE_RULES_BY_VERSION[4]![leaf]!;
      expect(rule.headOffsetM).toBe(table.headOffsetM[leaf]);
      expect(rule.supportMarginW).toBe(row.supportMarginM.w);
      expect(rule.supportMarginL).toBe(row.supportMarginM.l);
      expect(rule.heightAboveRest).toEqual({ min: row.heightAboveRestM.min, max: row.heightAboveRestM.max });
      // zeroOverhang is the engine's encoding of side = foot = [0, 0]; the file's side/foot ranges ([0, 0.35] for the duvet) are the DB CHECK range.
      expect(rule.zeroOverhang).toBe(row.sideM.max === 0 && row.footM.max === 0);
      expect(row.sideM.min).toBe(0);
      expect(row.footM.min).toBe(0);
    });
  }
  it('every one of the 96 assets (48 duvets, 48 fitted sheets) describes its outer bounds', () => {
    const assets = Object.entries(drapeV1.assets) as [string, { leaf: string; drape: { down: number; foot: number; side: number }; ref: { l: number; w: number }; outer: { h: number; l: number; w: number }; support: { l: number; w: number } }][];
    expect(assets).toHaveLength(96);
    const tally: Record<string, number> = {};
    for (const [id, a] of assets) {
      tally[a.leaf] = (tally[a.leaf] ?? 0) + 1;
      const rule = drapeRuleFor(4, a.leaf)!;
      const meta: DrapeMeta = { version: 4, side: a.drape.side, foot: a.drape.foot, down: a.drape.down, refW: a.ref.w, refL: a.ref.l };
      expect(drapeDescribesBounds(rule, { width: a.outer.w, depth: a.outer.l, height: a.outer.h }, meta), id).toBe(true);
    }
    expect(tally).toEqual({ 'yorgan-nevresim': 48, carsaf: 48 });
  });
});

describe('E7a drape guard matrix (34 rows)', () => {
  const rows = guestMatrix as GuardRow[];
  const ruleOf = (r: GuardRow) => drapeRuleFor(r.drape.version, r.leaf);
  const accepted = rows.filter((r) => r.expect.length === 0);
  const rejected = rows.filter((r) => r.expect.length > 0);
  it('covers 34 rows', () => expect(rows).toHaveLength(34));

  for (const r of accepted)
    it(`accepts ${r.name}`, () => {
      const rule = ruleOf(r);
      expect(rule, 'rule row exists').not.toBeNull();
      const { side, foot, down, refW, refL, version } = r.drape;
      expect(drapeDescribesBounds(rule!, r.bounds, { version, side, foot, down, refW, refL })).toBe(true);
    });

  // Rejections whose stated rule the engine enforces: the engine says no, and relaxing only that rule makes it say yes (so the stated rule is the cause).
  for (const r of rejected) {
    const reasons = r.expect;
    const failClosed = reasons[0] === 'unknown_version' || reasons[0] === 'no_leaf_rule';
    const { side, foot, down, refW, refL, version } = r.drape;
    const meta: DrapeMeta = { version, side, foot, down, refW, refL };
    if (failClosed) {
      it(`rejects ${r.name} (${reasons[0]}): no accepted rule row, so the product stays flat`, () => {
        expect(ruleOf(r)).toBeNull();
      });
      continue;
    }
    // side/foot over 0.35 and down > 0.6 are not engine checks: see the dedicated block below.
    it(`rejects ${r.name} (${reasons.join('+')})`, () => {
      const rule = ruleOf(r)!;
      expect(rule).not.toBeNull();
      expect(drapeDescribesBounds(rule, r.bounds, meta)).toBe(false);
      if (reasons.length !== 1) return;
      const reason = reasons[0];
      const rowRule = drapeV1.rules['4'].leaves[r.leaf as 'carsaf'];
      const m = rowRule.supportMarginM;
      const head = drapeV1.rules['4'].headOffsetM[r.leaf as 'carsaf'];
      if (reason === 'width') expect(drapeDescribesBounds(rule, { ...r.bounds, width: 2 * side + refW + m.w }, meta)).toBe(true);
      else if (reason === 'depth') expect(drapeDescribesBounds(rule, { ...r.bounds, depth: foot + refL + m.l - head }, meta)).toBe(true);
      else if (reason === 'height_above_rest') expect(drapeDescribesBounds(rule, { ...r.bounds, height: down + (rowRule.heightAboveRestM.min + rowRule.heightAboveRestM.max) / 2 }, meta)).toBe(true);
      else if (reason === 'side' || reason === 'foot') {
        // Only the zero-overhang sheet is judged on side/foot by the engine; relax by zeroing the overhang and re-deriving the matching bound.
        const z = { ...meta, side: 0, foot: 0 };
        expect(drapeDescribesBounds(rule, { ...r.bounds, width: refW + m.w, depth: refL + m.l - head }, z)).toBe(true);
      }
    });
  }
});

describe('E7a engine facts', () => {
  const duvetRef = (drapeV1.assets as Record<string, { leaf: string; drape: { foot: number; side: number }; outer: { l: number; w: number }; support: { l: number; w: number } }>);
  it('the support footprint is outer - overhang (supportDimsOf) and within the metadata tolerance of the catalogue support size', () => {
    for (const [id, a] of Object.entries(duvetRef)) {
      const s = supportDimsOf({ width: a.outer.w, depth: a.outer.l, drape: { version: 4, side: a.drape.side, foot: a.drape.foot, down: 0.1, refW: 1, refL: 2 } });
      expect(s.depth, id).toBeCloseTo(a.outer.l - a.drape.foot, 9);
      expect(Math.abs(s.depth - a.support.l), `${id} depth`).toBeLessThanOrEqual(DRAPE_TOLERANCE + 1e-9);
      expect(Math.abs(s.width - a.support.w), `${id} width`).toBeLessThanOrEqual(DRAPE_TOLERANCE + 1e-9);
    }
  });
  it('the head offset comes from the rule: 0.55 for the duvet, 0 for the sheet and for a leaf without a row', () => {
    const base = { version: 4, side: 0, foot: 0, down: 0.1, refW: 1, refL: 2 };
    expect(headOffsetOf({ categorySlug: 'yorgan-nevresim', drape: base })).toBe(0.55);
    expect(headOffsetOf({ categorySlug: 'carsaf', drape: base })).toBe(0);
    expect(headOffsetOf({ categorySlug: 'yatak-ortusu', drape: base })).toBe(0);
  });
  it('fails closed: the bedspread, version 3, version 99, 0 and a leaf without a row have no rule', () => {
    expect(drapeRuleFor(4, 'yatak-ortusu')).toBeNull();
    expect(drapeRuleFor(3, 'yorgan-nevresim')).toBeNull();
    expect(drapeRuleFor(99, 'carsaf')).toBeNull();
    expect(drapeRuleFor(0, 'carsaf')).toBeNull();
    expect(drapeRuleFor(4, 'kanepe')).toBeNull();
  });
  it('the undersize bound is the catalogue 0.12', () => expect(DRAPE_UNDERSIZE_MAX).toBe(0.12));
});

describe('E7a explicit-size matrix (48 rows): beddingStateOf / pickBedding', () => {
  const rows = explicitMatrix as ExplicitRow[];
  it('has 48 rows covering draped, folded and refused', () => {
    expect(rows).toHaveLength(48);
    expect(new Set(rows.map((r) => r.expectedState))).toEqual(new Set(['draped', 'folded', null]));
  });
  it('a fitted sheet of the wrong size is refused with no fold fallback', () => {
    const sheets = rows.filter((r) => r.leaf === 'carsaf');
    expect(sheets.length).toBeGreaterThan(0);
    for (const r of sheets) expect(memberDims(r.leaf, r).fold).toBeUndefined();
    expect(sheets.filter((r) => r.expectedState === 'folded')).toHaveLength(0);
  });
  for (const [i, r] of rows.entries())
    it(`#${i} ${r.leaf} ${r.member} on ${r.bed}: ${r.expectedState ?? 'refused'}`, () => {
      const host = hostDims(r.host);
      const member = memberDims(r.leaf, r);
      expect(beddingStateOf(host, member)).toBe(r.expectedState);
      const pick = pickBedding([member], host, member, 'match');
      expect(pick?.state ?? null).toBe(r.expectedState);
      expect(pick === null).toBe(r.expectedState === null);
    });
});

describe('E7a fit matrix (1541 rows): pickBedding / pickFittingMember', () => {
  it('has 1541 rows', () => expect(fitMatrix).toHaveLength(1541));
  it('each leaf uses the pick mode of the file', () => {
    for (const leaf of new Set(fitMatrix.map((r) => r.leaf))) expect(beddingFitMode(leaf), leaf).toBe(fitMatrix.find((r) => r.leaf === leaf)!.mode);
  });
  it('picks the expected member and state on every row', () => {
    const failures: string[] = [];
    for (const [i, r] of fitMatrix.entries()) {
      const host = hostDims(r.host);
      const members = r.members.map((m) => memberDims(r.leaf, m));
      const cur = members.find((m) => r.members.find((x) => x.assetId === m.productId)!.member === r.current)!;
      const pick = pickBedding(members, host, cur, r.mode);
      const got = pick ? r.members.find((x) => x.assetId === pick.member.productId)!.member : null;
      const state = pick?.state ?? null;
      if (got !== r.expectedPick || state !== r.expectedState) failures.push(`#${i} ${r.leaf} ${r.bed} current ${r.current}: engine ${got}/${state}, catalogue ${r.expectedPick}/${r.expectedState}`);
      expect(pickFittingMember(members, host, cur, r.mode)?.productId ?? null).toBe(pick?.member.productId ?? null);
    }
    expect(failures).toEqual([]);
  });
  it('a fitDown family with the smallest member as current picks expectedWhenCurrentIsSmallest', () => {
    const failures: string[] = [];
    for (const [i, r] of fitMatrix.entries()) {
      if (r.expectedWhenCurrentIsSmallest === null) continue;
      const host = hostDims(r.host);
      const members = r.members.map((m) => memberDims(r.leaf, m));
      const smallest = members.reduce((a, b) => (a.width * a.depth <= b.width * b.depth ? a : b));
      const pick = pickBedding(members, host, smallest, r.mode);
      const got = pick ? r.members.find((x) => x.assetId === pick.member.productId)!.member : null;
      if (got !== r.expectedWhenCurrentIsSmallest) failures.push(`#${i} ${r.leaf} ${r.bed}: engine ${got}, catalogue ${r.expectedWhenCurrentIsSmallest}`);
    }
    expect(failures).toEqual([]);
  });
  it('the branch rows land in their branch (draped wins, chosen folded, largest folded)', () => {
    const states = Object.fromEntries(fitMatrix.filter((r) => r.branch).map((r) => [r.branch!, r.expectedState]));
    expect(states).toEqual({ 'draped-wins': 'draped', 'chosen-folded': 'folded', 'largest-folded': 'folded' });
  });
});
