import type { LayoutInput, LayoutRelation, LayoutRequest } from '@keyif/scene-engine';
import type { AnchorType, RoomDocument } from '@keyif/scene-schema';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { densityCapFor, densityDrops, type DensityDrop, type DensityItem } from '../../../src/ai/propose/density';
import { planSlots, type OpeningPolicy } from '../../../src/ai/propose/slots';
import { isOpeningCategory } from '../../../src/ai/propose/vocabulary';
import { safeNote } from '../../../src/ai/propose/sanitize';
import { trimBrief, type Brief } from '../../../src/ai/propose/stages/brief';
import type { LayoutCaptureFile } from './layout-capture';
import { allowOf, BRIEF_INDEX_MANIFEST, readBriefManifest } from './brief-index';
import { sha256 } from './hash';
import { outRoot } from './out-dir';
import { MAX_NEW_ITEMS } from './run-cell';

/**
 * AI-07 E9e: the pre-A5 density drop simulated on a captured corpus ($0). A capture holds the solver input after A5, not the
 * pipeline's instance list, and no slot priority. The simulation therefore:
 * 1. recovers the brief of the cell from the brief cache (`out/brief-cache`, the briefs every `AI_EVAL_REUSE_BRIEF=1` run reused):
 *    the brief whose `planSlots` (the pipeline's own plan, deterministic) for the captured room gives exactly the captured slots
 *    (ids, categories, instance counts) and whose summary, room type and styles are the proposal's (`core.summary`). Its slots
 *    give priority and must-have, its `roomType` the cap. Several matching briefs
 *    that disagree are resolved conservatively (must-have if any says so, the highest priority, the cap of the first room type)
 *    and counted as ambiguous; a capture without a match is not dropped from (counted as unmatched);
 * 2. rebuilds the instance list the pipeline would hand to `densityDrops`: every request with its product's primary anchor (the
 *    anchor before A5 chose `onSurface`/`above`), plus the instances that never reached the solver (`WINDOW_FULL` curtains,
 *    `ANCHOR_NOT_ALLOWED`, broken code relations) from the captured unplaced list;
 * 3. applies the drop and removes the dropped requests and their relation items from the solver input. A5 would never have seen a
 *    dropped instance, so every reference to one in a surviving relation (`beside`, `facing`, `under`, `centeredOn` an item,
 *    `above`, `onSurface`) is removed, and a request whose `onSurface`/`above` went that way takes its product's primary anchor
 *    again (as `translate` derives it). What A5 would have said instead is unknown; the simulation is a lower bound on that.
 */

export interface SlotMeta {
  roomType: Brief['roomType'] | null;
  slots: Map<string, { priority: number; mustHave: boolean; count: number }>;
  /** `exact`: one brief (or several that agree); `ambiguous`: several that disagree; `none`: no brief matched. */
  match: 'exact' | 'ambiguous' | 'none';
  /**
   * AI-07 E10e-w (review F1): the match needed the pre-E10e-w plan (`openings: 'ALL'`): a capture made before unasked door/window
   * slots were left out. Absent otherwise.
   */
  legacyOpenings?: true;
}

const keyOf = (categories: Iterable<string>): string => [...new Set(categories)].sort().join('|');

/**
 * AI-07 E10e-w (review F1): the category keys a cached brief can appear under. A capture made after the opening rule has no
 * unasked door/window slot (left out silently, in neither `slots` nor `dropped`), so the brief is also indexed without them
 * (the same test as `planSlots`: a door/window category with no slot of it marked `named`).
 */
export function briefKeys(brief: Pick<Brief, 'slots'>): string[] {
  const all = keyOf(brief.slots.map((s) => s.category));
  const named = new Set(brief.slots.filter((s) => (s as { named?: unknown }).named === true).map((s) => s.category));
  const asked = keyOf(brief.slots.filter((s) => !isOpeningCategory(s.category) || named.has(s.category)).map((s) => s.category));
  return asked === all ? [all] : [all, asked];
}

