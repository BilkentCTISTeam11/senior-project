import {
  BaseboardSchema,
  DEFAULT_BASEBOARD_THICKNESS,
  MaterialRefSchema,
  type Baseboard,
  type MaterialRef,
  type SceneDocument,
} from '@keyif/scene-schema';

/**
 * P3-7 S6 (docs/tasks/mobile/P3-7-home-wide-design.md §5.2): the pure finish operations of a bulk "apply to several rooms" write. One op is applied
 * to ONE room's `SceneDocument`; the API runs it per target design inside one transaction and the web previews it with the same function.
 *
 * Only the room's own finish fields move: the floor, the default wall, the ceiling, the baseboard. Zone floors (`designZones`) keep their own
 * finish; they are counted (`zonesKept`) so the confirmation dialog can say so. Explicit per-wall finishes (`walls`) are not touched either: the op
 * is "the default wall".
 *
 * The inverse is the same op family in its restore form: `{kind, restore}` puts back the value the field had (`null` = the field was absent).
 */

export const HOME_DESIGN_OP_KINDS = ['SET_FLOOR', 'SET_DEFAULT_WALL', 'SET_CEILING', 'SET_BASEBOARD'] as const;
export type HomeDesignOpKind = (typeof HOME_DESIGN_OP_KINDS)[number];

/** The value a field had before an op; `null` = the (optional) field was absent. Floor and wall always exist. */
export type HomeDesignPrevious = MaterialRef | Baseboard | null;

/** Set a finish. The material is a `MaterialRef`; for the baseboard it is merged into the room's baseboard (height, thickness, profile and per-wall overrides stay). */
export interface HomeDesignSetOp {
  kind: HomeDesignOpKind;
  value: MaterialRef;
}
/** Put a previous field value back (the inverse of a set; `null` removes an optional field). */
export interface HomeDesignRestoreOp {
  kind: HomeDesignOpKind;
  restore: HomeDesignPrevious;
}
export type HomeDesignOp = HomeDesignSetOp | HomeDesignRestoreOp;

export interface HomeDesignOpOptions {
  /** `material-color-v1`: a set with `colorHex` is refused when false. A restore is exempt (it puts back stored content). */
  allowColorHex: boolean;
}

/**
 * Per room, exactly what an op leaves alone because it has its own finish: `zones` (design zones of the op's family with a `finish`), `walls`
 * (explicit per-wall finishes), `structures` (`structureFinishes`) and `baseboardOverrides` (per-wall baseboard overrides with their own `style`).
 */
export interface HomeDesignKept {
  zones: number;
  walls: number;
  structures: number;
  baseboardOverrides: number;
}

export type HomeDesignOpResult =
  | {
      ok: true;
      scene: SceneDocument;
      /** The field's value before the op, for the inverse. */
      previous: HomeDesignPrevious;
      /** What the op left untouched because it carries its own finish (see `HomeDesignKept`). */
      kept: HomeDesignKept;
      /** The sum of `kept` (compatibility with the first answer shape, which counted zone floors only). */
      zonesKept: number;
      /** False when the field already held exactly this value. */
      changed: boolean;
    }
  | { ok: false; code: 'INVALID_OP' | 'INVALID_MATERIAL' | 'INVALID_BASEBOARD' | 'COLOR_NOT_ALLOWED'; message: string };

const FIELD = { SET_FLOOR: 'floor', SET_DEFAULT_WALL: 'defaultWall', SET_CEILING: 'ceiling', SET_BASEBOARD: 'baseboard' } as const;
const REQUIRED: Record<HomeDesignOpKind, boolean> = { SET_FLOOR: true, SET_DEFAULT_WALL: true, SET_CEILING: false, SET_BASEBOARD: false };
const ZONE_KINDS: Record<HomeDesignOpKind, readonly string[]> = {
  SET_FLOOR: ['FLOOR_ZONE'],
  SET_DEFAULT_WALL: ['WALL_ZONE'],
  SET_CEILING: ['CEILING_PRESET', 'CEILING_ZONE'],
  SET_BASEBOARD: [],
};
export const DEFAULT_BASEBOARD_HEIGHT = 0.1;

const refuse = (code: Extract<HomeDesignOpResult, { ok: false }>['code'], message: string): HomeDesignOpResult => ({ ok: false, code, message });

/** The inverse of an op that reported `previous`: the same family, restoring that value. */
export function inverseHomeDesignOp(kind: HomeDesignOpKind, previous: HomeDesignPrevious): HomeDesignRestoreOp {
  return { kind, restore: previous };
}

