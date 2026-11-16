import { MODULAR_FOOTPRINT_TOLERANCE, defaultConnectors, modularMappingKey, validateModularRevPayload } from '@keyif/scene-engine';
import { MODULE_TYPES_BY_KIND, type ModularConnector, type ModularFinish, type ModularModule, type ModularModuleType, type ModularPreset, type ModularSystemKind, type ModularSystemRevPayload } from '@keyif/scene-schema';
import type { ModularMappingRow, PutModularMappingBody } from './modular.api';

/**
 * MOD-2 pure logic: the revision draft (form and JSON views over one payload), connector nudge, footprint deltas and the
 * mapping change set. Connector positions are never computed here: they come from the engine's `defaultConnectors`.
 */

export interface RevDraft {
  payloadVersion: 1;
  modules: ModularModule[];
  finishes: ModularFinish[];
  presets: ModularPreset[];
  rules: { maxModules: number; openEnd: ModularSystemRevPayload['rules']['openEnd'] };
}

export const MODULE_TYPES: ModularModuleType[] = ['ARM_LEFT', 'ARM_RIGHT', 'ARMLESS', 'CORNER', 'CORNER_SOFA_LEFT', 'CORNER_SOFA_RIGHT', 'CHAISE', 'CONSOLE', 'OTTOMAN'];

/**
 * MOD-9c: the module types the admin type select offers for a system of `kind` (`MODULE_TYPES_BY_KIND`). A module whose
 * stored type is outside the list (a hand-edited JSON) keeps it as an extra option so the select still shows its value.
 */
export function moduleTypesFor(kind: ModularSystemKind, current?: ModularModuleType): readonly ModularModuleType[] {
  const types = MODULE_TYPES_BY_KIND[kind];
  return current !== undefined && !types.includes(current) ? [...types, current] : types;
}

/** MOD-9c: the connector profile a module type starts with: `storage` for the storage types, `seat` for every sofa type. */
export const defaultProfileFor = (type: ModularModuleType): string => (MODULE_TYPES_BY_KIND.STORAGE.includes(type) ? 'storage' : 'seat');

/** MOD-9c: the type of a new module row: an armless seat for a sofa system, a unit for a storage system. */
export const defaultModuleTypeFor = (kind: ModularSystemKind): ModularModuleType => (kind === 'STORAGE' ? 'UNIT' : 'ARMLESS');
export const NUDGE_MAX_M = 0.1;
/** The mapping footprint rule of MOD-1b §4: ≤ 1 cm per axis, plus float noise. The engine's constant (MOD-7 7a-5). */
export const FOOTPRINT_TOLERANCE = MODULAR_FOOTPRINT_TOLERANCE + 1e-9;

export const emptyDraft = (): RevDraft => ({ payloadVersion: 1, modules: [], finishes: [], presets: [], rules: { maxModules: 8, openEnd: 'WARN' } });

// ───────────────────────── units ─────────────────────────

export const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
/** Centimetres typed in the form → metres stored (rounded to 1e-4). */
export const cmToM = (cm: number): number => round4(cm / 100);
/** Metres stored → centimetres shown (0.01 cm resolution). */
export const mToCm = (m: number): number => Math.round(m * 1e4) / 100;
const round1 = (n: number): number => Math.round(n * 10) / 10 || 0;
const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

// ───────────────────────── JSON view ─────────────────────────

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export type ParsedJson = { ok: true; value: unknown } | { ok: false; line: number; column: number; message: string };

