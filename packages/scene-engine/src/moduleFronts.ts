import type { Part } from './carcass/partFormat';
import { carcassOptionsOf, type CarcassVariant } from './carcass/options';
import type { CarcassLayout } from './carcass/parts';
import type { ModuleCarcassPlan } from './carcass/plan';

/**
 * PRO-V2-13 §13.2: how each front of a built module opens, from its configuration and its parts. Pure. A side nobody has chosen, and nobody is
 * shown, is `UNKNOWN` and not the left on which the generators fall back. Lift-up and flap fronts do not exist in the generators.
 */
export type FrontOpening =
  /** A side hinge; left and right as seen from in front of the door. */
  | { kind: 'SIDE'; side: 'L' | 'R' }
  | { kind: 'BELOW' }
  | { kind: 'SLIDE'; left: boolean; right: boolean }
  | { kind: 'UNKNOWN' };
/** `parts`: the front as it is seen, with its frame and pane; it lies on the plane of their `thicknessAxis`. Drawers and fixed fronts are no entries. */
export interface ModuleFront { key: string; opening: FrontOpening; parts: Part[] }

/** What decides the side of the doors of each kind of module. `MOTION`: the parts say it themselves. */
const DOORS: Record<CarcassVariant, 'OPTION' | 'BIFOLD' | 'BELOW' | 'MOTION' | 'NONE'> = {
  base: 'OPTION', 'base-sink': 'OPTION', 'base-corner-blind': 'OPTION', wall: 'OPTION', tall: 'OPTION', 'tall-oven': 'OPTION', 'tall-fridge': 'OPTION',
  'base-dishwasher': 'BELOW', 'base-corner-l': 'BIFOLD', 'wall-corner': 'BIFOLD',
  'base-oven': 'NONE', 'base-drawer': 'NONE', filler: 'NONE', 'end-panel': 'NONE',
  storage: 'MOTION', 'storage-sliding': 'MOTION', 'storage-corner': 'MOTION', 'storage-filler': 'NONE', 'storage-end-panel': 'NONE',
};
const FRONT_ROLES: ReadonlySet<Part['role']> = new Set(['DOOR', 'GLASS_PANE', 'SLIDING_PANEL', 'MIRROR']);
/** 1 cm: less than this is what the division of the panels leaves over (0.1 mm units). */
const LEAST_TRAVEL = 100;
const SIDE = (side: 'L' | 'R'): FrontOpening => ({ kind: 'SIDE', side });
const UNKNOWN: FrontOpening = { kind: 'UNKNOWN' };

function groupsOf(parts: readonly Part[], keyOf: (p: Part) => string | undefined): Map<string, Part[]> {
  const groups = new Map<string, Part[]>();
  for (const p of parts) {
    const key = p.visible && FRONT_ROLES.has(p.role) ? keyOf(p) : undefined;
    if (key !== undefined) groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  return groups;
}

export function moduleFronts({ config }: ModuleCarcassPlan, { variant, parts }: Pick<CarcassLayout, 'variant' | 'parts'>): ModuleFront[] {
  const rule = variant ? DOORS[variant] : 'NONE';
  if (rule === 'NONE') return [];
  if (rule === 'MOTION') return storageFronts(config.interior, variant === 'storage-corner', parts);
  // `door-1`, and for a glass door its members `door-1-stile-l` … `door-1-glass`.
  const groups = groupsOf(parts, (p) => /^door-[^-]+/.exec(p.key)?.[0]);
  const single = Object.hasOwn(config.options, 'hinge') ? SIDE(carcassOptionsOf(config.options).hinge) : UNKNOWN;
  const left = (g: readonly Part[]) => Math.min(...g.map((p) => p.positionMm[0]));
  /** The doors at one height, from the left to the right. */
  const row = (g: readonly Part[]) => [...groups].filter(([, o]) => o.some((p) => g.some((q) => p.positionMm[1] === q.positionMm[1]))).sort((a, b) => left(a[1]) - left(b[1]));
  return [...groups].map(([key, front]): ModuleFront => {
    if (rule === 'BELOW') return { key, parts: front, opening: { kind: 'BELOW' } };
    // The leaf with the handle folds at the inner corner, the other one hangs at its outer end: for whoever stands in front of each, on the left.
    if (rule === 'BIFOLD') return { key, parts: front, opening: SIDE('L') };
    const doors = row(front);
    return { key, parts: front, opening: doors.length === 1 ? single : SIDE(doors[0]![0] === key ? 'L' : 'R') };
  });
}

function storageFronts(interior: ModuleCarcassPlan['config']['interior'], corner: boolean, parts: readonly Part[]): ModuleFront[] {
  const groups = groupsOf(parts, (p) => p.group);
  return [...groups].flatMap(([key, front]): ModuleFront[] => {
    const motion = front.find((p) => p.motion)?.motion;
    if (!motion || motion.kind === 'slide') return [];
    if (motion.kind === 'track') return [{ key, parts: front, opening: { kind: 'SLIDE', left: motion.min <= -LEAST_TRAVEL, right: motion.max >= LEAST_TRAVEL } }];
    // The panel offers the side only for a bay with a door of its own; the top box over another bay takes the fallback of the generator.
    const top = /^top-b(\d+)-/.exec(key), bay = top && !corner ? interior?.bays[Number(top[1]) - 1] : undefined;
    const open = bay !== undefined && bay.hinge === undefined && !bay.zones.some((z) => z.front === 'DOOR' || z.front === 'GLASS') && !groups.has(`top-b${top![1]}-2`);
    return [{ key, parts: front, opening: open ? UNKNOWN : SIDE(motion.side) }];
  });
}
