/**
 * M9-1e-A §2 — boxes to modules: the cursor walk along one run, the template choice per box and the placed items with
 * zero poses (the poses are derived once at the end by `applyRunPoses`). A pure function of the run plan, the context and
 * the repair state, so the corner limits and the repair passes simply run it again.
 */
import { CONFIG_MODULE_ANCHOR, type KitchenRun, type PlacedItem, type PlacedItemConfig } from '@keyif/scene-schema';
import { runPlinthHeightOf } from '../carcass/constants';
import { RUN_EPS } from '../runs/constants';
import type { WallSegment } from '../polygon';
import { decompose, steppedGridCm, widthGridCm, type Decomposition } from './decompose';
import type { GroupBox } from './group';
import { nearestStandard, offersFinish, round2, round3, snapToRange, type LineInfo, type Tpl } from './lineInfo';
import type { HoodGap } from './hoods';
import type { RunPlan } from './plan';
import type { KitchenScanFinishes, KitchenScanOptions, ReasonCode, SeedKey } from './types';

export interface Ctx {
  o: KitchenScanOptions;
  info: LineInfo;
  finishes: KitchenScanFinishes;
  /** Hood centres along each wall, from the wall start. */
  hoodAlong: ReadonlyMap<number, readonly number[]>;
  /** Range hood gaps per wall (along the wall, clearance included): the wall band leaves them free. */
  hoodGaps: ReadonlyMap<number, readonly HoodGap[]>;
  sinkBoxId?: string;
  sinkInferred: boolean;
  /** Room ceiling height (the wall run top clamp is the engine's job; kept for heights). */
  ceilingHeight: number;
}

export interface State {
  /** `${runId}|${start|end}` to the minimum offset of the nearest module from the vertex, from the engine's corners. */
  limits: Map<string, number>;
  /** Box id to the rank (0 = best) of the decomposition candidate in use; a repair pass that rejects it takes the next. */
  retry: Map<string, number>;
  /** Boxes removed by repair. */
  dropped: Map<string, ReasonCode>;
  /** `${runId}|${start|end}` corner links removed by repair. */
  unlinked: Set<string>;
}

export const emptyState = (): State => ({ limits: new Map(), retry: new Map(), dropped: new Map(), unlinked: new Set() });

type Opts = Record<string, string | number | boolean>;

export interface BuiltModule {
  itemId: string;
  seed: SeedKey;
  boxId: string;
  startT: number;
  width: number;
  height: number;
  depth: number;
  filler: boolean;
}

export interface BoxOutcome {
  box: GroupBox;
  /** Failed boxes have no modules and say why. */
  failed?: ReasonCode;
  /** Decomposition candidates the box had (a retry takes the next, at most `RETRY_CANDIDATES`). */
  candidates: number;
  /** Indexes into `RunBuild.modules`. */
  modules: number[];
  reasons: Set<ReasonCode>;
  /** Where the first module starts and where the box was scanned, in the run's t. */
  startT: number;
  scanA: number;
  scanB: number;
  sumM: number;
  /** Wall length left free for a range hood inside this box (not an error of the fit). */
  gapM: number;
}

export interface RunBuild {
  plan: RunPlan;
  run: KitchenRun;
  items: PlacedItem[];
  modules: BuiltModule[];
  outcomes: BoxOutcome[];
  fixed: 'START' | 'END';
  inset: number;
  /** Where the last module ends, in t. */
  endT: number;
  /** Free wall length beyond the last module at the free end. */
  slackM: number;
}

interface Bm {
  seed: SeedKey;
  w: number;
  h: number;
  filler: boolean;
  opts: Opts;
  /** Free wall length left for a range hood: no module, only advances the cursor. */
  skip?: true;
}

/** Narrowest wall piece worth decomposing beside a hood gap, in metres. */
const MIN_PIECE = 0.27;

/** Decomposition candidates per box (spec note 1): the repair pass tries them in rank order, then removes the box. */
export const RETRY_CANDIDATES = 3;

/** Modules whose door hinge alternates away from the nearest corner. */
const HINGED: ReadonlySet<SeedKey> = new Set<SeedKey>(['alt-dolap', 'evye-alti', 'boy-dolap', 'ust-dolap', 'ust-dolap-kisa']);