/** Offset of the first syntax error of a JSON text (the engine's own messages carry no position), or -1 when it is valid. */
function jsonErrorOffset(text: string): number {
  let i = 0;
  const end = text.length;
  const ws = () => {
    while (i < end && ' \t\n\r'.includes(text[i]!)) i += 1;
  };
  const lit = (word: string) => {
    for (const ch of word) {
      if (text[i] !== ch) throw i;
      i += 1;
    }
  };
  const str = () => {
    i += 1;
    for (;;) {
      const c = text[i];
      if (c === undefined) throw end;
      if (c === '"') {
        i += 1;
        return;
      }
      if (c < ' ') throw i;
      if (c !== '\\') {
        i += 1;
        continue;
      }
      const n = text[i + 1];
      if (n === 'u') {
        if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) throw i;
        i += 6;
      } else if (n !== undefined && '"\\/bfnrt'.includes(n)) i += 2;
      else throw Math.min(i + 1, end);
    }
  };
  const num = () => {
    const m = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(i));
    if (!m) throw i;
    i += m[0].length;
  };
  const value = (): void => {
    ws();
    const c = text[i];
    if (c === undefined) throw end;
    if (c === '{') {
      i += 1;
      ws();
      if (text[i] === '}') return void (i += 1);
      for (;;) {
        ws();
        if (text[i] !== '"') throw Math.min(i, end);
        str();
        ws();
        if (text[i] !== ':') throw Math.min(i, end);
        i += 1;
        value();
        ws();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === '}') return void (i += 1);
        throw Math.min(i, end);
      }
    } else if (c === '[') {
      i += 1;
      ws();
      if (text[i] === ']') return void (i += 1);
      for (;;) {
        value();
        ws();
        if (text[i] === ',') {
          i += 1;
          continue;
        }
        if (text[i] === ']') return void (i += 1);
        throw Math.min(i, end);
      }
    } else if (c === '"') str();
    else if (c === 't') lit('true');
    else if (c === 'f') lit('false');
    else if (c === 'n') lit('null');
    else num();
  };
  try {
    value();
    ws();
    return i < end ? i : -1;
  } catch (at) {
    return typeof at === 'number' ? at : -1;
  }
}

/** Parse the JSON view's text; a syntax error reports its 1-based line and column. */
export function parseDraftJson(text: string): ParsedJson {
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    const at = Math.max(0, jsonErrorOffset(text));
    const before = text.slice(0, at).split('\n');
    return { ok: false, line: before.length, column: before[before.length - 1]!.length + 1, message };
  }
}

const sortKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortKeys) : isObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v;

/** Whether two JSON texts hold the same document (the server stores jsonb, which reorders keys). */
export function sameDraftText(a: string, b: string): boolean {
  const pa = parseDraftJson(a);
  const pb = parseDraftJson(b);
  if (!pa.ok || !pb.ok) return a === b;
  return JSON.stringify(sortKeys(pa.value)) === JSON.stringify(sortKeys(pb.value));
}

export const formatDraft = (draft: unknown): string => JSON.stringify(draft, null, 2);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** The payload as a form-editable draft, or null when it is too malformed for the form (the JSON view still edits it). */
export function asFormDraft(value: unknown): RevDraft | null {
  if (!isObject(value) || !Array.isArray(value.modules) || !Array.isArray(value.finishes) || !Array.isArray(value.presets) || !isObject(value.rules)) return null;
  for (const m of value.modules) {
    if (!isObject(m) || typeof m.key !== 'string' || typeof m.moduleType !== 'string' || !isObject(m.footprint) || !isNum(m.footprint.w) || !isNum(m.footprint.d)) return null;
    if (!Array.isArray(m.connectors) || m.connectors.some((c) => !isObject(c) || typeof c.key !== 'string' || !isNum(c.z) || !isNum(c.x))) return null;
  }
  if (value.finishes.some((f) => !isObject(f) || typeof f.key !== 'string')) return null;
  if (value.presets.some((p) => !isObject(p) || typeof p.key !== 'string' || !Array.isArray(p.chain))) return null;
  return value as unknown as RevDraft;
}

/** Client-side `validateModularRevPayload` (MOD-9c: with the system kind, as the server checks it); save stays disabled while it reports reasons. */
export const draftReasons = (value: unknown, kind?: ModularSystemKind): string[] => validateModularRevPayload(value, kind);

// ───────────────────────── modules ─────────────────────────

/**
 * The profile of a module's connectors; `null` when they carry different profiles ("özel – JSON'da düzenle"). A module
 * without connectors (OTTOMAN) reads its type's default profile (MOD-9c).
 */
export function profileOf(m: Pick<ModularModule, 'connectors'> & Partial<Pick<ModularModule, 'moduleType'>>): string | null {
  const profiles = new Set(m.connectors.map((c) => c.profile));
  if (profiles.size === 0) return m.moduleType ? defaultProfileFor(m.moduleType) : 'seat';
  return profiles.size === 1 ? [...profiles][0]! : null;
}