export class BriefIndex {
  private readonly byKey = new Map<string, Brief[]>();
  /** Files loaded (allowed and present). */
  readonly files: number = 0;
  /** AI-07 E10e-w (review F1; code review F2): captures (by cell key) whose match needed the pre-E10e-w opening plan. */
  private readonly legacyCaptures = new Set<string>();
  /** Distinct captures matched only by the pre-E10e-w plan; `metaOf` may be called more than once per capture. */
  get legacyMatches(): number { return this.legacyCaptures.size; }
  /**
   * AI-07 E10a2 (spec 4.3.1): with `allow` (file name -> sha256, from the committed `brief-index.manifest.json`) only those
   * files are loaded, an allowed file that is missing or whose content changed is an error, and unlisted files are ignored.
   * Without `allow` every `.json` file of `dir` is loaded (the pre-E10 behaviour).
   */
  constructor(dir: string = join(outRoot(), 'brief-cache'), allow?: ReadonlyMap<string, string>) {
    if (allow) {
      const missing = [...allow.keys()].filter((name) => !existsSync(join(dir, name)));
      if (missing.length) throw new Error(`brief index: ${missing.length} allowed brief-cache files are missing (first ${missing[0]})`);
    } else if (!existsSync(dir)) return;
    const names = allow ? [...allow.keys()].sort() : readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
    let files = 0;
    for (const name of names) {
      const text = readFileSync(join(dir, name), 'utf8');
      if (allow && sha256(text) !== allow.get(name)) throw new Error(`brief index: brief-cache file ${name} changed since the manifest`);
      files++;
      try {
        const brief = JSON.parse(text) as Brief;
        if (!Array.isArray(brief.slots)) continue;
        for (const key of briefKeys(brief)) this.byKey.set(key, [...(this.byKey.get(key) ?? []), brief]);
      } catch { /* a corrupt entry is skipped */ }
    }
    this.files = files;
  }

  /** The slot metadata of a capture (see the module comment, step 1). */
  metaOf(capture: LayoutCaptureFile): SlotMeta {
    const core = capture.proposal?.core;
    const none: SlotMeta = { roomType: null, slots: new Map(), match: 'none' };
    if (!core) return none;
    const instances = new Map<string, number>();
    for (const [, s] of Object.entries(capture.proposal!.requestSlots)) instances.set(s.slotId, (instances.get(s.slotId) ?? 0) + 1);
    const found: { brief: Brief; plan: ReturnType<typeof planSlots>; legacy: boolean }[] = [];
    // AI-07 E10e-w (review F1): each brief is planned with today's rule first, then with the pre-E10e-w plan (legacy captures).
    const matches = (brief: Brief, openings: OpeningPolicy): ReturnType<typeof planSlots> | null => {
      let plan: ReturnType<typeof planSlots>;
      try {
        plan = planSlots({ brief: trimBrief(brief).brief, room: capture.input.room as RoomDocument, pinnedCategories: new Set(), maxNewItems: MAX_NEW_ITEMS, openings });
      } catch { return null; }
      const planned = new Map(plan.slots.map((s) => [s.slotId, s]));
      const droppedIds = new Set(plan.dropped.map((d) => d.slotId));
      const same = core.slots.length === plan.slots.length + plan.dropped.filter((d) => !planned.has(d.slotId)).length
        && core.slots.every((s) => {
          const p = planned.get(s.slotId);
          if (!p) return droppedIds.has(s.slotId);
          const n = instances.get(s.slotId) ?? 0;
          return p.category === s.category && (p.kind !== 'OBJECT' || p.openingId !== undefined || n === 0 || n === p.count);
        });
      return same ? plan : null;
    };
    for (const brief of this.byKey.get(keyOf(core.slots.map((s) => s.category))) ?? []) {
      const current = matches(brief, 'NAMED_ONLY');
      if (current) { found.push({ brief, plan: current, legacy: false }); continue; }
      const legacy = matches(brief, 'ALL');
      if (legacy) found.push({ brief, plan: legacy, legacy: true });
    }
    if (found.length === 0) return none;
    // The proposal's title is the brief's own summary (`safeNote(brief.summary, 200)`), and its room type and styles are the
    // brief's: they tell apart repeats whose slot lists coincide.
    const told = found.filter(({ brief }) => {
      const cut = trimBrief(brief).brief;
      return cut.roomType === core.summary.roomType && safeNote(cut.summary, 200) === core.summary.title
        && JSON.stringify(cut.style) === JSON.stringify(core.summary.style);
    });
    if (told.length) found.splice(0, found.length, ...told);
    const slots = new Map<string, { priority: number; mustHave: boolean; count: number }>();
    let agree = true;
    for (const { plan } of found) {
      for (const s of plan.slots) {
        const was = slots.get(s.slotId);
        if (was && (was.priority !== s.priority || was.mustHave !== s.mustHave)) agree = false;
        slots.set(s.slotId, {
          priority: Math.max(was?.priority ?? -Infinity, s.priority), mustHave: (was?.mustHave ?? false) || s.mustHave, count: s.count,
        });
      }
    }
    const roomTypes = new Set(found.map((f) => f.brief.roomType));
    if (roomTypes.size > 1) agree = false;
    const legacy = found.some((f) => f.legacy);
    if (legacy) this.legacyCaptures.add(capture.cellKey);
    return { roomType: found[0]!.brief.roomType, slots, match: agree ? 'exact' : 'ambiguous', ...(legacy ? { legacyOpenings: true as const } : {}) };
  }
}

