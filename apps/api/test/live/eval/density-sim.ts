import type { LayoutInput, LayoutRelation, LayoutRequest } from '@keyif/scene-engine';
import type { AnchorType, RoomDocument } from '@keyif/scene-schema';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { densityCapFor, densityDrops, type DensityDrop, type DensityItem } from '../../../src/ai/propose/density';
import { planSlots } from '../../../src/ai/propose/slots';
import { safeNote } from '../../../src/ai/propose/sanitize';
import { trimBrief, type Brief } from '../../../src/ai/propose/stages/brief';
import type { LayoutCaptureFile } from './layout-capture';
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
}

const keyOf = (categories: Iterable<string>): string => [...new Set(categories)].sort().join('|');

export class BriefIndex {
  private readonly byKey = new Map<string, Brief[]>();
  constructor(dir: string = join(outRoot(), 'brief-cache')) {
    if (!existsSync(dir)) return;
    for (const name of readdirSync(dir).filter((f) => f.endsWith('.json')).sort()) {
      try {
        const brief = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Brief;
        if (!Array.isArray(brief.slots)) continue;
        const key = keyOf(brief.slots.map((s) => s.category));
        this.byKey.set(key, [...(this.byKey.get(key) ?? []), brief]);
      } catch { /* a corrupt entry is skipped */ }
    }
  }

  /** The slot metadata of a capture (see the module comment, step 1). */
  metaOf(capture: LayoutCaptureFile): SlotMeta {
    const core = capture.proposal?.core;
    const none: SlotMeta = { roomType: null, slots: new Map(), match: 'none' };
    if (!core) return none;
    const instances = new Map<string, number>();
    for (const [, s] of Object.entries(capture.proposal!.requestSlots)) instances.set(s.slotId, (instances.get(s.slotId) ?? 0) + 1);
    const found: { brief: Brief; plan: ReturnType<typeof planSlots> }[] = [];
    for (const brief of this.byKey.get(keyOf(core.slots.map((s) => s.category))) ?? []) {
      let plan: ReturnType<typeof planSlots>;
      try {
        plan = planSlots({ brief: trimBrief(brief).brief, room: capture.input.room as RoomDocument, pinnedCategories: new Set(), maxNewItems: MAX_NEW_ITEMS });
      } catch { continue; }
      const planned = new Map(plan.slots.map((s) => [s.slotId, s]));
      const droppedIds = new Set(plan.dropped.map((d) => d.slotId));
      const same = core.slots.length === plan.slots.length + plan.dropped.filter((d) => !planned.has(d.slotId)).length
        && core.slots.every((s) => {
          const p = planned.get(s.slotId);
          if (!p) return droppedIds.has(s.slotId);
          const n = instances.get(s.slotId) ?? 0;
          return p.category === s.category && (p.kind !== 'OBJECT' || p.openingId !== undefined || n === 0 || n === p.count);
        });
      if (same) found.push({ brief, plan });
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
    return { roomType: found[0]!.brief.roomType, slots, match: agree ? 'exact' : 'ambiguous' };
  }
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
  for (const u of capture.proposal?.core.unplaced ?? []) {
    if (!u.itemId || requested.has(u.itemId)) continue;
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
  return {
    ...base, droppedRequests: drop.dropped.filter((id) => requested.has(id)), orphanGuests: orphanGuests.sort(),
    input: { ...input, requests, relations: { ...relations, items: items2 } }, strippedRefs, reanchored,
  };
}