const isSide = (c: ModularConnector) => c.side === 'LEFT' || c.side === 'RIGHT';

/** Per LEFT/RIGHT connector key: its z offset from the default position, metres. */
export function nudgesOf(m: ModularModule): Record<string, number> {
  const profile = profileOf(m);
  if (profile === null) return {};
  const base = defaultConnectors(m.moduleType, m.footprint, profile);
  const out: Record<string, number> = {};
  for (const c of m.connectors) {
    const b = base.find((x) => x.key === c.key);
    if (isSide(c) && b) out[c.key] = round4(c.z - b.z);
  }
  return out;
}

const withNudge = (c: ModularConnector, nudge: number, d: number): ModularConnector =>
  isSide(c) ? { ...c, z: round4(clamp(c.z + clamp(nudge, -NUDGE_MAX_M, NUDGE_MAX_M), -d / 2, d / 2)) } : c;

export interface ModulePatch {
  moduleType?: ModularModuleType;
  footprint?: { w: number; d: number };
  profile?: string;
}

/**
 * A module with a new type, footprint or profile. The connectors are recomputed from the default table and the z nudge
 * is kept. A module whose connectors carry mixed profiles is never overwritten (only its type and size change).
 */
export function reshapeModule(m: ModularModule, patch: ModulePatch): ModularModule {
  const moduleType = patch.moduleType ?? m.moduleType;
  const footprint = patch.footprint ?? m.footprint;
  const { free: _free, ...rest } = m;
  const base = { ...rest, moduleType, footprint, ...(moduleType === 'OTTOMAN' ? { free: true as const } : {}) };
  const profile = profileOf(m);
  if (profile === null && patch.profile === undefined) return base;
  const nudges = nudgesOf(m);
  // MOD-9c: no profile to keep (no connectors yet) → the new type's default (`storage` for a storage unit), never a forced `seat`.
  const kept = profile !== null && m.connectors.length > 0 ? profile : undefined;
  const connectors = defaultConnectors(moduleType, footprint, patch.profile ?? kept ?? defaultProfileFor(moduleType)).map((c) => withNudge(c, nudges[c.key] ?? 0, footprint.d));
  return { ...base, connectors };
}

/** Set the z nudge (cm, absolute from the default) of one LEFT/RIGHT connector; FRONT connectors never move. */
export function setNudge(m: ModularModule, connectorKey: string, nudgeCm: number): ModularModule {
  const profile = profileOf(m);
  if (profile === null || !Number.isFinite(nudgeCm)) return m;
  const base = defaultConnectors(m.moduleType, m.footprint, profile);
  return {
    ...m,
    connectors: m.connectors.map((c) => {
      const b = base.find((x) => x.key === c.key);
      return isSide(c) && b ? { ...c, z: round4(clamp(b.z + clamp(cmToM(nudgeCm), -NUDGE_MAX_M, NUDGE_MAX_M), -m.footprint.d / 2, m.footprint.d / 2)) } : c;
    }),
  };
}

const nextKey = (prefix: string, taken: string[]): string => {
  let i = taken.length + 1;
  while (taken.includes(`${prefix}-${i}`)) i += 1;
  return `${prefix}-${i}`;
};

export function addModule(draft: RevDraft, kind: ModularSystemKind = 'SOFA'): RevDraft {
  const key = nextKey('modul', draft.modules.map((m) => m.key));
  const footprint = { w: 1, d: 1 };
  const moduleType = defaultModuleTypeFor(kind);
  const module: ModularModule = { key, moduleType, labelTr: key, labelEn: key, footprint, connectors: defaultConnectors(moduleType, footprint, defaultProfileFor(moduleType)) };
  return { ...draft, modules: [...draft.modules, module] };
}

export const updateModule = (draft: RevDraft, index: number, next: ModularModule): RevDraft => {
  const from = draft.modules[index]!.key;
  const presets = from === next.key ? draft.presets : draft.presets.map((p) => ({ ...p, chain: p.chain.map((k) => (k === from ? next.key : k)) }));
  return { ...draft, modules: draft.modules.map((m, i) => (i === index ? next : m)), presets };
};

