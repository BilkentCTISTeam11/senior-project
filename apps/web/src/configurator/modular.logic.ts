import {
  addFreeModule,
  appendModule,
  chainOrder,
  compositionBounds,
  compositionDimensions,
  compositionFreeModules,
  compositionFromChain,
  compositionIssues,
  compositionToChain,
  effectiveFinish,
  FREE_MODULE_GAP,
  isFreeMember,
  layoutComposition,
  modularCatalogOf,
  modularMappingKey,
  presetToComposition,
  roundPose,
  selfOverlaps,
  withFreeModules,
  type ChainFinishFallback,
  type CompositionDraft,
  type ModularCatalog,
  type ModularMapping,
  type PlacementIssue,
} from '@keyif/scene-engine';
import { decodeComposeDraft, encodeComposeDraft, type CompositionPose, type ModularSystemRevPayload, type PlacedItem } from '@keyif/scene-schema';
import type { ModularPublicMapping, ModularPublicView } from './modular.api';

/** What the configurator works from: one ACTIVE system, its current revision and the mapping the reader may see. */
export interface ConfiguratorData {
  system: ModularPublicView['system'];
  rev: ModularSystemRevPayload;
  catalog: ModularCatalog;
  /** Engine mapping: only rows whose variant (if any) is available, so the engine never offers a finish the server refuses. */
  mapping: ModularMapping;
  targets: ReadonlyMap<string, ModularPublicMapping>;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;

/** The data of a public read, or null when the payload does not parse (the page then shows "not available"). */
export function buildConfiguratorData(view: ModularPublicView): ConfiguratorData | null {
  const rows = view.mapping.filter((row) => row.variant === null || row.variant.available);
  const catalog = modularCatalogOf({
    // MOD-9c: the kind travels into the engine entry, so the editor's addComposition orients a storage group (9b).
    systems: [{ id: view.system.id, status: 'ACTIVE', kind: view.system.kind, vendorId: '', currentRev: view.system.currentRev }],
    revisions: [{ systemId: view.system.id, rev: view.system.currentRev, payload: view.payload }],
    mapping: rows.map((row) => ({
      systemId: view.system.id,
      moduleKey: row.moduleKey,
      finishKey: row.finishKey,
      productId: row.product.id,
      variantId: row.variant?.id ?? null,
    })),
  });
  const entry = catalog.get(view.system.id);
  const rev = entry?.revisions.get(view.system.currentRev);
  if (!entry || !rev || rev.presets.length === 0) return null;
  return {
    system: view.system,
    rev,
    catalog,
    mapping: entry.mapping,
    targets: new Map(rows.map((row) => [modularMappingKey(row.moduleKey, row.finishKey), row])),
  };
}

/** A deterministic id minter (`m1`, `m2`, …); real ids are minted when the group is placed (3b). */
export function counterIds(prefix = 'm'): () => string {
  let n = 0;
  return () => `${prefix}${++n}`;
}

export { labelOf } from './labelOf';

type Comp = CompositionDraft;

/** The mapped product of a module in its effective finish. */
export const targetOf = (comp: Pick<Comp, 'finishKey'>, module: Comp['modules'][number], data: ConfiguratorData) =>
  data.targets.get(modularMappingKey(module.moduleKey, effectiveFinish(comp, module)));

/**
 * The price of the group: every member's `price + variant.priceDelta`, each rounded to 2 decimals and summed, the same
 * per-item figure `summarizeCost` computes (no discount, D5). `unpriced` counts members without a mapped product.
 */
export function priceOf(comp: Comp, data: ConfiguratorData): { total: number; unpriced: number } {
  let total = 0;
  let unpriced = 0;
  for (const module of comp.modules) {
    const target = targetOf(comp, module, data);
    if (!target) unpriced += 1;
    else total = round2(total + round2(target.product.price + (target.variant?.priceDelta ?? 0)));
  }
  return { total, unpriced };
}

/** The draft as a scene holding only itself, with member items at the laid-out transforms. */
export function draftScene(comp: Comp, data: ConfiguratorData) {
  const layout = layoutComposition(comp, data.rev);
  const composition = { ...comp, systemId: data.system.id, systemRev: data.system.currentRev };
  const items: PlacedItem[] = comp.modules.map((module) => {
    const t = layout.ok ? layout.transforms.get(module.itemId) : undefined;
    const target = targetOf(comp, module, data);
    return {
      id: module.itemId,
      productId: target?.product.id ?? 'unmapped',
      variantId: target?.variant?.id ?? null,
      assetVersion: 1,
      position: { x: t?.x ?? 0, y: 0, z: t?.z ?? 0 },
      rotationY: t?.rotationY ?? 0,
      anchor: 'FLOOR',
      origin: 'MANUAL',
      compositionId: comp.id,
    } as PlacedItem;
  });
  return { items, compositions: [composition] };
}

/** `compositionIssues` of the draft alone: layout, self-overlap, open end and finish mapping (room rules run after placing). */
export function draftIssues(comp: Comp, data: ConfiguratorData): PlacementIssue[] {
  return compositionIssues(draftScene(comp, data), data.catalog, undefined, {
    visibleProductIds: new Set([...data.targets.values()].map((row) => row.product.id)),
  });
}

export interface MemberView {
  itemId: string;
  moduleKey: string;
  x: number;
  z: number;
  rotationY: number;
  width: number;
  depth: number;
  /** MOD-9c: the mapped product's height in the module's current finish, metres (`PREVIEW_BOX_HEIGHT` when unknown). */
  height: number;
  glbUrl: string | null;
  corners: [number, number][];
}

/** MOD-9c: the placeholder box height when a module has no mapped product (or the product has no height), metres. */
export const PREVIEW_BOX_HEIGHT = 0.8;

/** The height of a module in its effective finish: the mapped product's catalogue height, else `PREVIEW_BOX_HEIGHT`. */
export function memberHeight(comp: Pick<Comp, 'finishKey'>, module: Comp['modules'][number], data: ConfiguratorData): number {
  const height = targetOf(comp, module, data)?.product.height;
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? height : PREVIEW_BOX_HEIGHT;
}

/** Members at their laid-out transforms (the group at the origin); empty when the draft does not lay out. */
export function memberViews(comp: Comp, data: ConfiguratorData): { members: MemberView[]; rect: { minX: number; minZ: number; maxX: number; maxZ: number } | null } {
  const bounds = compositionBounds(comp, data.rev);
  if (!bounds) return { members: [], rect: null };
  const members = comp.modules.map((module): MemberView => {
    const box = bounds.members.get(module.itemId)!;
    const target = targetOf(comp, module, data);
    return {
      itemId: module.itemId,
      moduleKey: module.moduleKey,
      x: box.cx,
      z: box.cz,
      rotationY: box.rotationY,
      width: box.width,
      depth: box.depth,
      height: memberHeight(comp, module, data),
      glbUrl: target ? (target.product.mobileGlb ?? target.product.glb) : null,
      corners: box.corners as [number, number][],
    };
  });
  return { members, rect: bounds.rect };
}

/**
 * The camera's refit key: the floor rectangle (sofas: exactly today's key) plus, with `showHeight`, the tallest member, so a
 * finish whose product is taller re-frames the view (MOD-9c).
 */
export function previewSignature(rect: { minX: number; minZ: number; maxX: number; maxZ: number } | null, members: readonly Pick<MemberView, 'height'>[], showHeight = false): string {
  if (!rect) return 'none';
  const key = [rect.minX, rect.minZ, rect.maxX, rect.maxZ].map((n) => n.toFixed(2)).join(',');
  return showHeight ? `${key},${Math.max(0, ...members.map((m) => m.height)).toFixed(2)}` : key;
}

/** The preview's base camera margin (drei `Bounds`). */
export const PREVIEW_FIT_MARGIN = 1.5;

/**
 * MOD-9d: the camera margin of the preview. drei's `Bounds` sets the distance from the LONGEST axis of the group's box, which
 * frames a long row well but cuts a compact tall group (a storage corner, about as tall as it is wide and deep) and its height
 * label: seen from the corner such a box spans its diagonal. The margin grows with diagonal / longest axis once that passes
 * 1.25 (the mixed row, which fits). Sofa previews (no height line) keep the base margin unchanged.
 */
export function previewFitMargin(rect: { minX: number; minZ: number; maxX: number; maxZ: number } | null, members: readonly Pick<MemberView, 'height'>[], showHeight = false): number {
  if (!rect || !showHeight) return PREVIEW_FIT_MARGIN;
  const width = rect.maxX - rect.minX;
  const depth = rect.maxZ - rect.minZ;
  const height = Math.max(0, ...members.map((m) => m.height));
  const longest = Math.max(width, depth, height);
  if (!(longest > 0)) return PREVIEW_FIT_MARGIN;
  return PREVIEW_FIT_MARGIN * Math.max(1, Math.hypot(width, depth, height) / longest / 1.25);
}

/**
 * The modules in path order, read left to right: the order of `compositionToChain(comp, rev)`, the one the `?compose=` codec
 * uses, so the strip and the shared link agree. Falls back to the stored path (`chainOrder`) when the chain is broken.
 */
export function orderedChain(comp: Comp, rev: ConfiguratorData['rev']) {
  const path = chainOrder(comp);
  const chain = compositionToChain(comp, rev);
  if (!chain || chain.length !== path.length) return path;
  const same = (list: typeof path) => list.every((m, i) => m.moduleKey === chain[i]!.moduleKey && m.finishKey === chain[i]!.finishKey);
  return same(path) || !same([...path].reverse()) ? path : [...path].reverse();
}

export type EndSide = 'start' | 'end';

/** The two ends of the chain (one end for a single module: new modules go to its free connector, on the right). */
export function chainEnds(comp: Comp, rev: ConfiguratorData['rev']): { start: string | null; end: string } {
  const order = orderedChain(comp, rev);
  const first = order[0]!.itemId;
  const last = order[order.length - 1]!.itemId;
  return { start: first === last ? null : first, end: last };
}

export interface Candidate {
  moduleKey: string;
  /** Present when the module fits the connector but cannot be added: `max-modules`, `unmapped-module`, `overlap`, `layout`. */
  disabled?: string;
}

/**
 * The modules the "+" at `atItemId` offers: `appendModule` dry-runs. A module whose connectors do not fit is left out; one
 * that fits but cannot be added (cap, no mapping, self-overlap) is listed disabled with the reason.
 */
export function candidatesAt(comp: Comp, data: ConfiguratorData, atItemId: string): Candidate[] {
  const out: Candidate[] = [];
  for (const def of data.rev.modules) {
    if (def.free) continue;
    const result = appendModule(comp, data.rev, atItemId, def.key, data.mapping, () => 'dry');
    if (!result.ok) {
      if (result.reason !== 'no-join' && result.reason !== 'unknown-module') out.push({ moduleKey: def.key, disabled: result.reason });
      continue;
    }
    const bounds = compositionBounds(result.comp, data.rev);
    if (!bounds) out.push({ moduleKey: def.key, disabled: 'layout' });
    else if (selfOverlaps(bounds).length > 0) out.push({ moduleKey: def.key, disabled: 'overlap' });
    else out.push({ moduleKey: def.key });
  }
  return out;
}

/**
 * MOD-7 7a-2: the skipped modules of a group-finish swap that are worth a "N modülde yok" notice. A module that is mapped
 * in exactly one finish could never follow any group finish (Elvas: one colour per module type), so it is not counted.
 */
export function noticeableSkips(comp: Comp, skipped: readonly string[], data: Pick<ConfiguratorData, 'rev' | 'mapping'>): number {
  const finishesOf = (moduleKey: string) => data.rev.finishes.filter((f) => data.mapping.has(modularMappingKey(moduleKey, f.key))).length;
  return skipped.filter((itemId) => {
    const module = comp.modules.find((m) => m.itemId === itemId);
    return module !== undefined && finishesOf(module.moduleKey) > 1;
  }).length;
}

/**
 * The first draft: with `from` (a product id) the first preset containing a module that product maps to, in the finish it
 * is mapped in; otherwise the first preset that builds in the first finish. Null when no preset builds.
 * MOD-8: `finish` (a series card's colour dot, `?finish=`) is tried across all presets in order before that default: the
 * first preset whose every chain module is mapped in it (the API's "builds a preset" rule for the card's colours, §6.8).
 * It is ignored when `from` names one of this system's products (precedence `compose` > `from` > `finish`), when it is
 * not a finish of the revision, or when no preset builds in it.
 */
export function initialDraft(data: ConfiguratorData, ids: () => string, from?: string | null, finish?: string | null): Comp | null {
  const hit = from ? [...data.targets.values()].find((row) => row.product.id === from) : undefined;
  if (!hit && finish && data.rev.finishes.some((f) => f.key === finish))
    for (const preset of data.rev.presets) {
      if (!preset.chain.every((moduleKey) => data.mapping.has(modularMappingKey(moduleKey, finish)))) continue;
      const built = presetToComposition(data.rev, preset.key, finish, data.mapping, ids);
      if (built.ok) return built.comp;
    }
  const finishes = [...new Set([...(hit ? [hit.finishKey] : []), ...data.rev.finishes.map((f) => f.key)])];
  const presets = data.rev.presets.filter((p) => !hit || p.chain.includes(hit.moduleKey));
  for (const preset of [...presets, ...data.rev.presets.filter((p) => !presets.includes(p))])
    for (const finish of finishes) {
      const built = presetToComposition(data.rev, preset.key, finish, data.mapping, ids);
      if (built.ok) return built.comp;
    }
  return null;
}

/** The product a "Odaya yerleştir" asks the room chooser to place: the first module's mapped product. */
export function placeProductId(comp: Comp, data: ConfiguratorData): string | null {
  const first = orderedChain(comp, data.rev)[0];
  return first ? (targetOf(comp, first, data)?.product.id ?? null) : null;
}

/** The `?compose=` value of a draft: system, revision, group finish and the modules in chain order. */
export function composeParamOf(comp: Comp, data: ConfiguratorData): string | null {
  const chain = compositionToChain(comp, data.rev);
  // MOD-7 7b: free members (ottomans) as `o`, posed in the frame of the chain's first module, the turn in whole degrees.
  const free = compositionFreeModules(comp, data.rev);
  if (!chain || !free) return null;
  try {
    return encodeComposeDraft({
      s: data.system.id,
      r: data.system.currentRev,
      f: comp.finishKey,
      m: chain.map((c) => (c.finishKey === undefined ? [c.moduleKey] : [c.moduleKey, c.finishKey])),
      ...(free.length
        ? { o: free.map((e) => [e.moduleKey, e.pose.x, e.pose.z, e.finishKey ?? null, toDegrees(e.pose.rotationY)] as [string, number, number, string | null, number]) }
        : {}),
    });
  } catch {
    return null;
  }
}

/** Radians as whole degrees in (−180, 180] (the `?compose=` turn of a free member). */
export function toDegrees(rad: number): number {
  const deg = Math.round((rad * 180) / Math.PI) % 360;
  const wrapped = deg > 180 ? deg - 360 : deg <= -180 ? deg + 360 : deg;
  return wrapped || 0;
}

/**
 * Overall size and legs of the draft, or null when it does not lay out (the engine returns zeros then). MOD-9c: `height` is
 * the tallest member's `memberHeight` (shown for STORAGE only).
 */
export function dimensionsOf(comp: Comp, data: ConfiguratorData): { width: number; depth: number; height: number; legs: number[] } | null {
  const d = compositionDimensions(comp, data.rev);
  if (!(d.width > 0 && d.depth > 0)) return null;
  const height = comp.modules.reduce((max, module) => Math.max(max, memberHeight(comp, module, data)), 0);
  return { ...d, height: height || PREVIEW_BOX_HEIGHT };
}

/** What `compositionFromChain` refuses, plus the `?compose=` decode reasons, are all text keys of `configurator.reasons`. */
export function restoreDraft(
  data: ConfiguratorData,
  raw: string,
  ids: () => string,
): { ok: true; comp: Comp; dropped: number; fallbacks: ChainFinishFallback[] } | { ok: false; reason: string } {
  const decoded = decodeComposeDraft(raw);
  if (!decoded.ok) return { ok: false, reason: `compose-${decoded.reason}` };
  const { draft } = decoded;
  // `s` is resolved only through the ACTIVE public read this page already made: a draft of another system is refused.
  if (draft.s !== data.system.id) return { ok: false, reason: 'compose-system' };
  const built = compositionFromChain(
    data.rev,
    draft.m.map(([moduleKey, finishKey]) => ({ moduleKey, ...(finishKey !== undefined ? { finishKey } : {}) })),
    draft.f,
    data.mapping,
    ids,
  );
  if (!built.ok) return built;
  // MOD-7 7b: the free members go back where they stood relative to the first module; those the revision refuses are dropped.
  const free = (draft.o ?? []).map((entry) => {
    const [moduleKey, x, z, finishKey, deg] = entry as [string, number, number, (string | null)?, number?];
    return { moduleKey, ...(finishKey != null ? { finishKey } : {}), pose: { x, z, rotationY: ((deg ?? 0) * Math.PI) / 180 } };
  });
  const withFree = withFreeModules(built.comp, data.rev, free, data.mapping, ids);
  if (!withFree) return { ok: true, comp: built.comp, dropped: built.dropped.length + free.length, fallbacks: built.fallbacks };
  return {
    ok: true,
    comp: withFree.comp,
    dropped: built.dropped.length + withFree.dropped.length,
    fallbacks: [...built.fallbacks, ...withFree.fallbacks],
  };
}

// ───────────────────────────── MOD-7 7b free modules (ottoman) ─────────────────────────────

export type FreeDirection = 'left' | 'front' | 'right';

/** The revision's free module definitions (OTTOMAN, `free: true`), in revision order. */
export const freeModuleDefs = (rev: ConfiguratorData['rev']) => rev.modules.filter((m) => m.free === true);

/** MOD-7 7b-3: the 2 m bound and its distance live in the engine (shared with the editor's pose drag). */
export { FREE_MAX_DISTANCE, freeDistance } from '@keyif/scene-engine';

/** Whether the member `itemId` overlaps another member (or the draft does not lay out). */
export function overlapsAny(comp: Comp, rev: ConfiguratorData['rev'], itemId: string): boolean {
  const bounds = compositionBounds(comp, rev);
  return !bounds || selfOverlaps(bounds).some((pair) => pair.includes(itemId));
}

/**
 * The pose (anchor frame, unturned) that puts the free member `itemId` centred in front of the sofa (`front`, the engine's
 * default pose) or beside the left/right end of the chain (`left`/`right`), `FREE_MODULE_GAP` from the joined members: left
 * and right sit beyond the joined members' x extent, level with the end module, so they never overlap a joined module.
 * Null for an unknown or joined member, or when the joined members do not lay out.
 */
export function freePlacement(comp: Comp, data: Pick<ConfiguratorData, 'rev' | 'mapping'>, itemId: string, direction: FreeDirection): CompositionPose | null {
  const member = comp.modules.find((m) => m.itemId === itemId);
  const def = member && data.rev.modules.find((m) => m.key === member.moduleKey);
  if (!member || !def || !isFreeMember(member)) return null;
  const joined: Comp = { ...comp, position: { x: 0, z: 0 }, rotationY: 0, modules: comp.modules.filter((m) => !isFreeMember(m)) };
  if (direction === 'front') {
    const added = addFreeModule(joined, data.rev, member.moduleKey, data.mapping, () => itemId);
    return added.ok ? added.comp.modules[added.comp.modules.length - 1]!.pose! : null;
  }
  const bounds = compositionBounds(joined, data.rev);
  if (!bounds) return null;
  const path = orderedChain(joined, data.rev);
  const end = bounds.members.get((direction === 'left' ? path[0] : path[path.length - 1])!.itemId)!;
  const half = def.footprint.w / 2 + FREE_MODULE_GAP;
  const x = direction === 'left' ? bounds.rect.minX - half : bounds.rect.maxX + half;
  return roundPose({ x, z: end.cz, rotationY: 0 });
}