/** The frozen brief index (spec 4.3.1): the committed manifest's files under the eval out root, and the manifest's list hash. */
export function frozenBriefIndex(
  env: NodeJS.ProcessEnv = process.env, manifestFile: string = BRIEF_INDEX_MANIFEST,
): { index: BriefIndex; manifestSha256: string; files: number } {
  const manifest = readBriefManifest(manifestFile);
  return { index: new BriefIndex(join(outRoot(env), manifest.dir), allowOf(manifest)), manifestSha256: manifest.listSha256, files: manifest.count };
}

/** AI-07 E9g / E10 spec 4.3.2 (Q7): the headboard category, and the adult bed that carries its own (as `pipeline.ts`). */
export const HEADBOARD_CATEGORY = 'yatak-basligi';
export const BED_CATEGORY = 'yatak';

export interface ImportanceFill {
  /** The input with `priority` / `essential` set (the input itself when the brief match is `none`). */
  input: LayoutInput;
  match: SlotMeta['match'];
  /** Requests filled from their slot, moved scene items (5/true), headboards beside a bed (0/false), requests left without fields. */
  fromSlot: number;
  moved: number;
  headboards: string[];
  unfilled: number;
}

/**
 * AI-07 E10a2 (spec 4.3.2): the importance a pre-E10 capture's requests would have carried, rebuilt from the brief (`metaOf`):
 * per request its slot's `priority` and `essential = mustHave` (a pinned slot, id `p…`, is essential, as `inst.keep`); a request
 * whose item id is a scene item (a moved item) gets 5/true; a `yatak-basligi` request, when the captured requests or the scene
 * hold a `yatak`, gets 0/false (the pipeline's E9g `yields` ranks it so; live never sends it to the solver). A `none` match fills
 * nothing; a request whose slot the brief plan does not know stays without fields (counted; it then reads as 5/true).
 */
export function fillImportance(capture: LayoutCaptureFile, input: LayoutInput, meta: SlotMeta): ImportanceFill {
  const out: ImportanceFill = { input, match: meta.match, fromSlot: 0, moved: 0, headboards: [], unfilled: 0 };
  if (meta.match === 'none') return out;
  const categoryOf = (productId: string) => input.products.get(productId)?.categorySlug ?? '';
  const sceneIds = new Set(input.scene.items.map((i) => i.id));
  const hasBed = input.requests.some((r) => categoryOf(r.productId) === BED_CATEGORY)
    || input.scene.items.some((i) => categoryOf(i.productId) === BED_CATEGORY);
  const requests = input.requests.map((r): LayoutRequest => {
    const { priority: _p, essential: _e, ...plain } = r;
    if (sceneIds.has(r.itemId)) { out.moved++; return { ...plain, priority: 5, essential: true }; }
    const slot = capture.proposal?.requestSlots[r.itemId];
    // E10a2 review finding 9: pinned is read from the slot id (`p…`) only; a pinned product on an `s…` slot (`pinnedProductId`,
    // which the pipeline's `keep` and E9g `userPinned` also count) is not in the capture. The eval pins nothing (`pinned: []`).
    const pinned = !!slot && slot.slotId.startsWith('p');
    const category = slot?.category ?? categoryOf(r.productId);
    if (hasBed && category === HEADBOARD_CATEGORY && !pinned) { out.headboards.push(r.itemId); return { ...plain, priority: 0, essential: false }; }
    const s = slot ? meta.slots.get(slot.slotId) : undefined;
    if (!s) { out.unfilled++; return plain; }
    out.fromSlot++;
    return { ...plain, priority: s.priority, essential: s.mustHave || pinned };
  });
  return { ...out, input: { ...input, requests } };
}