export const removeModule = (draft: RevDraft, index: number): RevDraft => ({ ...draft, modules: draft.modules.filter((_, i) => i !== index) });

export function addFinish(draft: RevDraft): RevDraft {
  const key = nextKey('renk', draft.finishes.map((f) => f.key));
  return { ...draft, finishes: [...draft.finishes, { key, labelTr: key, labelEn: key }] };
}

export function addPreset(draft: RevDraft): RevDraft {
  const key = nextKey('hazir', draft.presets.map((p) => p.key));
  return { ...draft, presets: [...draft.presets, { key, labelTr: key, shape: 'STRAIGHT', chain: draft.modules[0] ? [draft.modules[0].key] : [] }] };
}

// ───────────────────────── footprint ─────────────────────────

export interface FootprintDelta {
  /** Product minus module, cm (0.1 resolution). */
  dw: number;
  dd: number;
  /** The server's rule: both axes within 1 cm (+ 1e-9 m). */
  ok: boolean;
}

export function footprintDelta(product: { width: number; depth: number }, fp: { w: number; d: number }): FootprintDelta {
  const dw = product.width - fp.w;
  const dd = product.depth - fp.d;
  return { dw: round1(dw * 100), dd: round1(dd * 100), ok: Math.abs(dw) <= FOOTPRINT_TOLERANCE && Math.abs(dd) <= FOOTPRINT_TOLERANCE };
}

export interface FootprintBreak {
  moduleKey: string;
  finishKey: string;
  dw: number;
  dd: number;
}

/** The mapped products a draft's footprints would break (pre-check of the save; the server refuses it on ACTIVE/HIDDEN systems). */
export function footprintBreaks(draft: RevDraft, rows: Pick<ModularMappingRow, 'moduleKey' | 'finishKey' | 'product'>[]): FootprintBreak[] {
  const fps = new Map(draft.modules.map((m) => [m.key, m.footprint]));
  return rows.flatMap((r) => {
    const fp = fps.get(r.moduleKey);
    if (!fp) return [];
    const delta = footprintDelta(r.product, fp);
    return delta.ok ? [] : [{ moduleKey: r.moduleKey, finishKey: r.finishKey, dw: delta.dw, dd: delta.dd }];
  });
}

// ───────────────────────── mapping change set ─────────────────────────

export interface MappingTarget {
  productId: string;
  variantId: string | null;
}

export type MappingChange =
  | { kind: 'set'; moduleKey: string; finishKey: string; productId: string; variantId: string | null }
  | { kind: 'remove'; moduleKey: string; finishKey: string };

export type ChangeSet = ReadonlyMap<string, MappingChange>;
export type ServerMapping = ReadonlyMap<string, MappingTarget>;

export const changeKey = (c: { moduleKey: string; finishKey: string }): string => modularMappingKey(c.moduleKey, c.finishKey);

export const serverMappingOf = (rows: Pick<ModularMappingRow, 'moduleKey' | 'finishKey' | 'productId' | 'variantId'>[]): ServerMapping =>
  new Map(rows.map((r) => [modularMappingKey(r.moduleKey, r.finishKey), { productId: r.productId, variantId: r.variantId }]));

const same = (a: MappingTarget, b: MappingTarget) => a.productId === b.productId && a.variantId === b.variantId;

/**
 * Record one edit. A later edit on the same key replaces the earlier one, and an edit that equals the server state
 * cancels (a set equal to the stored row, a remove of an unmapped key), so only real changes stay pending.
 */
export function editChange(pending: ChangeSet, server: ServerMapping, edit: MappingChange): ChangeSet {
  const key = changeKey(edit);
  const next = new Map(pending);
  const stored = server.get(key);
  if (edit.kind === 'set') {
    if (stored && same(stored, edit)) next.delete(key);
    else next.set(key, edit);
  } else if (stored) next.set(key, edit);
  else next.delete(key);
  return next;
}