export function applyHomeDesignOp(scene: SceneDocument, op: HomeDesignOp, options: HomeDesignOpOptions): HomeDesignOpResult {
  const kind = (op as { kind?: unknown })?.kind;
  if (typeof kind !== 'string' || !(HOME_DESIGN_OP_KINDS as readonly string[]).includes(kind)) return refuse('INVALID_OP', 'Unknown operation.');
  const k = kind as HomeDesignOpKind;
  const field = FIELD[k];
  const previous = ((scene as unknown as Record<string, unknown>)[field] ?? null) as HomeDesignPrevious;
  const isRestore = 'restore' in (op as object) && !('value' in (op as object));
  const isSet = 'value' in (op as object);
  if (!isRestore && !isSet) return refuse('INVALID_OP', 'The operation needs a value or a restore.');

  let next: MaterialRef | Baseboard | null;
  if (isRestore) {
    const restore = (op as HomeDesignRestoreOp).restore;
    if (restore === null) {
      if (REQUIRED[k]) return refuse('INVALID_OP', 'The floor and the default wall always exist.');
      next = null;
    } else {
      const parsed = k === 'SET_BASEBOARD' ? BaseboardSchema.safeParse(restore) : MaterialRefSchema.safeParse(restore);
      if (!parsed.success) return refuse(k === 'SET_BASEBOARD' ? 'INVALID_BASEBOARD' : 'INVALID_MATERIAL', 'The value to restore is not valid.');
      next = parsed.data;
    }
  } else {
    const parsed = MaterialRefSchema.safeParse((op as HomeDesignSetOp).value);
    if (!parsed.success) return refuse('INVALID_MATERIAL', 'The material is not valid.');
    const value = parsed.data;
    if (value.colorHex !== undefined) {
      if (k === 'SET_BASEBOARD') return refuse('COLOR_NOT_ALLOWED', 'A baseboard colour is not available.');
      if (!options.allowColorHex) return refuse('COLOR_NOT_ALLOWED', 'Free colours are not available.');
    }
    if (k === 'SET_BASEBOARD') {
      const board = baseboardWith((scene.baseboard ?? null) as Baseboard | null, value);
      const checked = BaseboardSchema.safeParse(board);
      if (!checked.success) return refuse('INVALID_BASEBOARD', 'The baseboard is not valid.');
      next = checked.data;
    } else next = value;
  }

  const changed = JSON.stringify(previous) !== JSON.stringify(next);
  let out: SceneDocument;
  if (next === null) {
    const { [field]: _removed, ...rest } = scene as unknown as Record<string, unknown>;
    out = rest as unknown as SceneDocument;
  } else out = { ...scene, [field]: next } as SceneDocument;
  const kept = keptOf(scene, k);
  return {
    ok: true,
    scene: out,
    previous: previous === null ? null : structuredClone(previous),
    kept,
    zonesKept: kept.zones + kept.walls + kept.structures + kept.baseboardOverrides,
    changed,
  };
}

/** The room's baseboard with a new material: look fields of the old material are replaced, the rest (height, thickness, profile, wallOverrides) stays. */
function baseboardWith(existing: Baseboard | null, value: MaterialRef): Baseboard {
  const { productId: _p, variantId: _v, matchFloor: _m, key: _k, ...kept } = existing ?? ({} as Partial<Baseboard>);
  return {
    height: DEFAULT_BASEBOARD_HEIGHT,
    ...(existing ? {} : { thickness: DEFAULT_BASEBOARD_THICKNESS }),
    ...kept,
    key: value.key,
    ...(value.productId !== undefined ? { productId: value.productId } : {}),
    ...(value.variantId !== undefined ? { variantId: value.variantId } : {}),
  } as Baseboard;
}

function keptOf(scene: SceneDocument, kind: HomeDesignOpKind): HomeDesignKept {
  const kinds = ZONE_KINDS[kind];
  const zones = (scene.designZones ?? []).filter((z) => kinds.includes(z.kind) && (z as { finish?: unknown }).finish !== undefined).length;
  return {
    zones,
    walls: kind === 'SET_DEFAULT_WALL' ? (scene.walls ?? []).length : 0,
    structures: kind === 'SET_DEFAULT_WALL' ? (scene.structureFinishes ?? []).length : 0,
    baseboardOverrides: kind === 'SET_BASEBOARD' ? (scene.baseboard?.wallOverrides ?? []).filter((o) => o.style !== undefined).length : 0,
  };
}