/** The input without any `priority` / `essential` (spec 4.3.2 `--strip-importance`: the E9 arm of a v2 corpus). */
export function stripImportance(input: LayoutInput): LayoutInput {
  return { ...input, requests: input.requests.map(({ priority: _p, essential: _e, ...r }) => r) };
}

/** The 1-based instance number in a request id `ai-<nonce>-<slot>` or `ai-<nonce>-<slot>-<n>` (1 for a single-instance slot). */
export const instanceOfId = (id: string, slotId: string): number => {
  const m = new RegExp(`-${slotId}-(\\d+)$`).exec(id);
  return m ? Number(m[1]) : 1;
};

export interface DensitySim {
  meta: SlotMeta;
  drop: DensityDrop;
  /** Dropped ids that were solver requests (the rest never reached the solver). */
  droppedRequests: string[];
  /** The solver input without the dropped instances (the input itself when nothing is dropped). */
  input: LayoutInput;
  /** Categories of the dropped instances, and whether any was a must-have or a brief essential. */
  categories: string[];
  mustHaveDropped: number;
  /** References removed from surviving relations, and requests whose anchor went back to their primary one. */
  strippedRefs: number;
  reanchored: number;
  /**
   * SURFACE guests (a lamp on a dropped nightstand) whose only possible anchor is SURFACE: A5, not seeing the host, would have
   * hosted them elsewhere or left them unplaced; which is unknown, so the simulation removes them too (not as `ROOM_FULL`).
   */
  orphanGuests: string[];
}

/** Steps 2-3 of the module comment for one capture, with an explicit cap (calibration) or the pipeline's `densityCapFor`. */
export function simulateDensity(capture: LayoutCaptureFile, input: LayoutInput, meta: SlotMeta, cap?: number): DensitySim {
  const products = input.products;
  const slotOf = (id: string) => capture.proposal?.requestSlots[id];
  const items: DensityItem[] = [];
  const categoryOf = new Map<string, string>();
  const add = (id: string, productId: string, slotId: string, category: string) => {
    const s = meta.slots.get(slotId);
    const pinned = slotId.startsWith('p') || slotId === 'moved';
    items.push({
      id, productId, anchor: (products.get(productId)?.anchorType ?? 'FLOOR') as AnchorType,
      priority: s?.priority ?? 5, instance: instanceOfId(id, slotId), keep: meta.match === 'none' || pinned || (s?.mustHave ?? true),
    });
    categoryOf.set(id, category);
  };
  for (const r of input.requests) {
    const slot = slotOf(r.itemId);
    add(r.itemId, r.productId, slot?.slotId ?? 'moved', slot?.category ?? products.get(r.productId)?.categorySlug ?? '?');
  }
  const requested = new Set(input.requests.map((r) => r.itemId));
  // E10e-a review finding 4: an unplaced entry that was a captured solver request is never re-added, also when the input given
  // here no longer holds it (the simulated capacity guard removed it). Identical to `requested` for every other caller.
  const capturedRequests = new Set(capture.input.requests.map((r) => r.itemId));
  for (const u of capture.proposal?.core.unplaced ?? []) {
    if (!u.itemId || requested.has(u.itemId) || capturedRequests.has(u.itemId)) continue;
    const productId = capture.proposal!.core.slots.find((s) => s.slotId === u.slotId)?.productId;
    if (productId && products.has(productId)) add(u.itemId, productId, u.slotId, u.category);
  }
  // As the pipeline (`fixed`): a moved item is a request, not part of the fixed scene (review finding 10).
  const asRequest = new Set(items.map((i) => i.id));
  const fixedScene = { ...input.scene, items: input.scene.items.filter((i) => !asRequest.has(i.id)) };
  const drop = densityDrops(input.room, fixedScene, products, items, cap ?? densityCapFor(meta.roomType));
  const gone = new Set(drop.dropped);
  const mustHaveDropped = drop.dropped.filter((id) => meta.slots.get(slotOf(id)?.slotId ?? '')?.mustHave).length;
  const base = { meta, drop, categories: drop.dropped.map((id) => categoryOf.get(id) ?? '?').sort(), mustHaveDropped };
  if (gone.size === 0) return { ...base, droppedRequests: [], input, strippedRefs: 0, reanchored: 0, orphanGuests: [] };
  const removed = withoutInstances(input, gone);
  return {
    ...base, droppedRequests: drop.dropped.filter((id) => requested.has(id)), orphanGuests: removed.orphanGuests,
    input: removed.input, strippedRefs: removed.strippedRefs, reanchored: removed.reanchored,
  };
}