const ceil2 = (v: number) => Math.ceil(v * 100 - 1e-6) / 100;
const cmOf = (m: number) => Math.round(m * 100);

function configOf(t: Tpl, m: Bm, f: KitchenScanFinishes): PlacedItemConfig {
  return {
    templateRev: t.ref.templateRev,
    width: round3(m.w),
    height: round3(m.h),
    depth: t.payload.params.depth.min,
    options: m.opts,
    ...(offersFinish(t, 'frontFinish') ? { frontFinish: f.frontFinish } : {}),
    ...(offersFinish(t, 'handle') ? { handle: f.handle } : {}),
    ...(offersFinish(t, 'carcass') ? { carcass: f.carcass } : {}),
  };
}

export function assembleRun(plan: RunPlan, ctx: Ctx, st: State): RunBuild {
  const { o, info } = ctx;
  const seg: WallSegment = plan.seg;
  const L = seg.length;
  const fixedSide = plan.fixed === 'END' ? 'end' : 'start';
  const freeSide = fixedSide === 'end' ? 'start' : 'end';
  const linked = (side: 'start' | 'end') => plan.links[side] !== undefined && !st.unlinked.has(`${plan.id}|${side}`);
  const keptOriginal = plan.boxes.filter((b) => !st.dropped.has(b.box.id));
  // A fridge wider than its 0.60 m module that is followed by another module stands flush against that neighbour, with its
  // end panel on the open side towards the fixed end: the slack lies before it, never as a gap in the middle of the run.
  const fridgeTpl = info.tpl('buzdolabi-boy');
  const panelTpl = info.tpl('yan-panel');
  const fridgeW = fridgeTpl?.payload.params.width.min ?? 0.6;
  const panelW = panelTpl?.payload.params.width.min ?? 0.018;
  const flush = new Map<string, { panel: boolean }>();
  const byDistance = [...keptOriginal].sort((x, y) => (plan.fixed === 'START' ? x.a - y.a : y.b - x.b) || (x.box.id < y.box.id ? -1 : 1));
  const kept = keptOriginal.map((b) => {
    const i = byDistance.indexOf(b);
    if (b.role !== 'fridge' || i === byDistance.length - 1 || !fridgeTpl || Math.round((b.b - b.a) * 100) - cmOf(fridgeW) <= 2) return b;
    const extent = fridgeW + (panelTpl ? panelW : 0);
    flush.set(b.box.id, { panel: panelTpl !== undefined });
    return plan.fixed === 'START' ? { ...b, a: b.b - extent } : { ...b, b: b.a + extent };
  });
  const original = new Map(keptOriginal.map((b) => [b.box.id, b] as const));
  const limitFixed = st.limits.get(`${plan.id}|${fixedSide}`) ?? 0;
  const limitFree = st.limits.get(`${plan.id}|${freeSide}`) ?? 0;
  const sigma = plan.fixed === 'END' ? -1 : 1;

  let inset = 0;
  if (!linked(fixedSide) && kept.length) {
    const off = plan.fixed === 'START' ? Math.min(...kept.map((b) => b.a)) : L - Math.max(...kept.map((b) => b.b));
    inset = off < o.insetMin ? 0 : round2(off);
    if (limitFixed > inset) inset = ceil2(limitFixed);
  }
  const fixedAlong = sigma === 1 ? inset : L - inset;
  const tMax = L - inset - limitFree;
  const tOf = (b: GroupBox) => (sigma === 1 ? [b.a - fixedAlong, b.b - fixedAlong] : [fixedAlong - b.b, fixedAlong - b.a]) as [number, number];
  const ordered = [...kept].sort((x, y) => tOf(x)[0] - tOf(y)[0] || (x.box.id < y.box.id ? -1 : 1));

  const wallRun = plan.kind === 'WALL';
  const lineCarcass = info.line?.lineCarcass;
  const modules: BuiltModule[] = [];
  const outcomes: BoxOutcome[] = [];
  const mods: { m: Bm; boxId: string }[] = [];
  let cursor = linked(fixedSide) ? limitFixed : 0;
  let first = true;
  let drawerDone = false;

  const wallHeight = (b: GroupBox) => {
    const t = info.tpl(b.box.height < 0.45 ? 'ust-dolap-kisa' : 'ust-dolap');
    return t ? nearestStandard(t.payload.params.height, b.box.height) : 0.72;
  };
  const along = (t: number, w: number) => fixedAlong + sigma * (t + w / 2);
  const hinge = (t: number, w: number): Opts => (along(t, w) < L / 2 ? { hinge: 'R' } : { hinge: 'L' });
  const withHinge = (t: Tpl, base: Opts, start: number, w: number): Opts => (Object.hasOwn(t.payload.options, 'hinge') ? { ...base, ...hinge(start, w) } : base);

  for (const b of ordered) {
    const [tA, tB] = tOf(b);
    const [scanA, scanB] = tOf(original.get(b.box.id) ?? b);
    const outcome: BoxOutcome = { box: original.get(b.box.id) ?? b, modules: [], candidates: 1, reasons: new Set(), startT: tA, scanA, scanB, sumM: 0, gapM: 0 };
    outcomes.push(outcome);
    const fail = (reason: ReasonCode) => {
      outcome.failed = reason;
    };

    // Where this box's first module starts.
    let start: number;
    let end: number;
    let gapFiller: Bm | null = null;
    if (first) {
      // At an unlinked fixed end the inset already is the first box's edge: snap to the end, not to the raw scan edge.
      start = linked(fixedSide) ? Math.max(tA, cursor) : cursor;
      if (start > tA + o.slideMax) outcome.reasons.add('CORNER_TRIMMED');
      end = tB;
    } else {
      const gap = tA - cursor;
      if (gap > 0.15 + RUN_EPS) {
        start = tA;
        end = tB;
      } else if (gap >= o.slideMax - 1e-9) {
        const fillerTpl = wallRun ? info.tpl('ust-dolgu') : info.tpl('alt-dolgu');
        const gcm = cmOf(gap);
        if (fillerTpl && gcm >= 3 && gcm <= 15) {
          gapFiller = {
            seed: fillerTpl.seed, w: gcm / 100, filler: true,
            h: wallRun ? snapToRange(fillerTpl.payload.params.height, wallHeight(b)) : fillerTpl.payload.params.height.min,
            opts: wallRun ? { doors: 0, panelOnly: true } : {},
          };
          start = cursor + gcm / 100;
          end = tB;
        } else {
          start = tA;
          end = tB;
        }
      } else if (gap > RUN_EPS) {
        start = cursor;
        end = cursor + (tB - tA);
      } else {
        start = Math.max(tA, cursor);
        end = tB;
      }
    }
    start = round3(start);
    const room = tMax - start;
    const maxCm = Math.floor(room * 100 + 1e-6);
    const targetCm = Math.min(cmOf(end - start), maxCm);
    const rank = st.retry.get(b.box.id) ?? 0;

    const need = (seed: SeedKey) => info.tpl(seed);
    const carry: ReasonCode[] = [];

    /** A window decomposes just a piece of the box (beside a hood gap); no fit there is an empty piece, not a failure. */
    const decomposed = (role: 'cabinet' | 'tall' | 'wall', win?: { target: number; max: number }): Bm[] | null => {
      const seed: SeedKey = role === 'cabinet' ? 'alt-dolap' : role === 'tall' ? 'boy-dolap' : b.box.height < 0.45 ? 'ust-dolap-kisa' : 'ust-dolap';
      const tpl = need(seed);
      if (!tpl) {
        fail('NO_TEMPLATE');
        return null;
      }
      let h: number;
      if (role === 'cabinet') {
        h = tpl.payload.params.height.min;
        if (b.box.height > h + 0.05) carry.push('HEIGHT_CLAMPED');
      } else if (role === 'tall') h = snapToRange(tpl.payload.params.height, b.box.height);
      else {
        h = seed === 'ust-dolap-kisa' ? tpl.payload.params.height.min : nearestStandard(tpl.payload.params.height, b.box.height);
        const bottom = lineCarcass?.wallUnitBottom ?? 1.45;
        if (Math.abs(bottom - b.box.position.y) > 0.02) carry.push('WALL_BOTTOM_FIXED');
      }
      const fillerTpl = role === 'tall' ? undefined : wallRun ? need('ust-dolgu') : need('alt-dolgu');
      const cands = decompose({
        modules: widthGridCm(tpl.payload.params.width, o.widthPolicy),
        fillers: fillerTpl ? steppedGridCm(fillerTpl.payload.params.width) : [],
        targetCm: win?.target ?? targetCm,
        maxCm: win?.max ?? maxCm,
        limit: RETRY_CANDIDATES,
      });
      outcome.candidates = Math.max(win ? outcome.candidates : 0, cands.length);
      const pick: Decomposition | undefined = cands[rank];
      if (win && !pick) {
        // A retry (rank > 0) took the next-best decomposition; a piece that had candidates but none at this rank must not just
        // vanish (a silent hole in the wall band): the box fails like any exhausted retry. A piece with no candidate at all is
        // empty at every rank, as it already was at rank 0.
        if (rank > 0 && cands.length > 0) {
          fail('REMOVED_BY_REPAIR');
          return null;
        }
        return [];
      }
      if (!pick) {
        fail(rank > 0 ? 'REMOVED_BY_REPAIR' : maxCm < 25 ? 'RUN_OVERFLOW' : 'TOO_NARROW');
        return null;
      }
      const parts: Bm[] = pick.parts.map((p) =>
        p.filler
          ? {
              seed: fillerTpl!.seed, w: p.cm / 100, filler: true,
              h: wallRun ? snapToRange(fillerTpl!.payload.params.height, h) : fillerTpl!.payload.params.height.min,
              opts: (wallRun ? { doors: 0, panelOnly: true } : {}) as Opts,
            }
          : { seed, w: p.cm / 100, h, filler: false, opts: {} },
      );
      // Sink on the chosen cabinet: its widest module of 0.60 m or more.
      let sinkIdx = -1;
      if (role === 'cabinet' && ctx.sinkBoxId === b.box.id) {
        const sinkTpl = need('evye-alti');
        if (sinkTpl) {
          const grid = new Set(widthGridCm(sinkTpl.payload.params.width, o.widthPolicy));
          sinkIdx = parts.findIndex((p) => !p.filler && grid.has(cmOf(p.w)));
          if (sinkIdx >= 0) {
            parts[sinkIdx] = { ...parts[sinkIdx]!, seed: 'evye-alti' };
            if (ctx.sinkInferred) carry.push('SINK_INFERRED');
          } else carry.push('SINK_TOO_NARROW');
        }
      }
      // Drawers where a hood centre stands over a regular cabinet module (convention, not data).
      if (role === 'cabinet' && !drawerDone) {
        const drawerTpl = need('cekmeceli-alt');
        const hoods = ctx.hoodAlong.get(plan.wall) ?? [];
        if (drawerTpl && hoods.length) {
          const grid = new Set(widthGridCm(drawerTpl.payload.params.width, o.widthPolicy));
          let t = start;
          for (let i = 0; i < parts.length; i++) {
            const p = parts[i]!;
            const lo = fixedAlong + sigma * t;
            const hi = fixedAlong + sigma * (t + p.w);
            const [a0, a1] = lo <= hi ? [lo, hi] : [hi, lo];
            if (!p.filler && i !== sinkIdx && grid.has(cmOf(p.w)) && hoods.some((x) => x >= a0 - 1e-9 && x <= a1 + 1e-9)) {
              parts[i] = { ...p, seed: 'cekmeceli-alt' };
              carry.push('DRAWER_CONVENTION');
              drawerDone = true;
              break;
            }
            t += p.w;
          }
        }
      }
      return parts;
    };

    const single = (seed: SeedKey, widthM: number, h: number, opts: Opts = {}): Bm | null => {
      const tpl = need(seed);
      if (!tpl) {
        fail('NO_TEMPLATE');
        return null;
      }
      if (cmOf(widthM) > maxCm) {
        fail('RUN_OVERFLOW');
        return null;
      }
      return { seed, w: widthM, h, filler: false, opts };
    };

    const lFirst = plan.lCorner && plan.lBoxId === b.box.id;
    let parts: Bm[] | null = null;
    if (lFirst) {
      const m = single('l-kose-alt', 0.9, need('l-kose-alt')?.payload.params.height.min ?? 0.86);
      parts = m ? [m] : null;
    } else
      switch (b.role) {
        case 'cabinet':
        case 'tall':
          parts = decomposed(b.role);
          break;
        case 'wall': {
          // Hood spans (t from the fixed end) this box would run through.
          const cuts = wallRun
            ? (ctx.hoodGaps.get(plan.wall) ?? [])
                .map((g) => (sigma === 1 ? [g.a - fixedAlong, g.b - fixedAlong] : [fixedAlong - g.b, fixedAlong - g.a]) as [number, number])
                .filter(([c0, c1]) => c0 < end - RUN_EPS && c1 > start + RUN_EPS)
                .sort((x, y) => x[0] - y[0])
            : [];
          if (!cuts.length) {
            parts = decomposed('wall');
            break;
          }
          carry.push('HOOD_GAP');
          const pieces: Bm[] = [];
          let tt = start;
          const piece = (to: number, cap: number) => {
            const room = Math.floor((to - tt) * 100 + 1e-6);
            if (to - tt < MIN_PIECE - RUN_EPS || room < 1) return;
            const got = decomposed('wall', { target: Math.min(cmOf(to - tt), room), max: Math.min(room, cap) });
            if (!got?.length) return;
            pieces.push(...got);
            tt = round3(tt + got.reduce((acc, p) => acc + p.w, 0));
          };
          // A hood gap that overhangs the box end or the run end is cut there: the rest belongs to the next box, and counting it
          // here would inflate `gapM` (the width error) and push `cursor` past the next box.
          const limit = Math.min(end, tMax);
          for (const [c0, c1] of cuts) {
            piece(c0, Math.floor((tMax - tt) * 100 + 1e-6));
            const to = round3(Math.min(c1, limit));
            if (to > tt + RUN_EPS) {
              pieces.push({ seed: 'ust-dolap', w: round3(to - tt), h: 0, filler: false, opts: {}, skip: true });
              tt = to;
            }
          }
          piece(end, Math.floor((tMax - tt) * 100 + 1e-6));
          parts = pieces.some((p) => !p.skip) ? pieces : null;
          if (!parts) fail(rank > 0 ? 'REMOVED_BY_REPAIR' : 'HOOD_GAP');
          break;
        }
        case 'oven': {
          const t = need('firin-alti');
          const m = t && single('firin-alti', t.payload.params.width.min, t.payload.params.height.min);
          if (m) {
            carry.push('OVEN_TYPE_ASSUMED', 'SLOT_PENDING');
            if (b.box.height > m.h + 0.05) carry.push('HEIGHT_CLAMPED');
          }
          parts = m ? [m] : null;
          break;
        }
        case 'ovenTall': {
          const t = need('firin-boy');
          const m = t && single('firin-boy', t.payload.params.width.min, snapToRange(t.payload.params.height, b.box.height));
          if (m) carry.push('SLOT_PENDING');
          parts = m ? [m] : null;
          break;
        }
        case 'dishwasher': {
          const t = need('bulasik-makinesi-kapagi');
          const grid = t ? widthGridCm(t.payload.params.width, 'standard') : [];
          const fit = grid.filter((g) => g <= maxCm);
          const w = fit.length ? fit.reduce((best, g) => (Math.abs(g - targetCm) < Math.abs(best - targetCm) ? g : best)) : undefined;
          const m = t && w !== undefined ? single('bulasik-makinesi-kapagi', w / 100, t.payload.params.height.min) : (fail('RUN_OVERFLOW'), null);
          if (m) {
            carry.push('SLOT_PENDING');
            if (b.box.height > m.h + 0.05) carry.push('HEIGHT_CLAMPED');
          }
          parts = m ? [m] : null;
          break;
        }
        case 'fridge': {
          const t = need('buzdolabi-boy');
          const m = t && single('buzdolabi-boy', t.payload.params.width.min, snapToRange(t.payload.params.height, b.box.height));
          if (!m) {
            parts = null;
            break;
          }
          carry.push('SLOT_PENDING');
          const panel = need('yan-panel');
          const panelPart: Bm | null = panel
            ? { seed: 'yan-panel', w: panel.payload.params.width.min, filler: false, h: snapToRange(panel.payload.params.height, m.h), opts: {} }
            : null;
          if (flush.has(b.box.id)) {
            // Flush against the next module; the panel closes the open side towards the fixed end.
            carry.push('WIDTH_EXCEEDS_TEMPLATE');
            parts = panelPart && start + m.w + panelPart.w <= tMax + RUN_EPS ? [panelPart, m] : [m];
          } else {
            // The last module of the run: the slack stays at the free end behind a panel.
            parts = [m];
            if (targetCm - cmOf(m.w) > 2) {
              carry.push('WIDTH_EXCEEDS_TEMPLATE');
              if (panelPart && start + m.w + panelPart.w <= tMax + RUN_EPS) parts.push(panelPart);
            }
          }
          break;
        }
      }

    if (!parts || outcome.failed) {
      outcome.failed ??= 'NO_TEMPLATE';
      continue;
    }
    for (const r of carry) outcome.reasons.add(r);
    if (gapFiller) parts.unshift(gapFiller);

    // Place the parts from the box start, sequentially.
    let t = gapFiller ? start - gapFiller.w : start;
    outcome.startT = start;
    for (const p of parts) {
      if (p.skip) {
        t = round3(t + p.w);
        outcome.gapM = round3(outcome.gapM + p.w);
        continue;
      }
      const tpl = need(p.seed)!;
      const opts = HINGED.has(p.seed) ? withHinge(tpl, p.opts, t, p.w) : p.opts;
      mods.push({ m: { ...p, opts }, boxId: b.box.id });
      outcome.modules.push(mods.length - 1);
      modules.push({
        itemId: '', seed: p.seed, boxId: b.box.id, startT: round3(t), width: p.w, height: p.h,
        depth: tpl.payload.params.depth.min, filler: p.filler,
      });
      t = round3(t + p.w);
    }
    outcome.sumM = round3(parts.filter((p) => p !== gapFiller && !p.skip).reduce((s, p) => s + p.w, 0));
    cursor = t;
    first = false;
  }

  // Convention fallback: with no hood over a cabinet, the drawer module is the one next to the oven.
  if (!drawerDone && modules.length) {
    const drawerTpl = info.tpl('cekmeceli-alt');
    const ovenAt = mods.findIndex((x) => x.m.seed === 'firin-alti');
    if (drawerTpl && ovenAt >= 0) {
      const grid = new Set(widthGridCm(drawerTpl.payload.params.width, o.widthPolicy));
      const pick = [ovenAt + 1, ovenAt - 1].find((i) => mods[i]?.m.seed === 'alt-dolap' && grid.has(cmOf(mods[i]!.m.w)));
      if (pick !== undefined) {
        mods[pick]!.m = { ...mods[pick]!.m, seed: 'cekmeceli-alt', opts: {} };
        modules[pick]!.seed = 'cekmeceli-alt';
        outcomes.find((out) => out.box.box.id === mods[pick]!.boxId)?.reasons.add('DRAWER_CONVENTION');
      }
    }
  }

  // Items and the run.
  const items: PlacedItem[] = modules.map((m, i) => {
    const tpl = info.tpl(m.seed)!;
    const id = `${plan.id}-m${i}`;
    m.itemId = id;
    return {
      id, productId: tpl.ref.productId, variantId: null, assetVersion: tpl.ref.assetVersion,
      position: { x: 0, y: 0, z: 0 }, rotationY: 0, anchor: CONFIG_MODULE_ANCHOR[tpl.entry.moduleType], origin: 'MANUAL',
      runId: plan.id, runOffset: m.startT, config: configOf(tpl, mods[i]!.m, ctx.finishes),
    } satisfies PlacedItem;
  });
  const endT = modules.length ? Math.max(...modules.map((m) => m.startT + m.width)) : 0;
  const corners: { start?: string; end?: string } = {};
  for (const side of ['start', 'end'] as const) if (linked(side)) corners[side] = plan.links[side]!;
  const run: KitchenRun = {
    id: plan.id, kind: plan.kind, wall: { wallId: plan.wallId }, fixedEnd: plan.fixed, inset,
    ...(corners.start !== undefined || corners.end !== undefined ? { corners } : {}),
    ...(plan.kind === 'BASE' && lineCarcass
      ? { plinth: { height: runPlinthHeightOf(info.line!.lineCarcass), recess: lineCarcass.toeRecess, finish: ctx.finishes.frontFinish }, worktop: { finish: ctx.finishes.worktop } }
      : {}),
  };
  return { plan, run, items, modules, outcomes, fixed: plan.fixed, inset, endT, slackM: round3(tMax - endT) };
}