/** The PUT body: only the changes (the server sorts them; unchanged rows are never resent), in key order. */
export function buildMappingPut(pending: ChangeSet, contentVersion: number): PutModularMappingBody {
  const all = [...pending.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, c]) => c);
  return {
    contentVersion,
    set: all.flatMap((c) => (c.kind === 'set' ? [{ moduleKey: c.moduleKey, finishKey: c.finishKey, productId: c.productId, variantId: c.variantId }] : [])),
    remove: all.flatMap((c) => (c.kind === 'remove' ? [{ moduleKey: c.moduleKey, finishKey: c.finishKey }] : [])),
  };
}

/**
 * After a reload (409): drop sets whose key is gone from the current revision, entries already equal to the server and
 * removes of rows that no longer exist; keep the rest. A remove of a retired row stays (its key is gone but the row is not).
 */
export function rebaseChanges(pending: ChangeSet, server: ServerMapping, validKeys: ReadonlySet<string>): ChangeSet {
  const next = new Map<string, MappingChange>();
  for (const [key, c] of pending) {
    const stored = server.get(key);
    if (c.kind === 'set') {
      if (!validKeys.has(key) || (stored && same(stored, c))) continue;
    } else if (!stored) continue;
    next.set(key, c);
  }
  return next;
}

/** Cell markers of a refused save: the entries' `index` points into the `set` that was sent. */
export function markCells(sent: PutModularMappingBody['set'], entries: { index?: number; reason: string; dw?: number; dd?: number }[]): {
  cells: Map<string, { reason: string; dw?: number; dd?: number }>;
  banner: string[];
} {
  const cells = new Map<string, { reason: string; dw?: number; dd?: number }>();
  const banner: string[] = [];
  for (const e of entries) {
    const target = e.index === undefined ? undefined : sent[e.index];
    if (target) cells.set(modularMappingKey(target.moduleKey, target.finishKey), { reason: e.reason, dw: e.dw, dd: e.dd });
    else banner.push(e.reason);
  }
  return { cells, banner };
}

// ───────────────────────── create form ─────────────────────────

const TR_ASCII: Record<string, string> = { ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u', â: 'a', î: 'i', û: 'u' };

/** `/^[a-z0-9-]{2,80}$/` from a name (Turkish letters transliterated). */
export function slugify(name: string): string {
  return name
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşüâîû]/g, (c) => TR_ASCII[c] ?? c)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
    .replace(/-+$/g, '');
}

export const SLUG_RE = /^[a-z0-9-]{2,80}$/;
export const RESERVED_SLUGS = ['revisions', 'by-product'];
export const slugValid = (slug: string): boolean => SLUG_RE.test(slug) && !RESERVED_SLUGS.includes(slug);

// ───────────────────────── reasons ─────────────────────────

type T = (key: string, options?: Record<string, unknown>) => string;

/**
 * One server or engine reason in Turkish (`admin.modular.reasons.*`): validate and payload reasons, mapping reasons and the
 * PATCH reasons (`path:`, `no-revision`, `payload:`, `coverage:`, `hidden:`, `footprint:`). `a:b:c` becomes {{a}}, {{b}}, {{c}}.
 */
export function reasonText(t: T, reason: string, extra: Record<string, unknown> = {}): string {
  const [code = '', ...args] = reason.split(':');
  const own = (key: string, options: Record<string, unknown> = {}) => t(`admin.modular.reasons.${key}`, { defaultValue: '', ...options });
  if (code === 'payload') return own('payload', { reason: reasonText(t, args.join(':')) }) || reason;
  if (code === 'path') {
    const [from = '', to = ''] = (args[0] ?? '').split('->');
    return own('path', { from: t(`admin.modular.status.${from.toUpperCase()}`, { defaultValue: from }), to: t(`admin.modular.status.${to.toUpperCase()}`, { defaultValue: to }) }) || reason;
  }
  const options = { a: args[0] ?? '', b: args[1] ?? '', c: args[2] ?? '', where: args.length >= 2 ? ` (${args[0]} × ${args[1]})` : '', ...extra };
  if (code === 'preset-layout') return own('preset-layout', { ...options, reason: (args[1] ?? '').split(',').map((r) => reasonText(t, r)).join(', ') }) || reason;
  return own(code, options) || own('fallback', { code: reason }) || reason;
}