/**
 * Step 3 of the module comment, shared by the E9e density drop and the AI-07 E10e-a capacity guard (`capacity-sim.ts`): the input
 * without the instances in `gone` (mutated: surface guests whose only anchor was a removed host are added and listed in
 * `orphanGuests`), every reference to them stripped from the surviving relations, and a request whose `onSurface` / `above` went
 * that way back on its product's primary anchor.
 */
export function withoutInstances(
  input: LayoutInput, gone: Set<string>,
): { input: LayoutInput; strippedRefs: number; reanchored: number; orphanGuests: string[] } {
  const products = input.products;
  const relations = input.relations as { zones?: unknown[]; items: LayoutRelation[] };
  const orphanGuests: string[] = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const r of relations.items) {
      const request = input.requests.find((x) => x.itemId === r.item);
      if (gone.has(r.item) || !r.onSurface || !gone.has(r.onSurface) || !request) continue;
      const allowed = products.get(request.productId)?.allowedAnchors ?? [products.get(request.productId)?.anchorType];
      if (allowed.some((a) => a !== 'SURFACE')) continue;
      gone.add(r.item);
      orphanGuests.push(r.item);
      changed = true;
    }
  }
  let strippedRefs = 0;
  const strip = (r: LayoutRelation): LayoutRelation => {
    const out: Record<string, unknown> = { ...r };
    const cut = (key: string) => { delete out[key]; strippedRefs++; };
    if (r.onSurface && gone.has(r.onSurface)) cut('onSurface');
    if (r.above && gone.has(r.above)) cut('above');
    if (r.facing && gone.has(r.facing)) cut('facing');
    if (r.beside && gone.has(r.beside.itemId)) cut('beside');
    if (r.centeredOn?.type === 'item' && gone.has(r.centeredOn.itemId)) cut('centeredOn');
    if (r.under?.some((id) => gone.has(id))) {
      const kept = r.under.filter((id) => !gone.has(id));
      strippedRefs += r.under.length - kept.length;
      if (kept.length) out.under = kept;
      else delete out.under;
    }
    return out as LayoutRelation;
  };
  const items2 = relations.items.filter((r) => !gone.has(r.item)).map(strip);
  const byItem = new Map(items2.map((r) => [r.item, r]));
  let reanchored = 0;
  const requests: LayoutRequest[] = input.requests.filter((r) => !gone.has(r.itemId)).map((r) => {
    const rel = byItem.get(r.itemId);
    const anchor: AnchorType = rel?.onSurface ? 'SURFACE' : rel?.above ? 'CEILING' : rel?.onWindow ? 'WALL' : (products.get(r.productId)?.anchorType ?? r.anchor);
    if ((r.anchor === 'SURFACE' || r.anchor === 'CEILING') && anchor !== r.anchor) {
      reanchored++;
      return { ...r, anchor };
    }
    return r;
  });
  return { input: { ...input, requests, relations: { ...relations, items: items2 } }, strippedRefs, reanchored, orphanGuests: orphanGuests.sort() };
}
