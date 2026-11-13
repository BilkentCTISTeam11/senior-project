/**
 * M9-1e-A — `kitchenFromScan`: scanned kitchen boxes to CV3 kitchen runs of the Renoda standard line. Pure and
 * deterministic (no `fs`, `Intl`, network, `Date` or `Math.random`); the line catalogue is passed in. The function
 * lays the runs out, derives their poses once with the run engine, self-validates with `validateScene` and repairs
 * what the engine would BLOCK, so it never returns a scene it knows the server would reject.
 *
 * Spec: docs/tasks/mobile/M9-1e-A-kitchen-adapter-spec.md (rev 2 and the catalog-v2 implementation notes).
 */
import { emptyScene, type CapturedEdit, type KitchenRun, type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { itemDims } from '../itemDims';
import { signedArea } from '../polygon';
import { applyRunPoses, layoutRuns } from '../runs/layout';
import { resolveWall } from '../wallIds';
import { validateScene, type PlacementIssue } from '../validation';
import { assembleRun, emptyState, type BoxOutcome, type Ctx, type RunBuild } from './assemble';
import { repair } from './repair';
import { chooseFinishes, type ColourVote } from './finish';
import { buildGroups } from './group';
import { chooseSink } from './hints';
import { hoodGapsOf, type HoodGap } from './hoods';
import { lineInfoOf } from './lineInfo';
import { planRuns } from './plan';
import { scanBoxes, type Unmatched } from './scan';
import {
  DEFAULT_KITCHEN_SCAN_OPTIONS,
  SEED_KEYS,
  type BoxReport,
  type KitchenFromScanInput,
  type KitchenFromScanResult,
  type KitchenScanOptions,
  type ReasonCode,
} from './types';

export type {
  BoxReport,
  BoxStatus,
  FinishNote,
  KitchenFromScanFailure,
  KitchenFromScanInput,
  KitchenFromScanResult,
  KitchenLabel,
  KitchenScanFinishes,
  KitchenScanOptions,
  KitchenScanReport,
  ReasonCode,
  RunReport,
  SeedKey,
  TemplateRef,
} from './types';
export { DEFAULT_KITCHEN_SCAN_OPTIONS, SEED_KEYS } from './types';

const PARTIAL_REASONS: ReadonlySet<ReasonCode> = new Set<ReasonCode>([
  'SINK_INFERRED', 'OVEN_TYPE_ASSUMED', 'DRAWER_CONVENTION', 'WALL_BOTTOM_FIXED', 'WIDTH_EXCEEDS_TEMPLATE', 'COLOUR_LOW_CONFIDENCE',
  'WORKTOP_FROM_COUNTERTOP', 'EDIT_CAP', 'SINK_TOO_NARROW',
]);

/** Codes that make a BLOCK a CV3 BLOCK (spec §5, `validation.ts` custom furniture and run codes). */
const isCv3Code = (code: string) =>
  code.startsWith('RUN_') || code.startsWith('CORNER_') || code.startsWith('SLOT_') || code.startsWith('CONFIG_') ||
  code === 'BLIND_CORNER_CLEARANCE' || code === 'WALL_UNIT_OVER_WINDOW' || code === 'ITEM_DUPLICATE_ID';

const r1 = (cm: number) => Math.round(cm * 10) / 10 + 0;

const emptyReport = (o: KitchenScanOptions): KitchenFromScanResult['report'] => ({
  boxes: [],
  runs: [],
  finishes: { frontFinish: '', carcass: '', handle: '', worktop: '', notes: [] },
  summary: { matched: 0, partial: 0, unmatched: 0, maxAbsErrCm: 0 },
  options: o,
});

function failure(reason: NonNullable<KitchenFromScanResult['reason']>, o: KitchenScanOptions, existing: KitchenFromScanInput['existing']): KitchenFromScanResult {
  return {
    ok: false, reason, kitchenRuns: [], items: [], capturedEdits: [...(existing?.capturedEdits ?? [])], report: emptyReport(o),
    validation: { cv3Blocks: [], otherBlocks: [], warnings: [] },
  };
}

export function kitchenFromScan(input: KitchenFromScanInput): KitchenFromScanResult {
  const o: KitchenScanOptions = { ...DEFAULT_KITCHEN_SCAN_OPTIONS, ...input.options };
  const { room, catalog } = input;
  const existing = input.existing;
  if (!room.walls || room.walls.length !== room.floorPolygon.length) return failure('NO_WALL_IDS', o, existing);
  if (!(signedArea(room.floorPolygon) > 0)) return failure('POLYGON_NOT_CCW', o, existing);
  const wallIds = room.walls.map((w) => w.id);
  const boxes = input.boxes ?? room.capturedObjects;
  const labels = input.labels ?? new Map<string, string>();
  const info = lineInfoOf(catalog);
  // Every one of the 17 templates must be there, current and usable; a missing one is never quietly degraded. The server
  // rejects a stale pinned revision (CONFIG_REVISION_STALE): the caller must pass the live revisions.
  for (const seed of SEED_KEYS) {
    const ref = catalog.bySeedKey[seed];
    const entry = ref ? catalog.templates.get(ref.productId) : undefined;
    if (!ref || !entry || !entry.available) return failure('CATALOG_INCOMPLETE', o, existing);
    if (ref.templateRev !== entry.currentRev) return failure('CATALOG_STALE', o, existing);
    if (!entry.revisions.has(ref.templateRev)) return failure('CATALOG_INCOMPLETE', o, existing);
  }
  const prefix = (input.idPrefix ?? 'kit').slice(0, 40);

  // ───── clustering ─────
  // A box another design edit already replaced with an item of its own is not touched.
  const replaced = new Set((existing?.capturedEdits ?? []).filter((e) => e.replacedByItemId !== undefined).map((e) => e.capturedId));
  const itemById = new Map((existing?.items ?? []).map((i) => [i.id, i] as const));
  const replacedAt = new Map<string, { x: number; z: number; width?: number }>();
  for (const e of existing?.capturedEdits ?? []) {
    const item = e.replacedByItemId !== undefined ? itemById.get(e.replacedByItemId) : undefined;
    if (!item) continue;
    // The replacing item's own width when the caller's catalogue knows its product (a hood item usually is not a template).
    const width = itemDims(item, catalog.products)?.width;
    replacedAt.set(e.capturedId, { x: item.position.x, z: item.position.z, ...(width !== undefined && width > 0 ? { width } : {}) });
  }
  const scan = scanBoxes(room, boxes, labels, o, replaced, replacedAt);
  // Range hoods: one gap per physical hood in the wall band; a duplicate hood box is reported, not carved.
  const hood = hoodGapsOf(scan.hoodSpans, scan.attached.filter((s) => s.kind === 'oven' || s.kind === 'range'));
  for (const u of scan.unmatched) if (hood.duplicates.has(u.box.id)) u.reasons.push('DUPLICATE_HOOD');
  const hoodGaps = new Map<number, HoodGap[]>();
  for (const g of hood.gaps) hoodGaps.set(g.wall, [...(hoodGaps.get(g.wall) ?? []), g]);
  const grouped = buildGroups(scan, o);
  const unmatched: Unmatched[] = [...scan.unmatched, ...grouped.unmatched];
  const refusal = new Map<string, ReasonCode>();

  // Ids and limits against the existing scene.
  const existingRuns = existing?.kitchenRuns ?? [];
  const existingItems = existing?.items ?? [];
  const usedIds = new Set<string>([...existingRuns.map((r) => r.id), ...existingItems.map((i) => i.id), ...boxes.map((b) => b.id)]);
  const occupied = new Set<string>();
  for (const r of existingRuns) {
    const resolved = resolveWall(room, r.wall);
    if (resolved && 'wallId' in r.wall) occupied.add(`${resolved.index}|${r.kind}`);
  }
  const mintId = (wall: number, kind: 'BASE' | 'WALL') => {
    const base = `${prefix}-w${wall}-${kind === 'BASE' ? 'base' : 'wall'}`;
    let id = base;
    for (let n = 2; usedIds.has(id) || existingItems.some((i) => i.id.startsWith(`${id}-m`)); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };

  let runBudget = o.maxRuns - existingRuns.length;
  const groups = grouped.groups.filter((g) => {
    if (occupied.has(`${g.wall}|${g.kind}`)) {
      for (const b of g.boxes) refusal.set(b.box.id, 'WALL_OCCUPIED');
      return false;
    }
    if (runBudget <= 0) {
      for (const b of g.boxes) refusal.set(b.box.id, 'LIMIT_REACHED');
      return false;
    }
    runBudget--;
    return true;
  });
  for (const [id, reason] of refusal) {
    const b = grouped.groups.flatMap((g) => g.boxes).find((x) => x.box.id === id)!;
    unmatched.push({ box: b.box, category: b.category, reasons: [reason] });
  }

  // ───── kitchen-wide hints: hoods, sink, colours ─────
  const hoodAlong = new Map<number, number[]>();
  for (const h of scan.hoods.filter((x) => !hood.duplicates.has(x.box.id))) hoodAlong.set(h.wall, [...(hoodAlong.get(h.wall) ?? []), (h.a + h.b) / 2]);
  const sink = chooseSink(groups, scan.sinks, room, o);

  const hexOf = (id: string, fallback: string | undefined) => input.colorHints?.get(id) ?? fallback;
  const votes: ColourVote[] = [];
  for (const g of groups)
    for (const b of g.boxes)
      if (b.role === 'cabinet' || b.role === 'tall' || b.role === 'wall') {
        const hex = hexOf(b.box.id, b.box.colorHex);
        if (hex) votes.push({ boxId: b.box.id, hex, weight: b.box.width * b.box.height });
      }
  const counter = scan.countertops.map((c) => ({ boxId: c.box.id, hex: hexOf(c.box.id, c.box.colorHex) })).find((c) => c.hex);
  const lineOptions = info.line?.lineOptions;
  if (!lineOptions) return failure('CATALOG_INCOMPLETE', o, existing);
  const choice = chooseFinishes(lineOptions, votes, counter ? { boxId: counter.boxId, hex: counter.hex! } : null, o);

  const ctx: Ctx = {
    o, info, finishes: choice.finishes, hoodAlong, hoodGaps, ...(sink.hostBoxId ? { sinkBoxId: sink.hostBoxId } : {}),
    sinkInferred: sink.inferred, ceilingHeight: room.ceilingHeight,
  };

  // ───── plan ─────
  const depthOf = {
    BASE: info.tpl('alt-dolap')?.payload.params.depth.min ?? 0.6,
    WALL: info.tpl('ust-dolap')?.payload.params.depth.min ?? 0.35,
  };
  const sceneOf0 = () => emptyScene('room');
  const plans = planRuns(groups, scan.walls, wallIds, depthOf, mintId, o);
  if (!plans.length) {
    // No kitchen in the scan is not an error: nothing to place, every box explained in the report.
    const empty = buildReport({ live: [], all: [], unmatched, dropped: new Map(), choice, scan, sink, o, posed: sceneOf0(), existingEdits: existing?.capturedEdits ?? [] });
    return {
      ok: true, kitchenRuns: [], items: [], capturedEdits: empty.capturedEdits, report: empty.report,
      validation: { cv3Blocks: [], otherBlocks: [], warnings: [] },
    };
  }

  // ───── assemble, corner limits and repair ─────
  const products = catalog.products;
  const templates = catalog.templates;
  const budget = o.maxModules - existingItems.filter((i) => i.runId !== undefined).length;
  const st = emptyState();

  const sceneOf = (builds: readonly RunBuild[]): SceneDocument => ({
    ...emptyScene('room'),
    items: [...existingItems, ...builds.flatMap((b) => b.items)],
    kitchenRuns: [...existingRuns, ...builds.map((b) => b.run)],
    ...(existing?.curtainRails?.length ? { curtainRails: [...existing.curtainRails] } : {}),
  });

  /** Assembles every plan, drops empty runs (and their links) and trims to the module budget, until stable. */
  function buildAll(): RunBuild[] {
    const dead = new Set<string>();
    let builds: RunBuild[] = [];
    for (let guard = 0; guard < 6; guard++) {
      builds = plans.map((p) => assembleRun(p, ctx, st));
      let changed = false;
      let used = 0;
      for (const b of builds) {
        if (dead.has(b.plan.id)) continue;
        for (const out of b.outcomes) {
          if (out.failed || !out.modules.length) continue;
          if (used + out.modules.length > budget) {
            st.dropped.set(out.box.box.id, 'LIMIT_REACHED');
            changed = true;
          } else used += out.modules.length;
        }
      }
      for (const b of builds) {
        if (b.modules.length > 0 || dead.has(b.plan.id)) continue;
        dead.add(b.plan.id);
        for (const p of plans)
          for (const side of ['start', 'end'] as const)
            if (p.links[side] === b.plan.id && !st.unlinked.has(`${p.id}|${side}`)) st.unlinked.add(`${p.id}|${side}`);
        changed = true;
      }
      if (!changed) break;
    }
    return builds;
  }

  /** The engine's own corner numbers decide how far from a vertex the nearest module must stand. */
  function withCornerLimits(): RunBuild[] {
    let builds = buildAll();
    for (let iter = 0; iter < 4; iter++) {
      const live = builds.filter((b) => b.modules.length > 0);
      const layout = layoutRuns(room, sceneOf(live), products, templates);
      const ours = new Set(live.map((b) => b.plan.id));
      let changed = false;
      for (const c of layout.corners) {
        if (!c.checked) continue;
        for (const [runId, required, offset] of [[c.owner, c.ownerOffsetMin, c.ownerOffset], [c.joiner, c.joinerReserve, c.joinerOffset]] as const) {
          if (!ours.has(runId) || offset === undefined || !Number.isFinite(required)) continue;
          if (offset >= required - 0.0005) continue;
          const key = `${runId}|${runId === c.runs[1] ? 'start' : 'end'}`;
          const wanted = Math.ceil(required * 1000 - 1e-6) / 1000;
          if (wanted > (st.limits.get(key) ?? 0) + 1e-9) {
            st.limits.set(key, wanted);
            changed = true;
          }
        }
      }
      if (!changed) break;
      builds = buildAll();
    }
    return builds;
  }

  const validate = (current: readonly RunBuild[]) => {
    const live = current.filter((b) => b.modules.length > 0);
    const posed = applyRunPoses(room, sceneOf(live), products, templates);
    const result = validateScene(room, posed, products, { templates, skipWalkway: true });
    const ourItems = new Set(live.flatMap((b) => b.items.map((i) => i.id)));
    const ourRuns = new Set(live.map((b) => b.plan.id));
    const touches = (i: PlacementIssue) =>
      i.itemIds.some((id) => ourItems.has(id)) ||
      [i.details?.runId, i.details?.otherRunId].some((r) => typeof r === 'string' && ourRuns.has(r));
    const blocks = result.issues.filter((i) => i.severity === 'BLOCK');
    const cv3Blocks = blocks.filter((i) => touches(i) && isCv3Code(i.code));
    // Any BLOCK on one of our items (a window frame, a wall penetration) would be rejected on save as well: repair it too.
    const repairable = blocks.filter((i) => touches(i));
    return {
      live, posed, cv3Blocks, repairable,
      otherBlocks: blocks.filter((i) => !cv3Blocks.includes(i)),
      warnings: result.issues.filter((i) => i.severity !== 'BLOCK'),
    };
  };

  let builds = withCornerLimits();
  let checked = validate(builds);
  for (let pass = 0; checked.repairable.length && pass < 3; pass++) {
    if (!repair(checked.repairable, checked.live, st)) break;
    builds = withCornerLimits();
    checked = validate(builds);
  }
  const { live, posed, cv3Blocks, otherBlocks, warnings, repairable } = checked;

  // ───── result ─────
  const liveIds = new Set(live.flatMap((b) => b.items.map((i) => i.id)));
  const items: PlacedItem[] = posed.items.filter((i) => liveIds.has(i.id));
  const kitchenRuns: KitchenRun[] = live.map((b) => b.run);

  const finished = buildReport({ live, all: builds, unmatched, dropped: st.dropped, choice, scan, sink, o, posed, existingEdits: existing?.capturedEdits ?? [] });
  return {
    // A BLOCK of any code left on one of our items would be rejected on save: not ok.
    ok: repairable.length === 0,
    ...(cv3Blocks.length ? { reason: 'CV3_BLOCKS_REMAIN' as const } : repairable.length ? { reason: 'OTHER_BLOCKS_REMAIN' as const } : {}),
    kitchenRuns,
    items,
    capturedEdits: finished.capturedEdits,
    report: finished.report,
    validation: { cv3Blocks, otherBlocks, warnings },
  };
}

interface Finished {
  report: KitchenFromScanResult['report'];
  capturedEdits: CapturedEdit[];
}

interface ReportInput {
  /** Runs that hold modules, and every run built (empty ones included). */
  live: readonly RunBuild[];
  all: readonly RunBuild[];
  unmatched: readonly Unmatched[];
  dropped: ReadonlyMap<string, ReasonCode>;
  choice: ReturnType<typeof chooseFinishes>;
  scan: ReturnType<typeof scanBoxes>;
  sink: ReturnType<typeof chooseSink>;
  o: KitchenScanOptions;
  /** The scene with derived poses (for the wall-unit bottom). */
  posed: SceneDocument;
  existingEdits: readonly CapturedEdit[];
}

function buildReport(x: ReportInput): Finished {
  const { live, all, unmatched, dropped, choice, scan, sink, o, posed } = x;
  const reports: BoxReport[] = [];
  const unmatchedReport = (id: string, category: string, reasons: ReasonCode[]): BoxReport => ({
    objectId: id, category, status: 'unmatched', moduleIds: [], errCm: { widthSpan: 0, position: 0, height: 0, depth: 0 }, reasons, hidden: false,
  });
  for (const u of unmatched) reports.push(unmatchedReport(u.box.id, u.category, u.reasons));
  const seen = new Set(reports.map((r) => r.objectId));

  const consumed: { out: BoxOutcome; run: RunBuild }[] = [];
  for (const b of all)
    for (const out of b.outcomes) {
      if (out.failed || !out.modules.length || !live.includes(b)) {
        reports.push(unmatchedReport(out.box.box.id, out.box.category, [out.failed ?? 'REMOVED_BY_REPAIR']));
        seen.add(out.box.box.id);
      } else consumed.push({ out, run: b });
    }
  // Boxes removed by repair or by the module limit never reached an outcome.
  for (const b of all)
    for (const box of b.plan.boxes)
      if (dropped.has(box.box.id) && !seen.has(box.box.id)) {
        reports.push(unmatchedReport(box.box.id, box.category, [dropped.get(box.box.id)!]));
        seen.add(box.box.id);
      }

  // Capture edits: merge, never replace (the cap of 150 is the schema's).
  const edits = new Map(x.existingEdits.map((e) => [e.capturedId, e] as const));
  const order = x.existingEdits.map((e) => e.capturedId);
  const yOf = new Map(posed.items.map((i) => [i.id, i.position.y] as const));

  for (const { out, run } of consumed.sort((a, b) => (a.out.box.box.id < b.out.box.box.id ? -1 : 1))) {
    const box = out.box.box;
    const mods = out.modules.map((m) => run.modules[m]!);
    const body = mods.filter((m) => !m.filler && m.seed !== 'yan-panel');
    const main = body[0] ?? mods[0]!;
    const reasons = new Set<ReasonCode>(out.reasons);
    if (choice.lowConfidence.has(box.id)) reasons.add('COLOUR_LOW_CONFIDENCE');
    const wallRole = out.box.role === 'wall';
    const err = {
      widthSpan: r1((out.sumM + out.gapM - box.width) * 100),
      position: r1((out.startT - out.scanA) * 100),
      height: r1((Math.max(...body.map((m) => m.height), main.height) - box.height) * 100),
      depth: r1((main.depth - box.depth) * 100),
      ...(wallRole ? { wallBottom: r1(((yOf.get(main.itemId) ?? box.position.y) - box.position.y) * 100) } : {}),
    };
    // Errors are judged on the whole-centimetre grid the widths live on (a 2.3 cm error counts as 2 cm); a clamped base
    // height and the fixed wall-unit bottom are informational, they have their own reasons.
    const big = [err.widthSpan, err.position, err.depth, err.height, ...(err.wallBottom !== undefined ? [err.wallBottom] : [])].some(
      (v, i) => Math.round(Math.abs(v)) > 2 && !(i === 3 && reasons.has('HEIGHT_CLAMPED')) && !(i === 4 && reasons.has('WALL_BOTTOM_FIXED')),
    );

    let hidden = false;
    if (!reasons.has('SLOT_PENDING')) {
      const edit = edits.get(box.id);
      if (edit) {
        edits.set(box.id, { ...edit, hidden: true });
        hidden = true;
      } else if (edits.size < 150) {
        edits.set(box.id, { capturedId: box.id, hidden: true });
        order.push(box.id);
        hidden = true;
      } else reasons.add('EDIT_CAP');
    }
    const partial = big || [...reasons].some((r) => PARTIAL_REASONS.has(r));
    reports.push({
      objectId: box.id, category: out.box.category, status: partial ? 'partial' : 'matched', runId: run.plan.id,
      moduleIds: mods.map((m) => m.itemId), errCm: err, reasons: [...reasons], hidden,
    });
  }

  // The scanned sink and countertop are hints, not modules.
  const hostOutcome = sink.hostBoxId ? consumed.find((c) => c.out.box.box.id === sink.hostBoxId) : undefined;
  for (const s of scan.sinks) {
    const hostModule = hostOutcome?.out.modules.map((m) => hostOutcome.run.modules[m]!).find((m) => m.seed === 'evye-alti');
    reports.push(
      hostModule
        ? { ...unmatchedReport(s.box.id, s.category, ['SINK_AS_HOST']), status: 'partial', moduleIds: [hostModule.itemId], runId: hostOutcome!.run.plan.id }
        : unmatchedReport(s.box.id, s.category, [hostOutcome ? 'SINK_TOO_NARROW' : 'NO_TEMPLATE']),
    );
  }
  for (const c of scan.countertops)
    reports.push(
      choice.worktopFromScan && choice.worktopBoxId === c.box.id
        ? { ...unmatchedReport(c.box.id, c.category, ['WORKTOP_FROM_COUNTERTOP']), status: 'partial' }
        : unmatchedReport(c.box.id, c.category, choice.lowConfidence.has(c.box.id) ? ['NO_TEMPLATE', 'COLOUR_LOW_CONFIDENCE'] : ['NO_TEMPLATE']),
    );

  reports.sort((a, b) => (a.objectId < b.objectId ? -1 : a.objectId > b.objectId ? 1 : 0));
  const errs = reports
    .filter((r) => r.status !== 'unmatched' && r.moduleIds.length)
    .flatMap((r) => [r.errCm.widthSpan, r.errCm.position, r.errCm.depth, ...(r.reasons.includes('HEIGHT_CLAMPED') ? [] : [r.errCm.height])]);
  return {
    capturedEdits: order.map((id) => edits.get(id)!),
    report: {
      boxes: reports,
      runs: live.map((b) => ({ id: b.plan.id, wallIndex: b.plan.wall, kind: b.plan.kind, members: b.modules.length, slackCm: r1(b.slackM * 100) })),
      finishes: choice.finishes,
      summary: {
        matched: reports.filter((r) => r.status === 'matched').length,
        partial: reports.filter((r) => r.status === 'partial').length,
        unmatched: reports.filter((r) => r.status === 'unmatched').length,
        maxAbsErrCm: Math.max(0, ...errs.map(Math.abs)),
      },
      options: o,
    },
  };
}
