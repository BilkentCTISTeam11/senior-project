import { z } from 'zod';
import type { AnchorType, CapturedObject } from '../index';
import { CAPTURE_REGISTRY } from './registry';

export type CaptureKind = 'PLACED' | 'FIXED' | 'SURFACE';
export type CaptureRole = 'item' | 'fixture' | 'structure' | 'opening' | 'surface';
export const CaptureFixtureTypeSchema = z.enum([
  'CHANDELIER', 'PENDANT', 'SPOT', 'LED_STRIP', 'FLOOR_LAMP', 'TABLE_LAMP', 'SCONCE',
]);
export type CaptureFixtureType = z.infer<typeof CaptureFixtureTypeSchema>;
export type RoomPlanAttributes = Readonly<Partial<Record<string, string>>>;
export interface CaptureKeyDef {
  readonly key: string;
  readonly nameTr: string;
  readonly nameEn: string;
  readonly synonymsTr: readonly string[];
  readonly kind: CaptureKind;
  readonly role: CaptureRole;
  readonly defaultAnchor: AnchorType;
  readonly allowedAnchors: readonly AnchorType[];
  readonly fixtureType?: CaptureFixtureType;
  readonly aliases: readonly string[];
  readonly deprecated?: true;
  readonly replacedBy?: string;
}
export { CAPTURE_REGISTRY } from './registry';
export const CAPTURE_KEYS: readonly string[] = Object.freeze(CAPTURE_REGISTRY.map((def) => def.key));
const definitions = new Map(CAPTURE_REGISTRY.map((def) => [def.key, def]));
const aliases = new Map(CAPTURE_REGISTRY.flatMap((def) => def.aliases.map((alias) => [alias, def.key] as const)));
type CaptureLocale = 'tr' | 'en';
const labels = {
  tr: new Map(CAPTURE_REGISTRY.map((def) => [def.key, def.nameTr])),
  en: new Map(CAPTURE_REGISTRY.map((def) => [def.key, def.nameEn])),
};
const collators: Partial<Record<CaptureLocale, Intl.Collator>> = {};
function compareKeys(a: string, b: string, locale: CaptureLocale): number {
  const collator = collators[locale] ??= new Intl.Collator(locale);
  return collator.compare(labels[locale].get(a)!, labels[locale].get(b)!) || collator.compare(a, b);
}
function normalizeInput(value: string): string {
  return value.trim().toLowerCase();
}

export function isCaptureKey(key: string): boolean {
  return definitions.has(normalizeInput(key));
}
export function getCaptureKeyDef(key: string): CaptureKeyDef | undefined {
  let def = definitions.get(normalizeInput(key));
  if (!def?.deprecated) return def;
  // Bound malformed replacement chains/cycles without allocating on ordinary lookups.
  for (let depth = 0; depth < 8; depth++) {
    if (!def.replacedBy) return undefined;
    def = definitions.get(normalizeInput(def.replacedBy));
    if (!def?.deprecated) return def;
  }
  return undefined;
}
export function captureParentKey(key: string): string | null {
  key = normalizeInput(key);
  const dot = key.lastIndexOf('.');
  return dot > 0 ? key.slice(0, dot) : null;
}
/** Nearest parent first, excluding the key itself. */
export function captureKeyAncestors(key: string): string[] {
  const result: string[] = [];
  for (let parent = captureParentKey(key); parent; parent = captureParentKey(parent)) result.push(parent);
  return result;
}
/** Registry keys/aliases only: v1 RoomPlan labels (sofa → unknown) use roomPlanBaseKey.
 * Use toCaptureKey for captured records. */
export function resolveCaptureKey(value: string): string {
  value = normalizeInput(value);
  const exact = getCaptureKeyDef(aliases.get(value) ?? value);
  if (exact) return exact.key;
  for (const prefix of captureKeyAncestors(value)) {
    const def = getCaptureKeyDef(aliases.get(prefix) ?? prefix);
    if (def) return def.key;
  }
  return 'unknown';
}
/** rawCategory marks a new record: its key must never be reclassified by stale RoomPlan attributes. */
export function toCaptureKey(category: string, attributes?: RoomPlanAttributes, rawCategory?: string): string {
  const value = normalizeInput(category);
  if (rawCategory !== undefined || (isCaptureKey(value) && value !== 'storage' && value !== 'unknown')
    || aliases.has(value) || value.includes('.')) return resolveCaptureKey(value);
  return resolveCaptureKey(roomPlanBaseKey(value, attributes));
}

export function effectiveAnchor(object: Pick<CapturedObject, 'category' | 'rawCategory' | 'anchor'>): AnchorType {
  return object.anchor ?? getCaptureKeyDef(toCaptureKey(object.category, undefined, object.rawCategory))?.defaultAnchor ?? 'FLOOR';
}

export function childrenOf(key: string): string[] {
  const def = getCaptureKeyDef(key);
  return def ? CAPTURE_KEYS.filter((candidate) => captureParentKey(candidate) === def.key) : [];
}
export function siblingsOf(key: string): string[] {
  const def = getCaptureKeyDef(key);
  if (!def) return [];
  return CAPTURE_KEYS.filter((candidate) => candidate !== def.key && captureParentKey(candidate) === captureParentKey(def.key));
}
export function keysForAnchor(anchor: AnchorType): string[] {
  return CAPTURE_REGISTRY.filter((def) => !def.deprecated && def.allowedAnchors.includes(anchor)).map((def) => def.key);
}
export function captureKeyLabel(key: string, locale: 'tr' | 'en'): string {
  return labels[locale].get(resolveCaptureKey(key))!;
}
export function retypeCandidates(key: string, locale: 'tr' | 'en' = 'tr'): string[] {
  const source = getCaptureKeyDef(resolveCaptureKey(key))!;
  if (source.role === 'opening' || source.role === 'surface') return [];
  const eligible = (candidate: string) => {
    const def = definitions.get(candidate)!;
    if (def.deprecated || candidate === source.key || candidate === 'unknown') return false;
    return source.role === 'structure' ? def.role === 'structure'
      : source.role === 'item' || source.role === 'fixture' ? def.role === 'item' || def.role === 'fixture' : false;
  };
  const compare = (a: string, b: string) => compareKeys(a, b, locale);
  const first = siblingsOf(source.key).filter(eligible).sort(compare);
  const parent = captureParentKey(source.key);
  if (parent && eligible(parent)) first.push(parent);
  const rest = keysForAnchor(source.defaultAnchor).filter((candidate) => eligible(candidate) && !first.includes(candidate)).sort(compare);
  return [...first, ...rest, 'unknown'];
}
const foldedLetters: Readonly<Record<string, string>> = {
  İ: 'i', I: 'i', ı: 'i', Ş: 's', ş: 's', Ğ: 'g', ğ: 'g', Ç: 'c', ç: 'c', Ö: 'o', ö: 'o', Ü: 'u', ü: 'u',
  â: 'a', Â: 'a', î: 'i', Î: 'i', û: 'u', Û: 'u',
};
export function foldCaptureText(value: string): string {
  return value.normalize('NFC').replace(/[İIıŞşĞğÇçÖöÜüâÂîÎûÛ]/g, (letter) => foldedLetters[letter]!).toLowerCase();
}
interface SearchEntry { key: string; name: string; terms: readonly string[] }
const searchEntries = new Map<CaptureLocale, readonly SearchEntry[]>();
function termsForLocale(locale: CaptureLocale): readonly SearchEntry[] {
  let entries = searchEntries.get(locale);
  if (!entries) {
    entries = CAPTURE_REGISTRY.filter((def) => !def.deprecated).map((def) => {
      const name = foldCaptureText(labels[locale].get(def.key)!);
      return { key: def.key, name, terms: [name, foldCaptureText(def.key), ...def.synonymsTr.map(foldCaptureText)] };
    });
    searchEntries.set(locale, entries);
  }
  return entries;
}
/** An empty query returns every non-deprecated key in localized picker (name) order. */
export function searchCaptureKeys(query: string, locale: 'tr' | 'en'): string[] {
  const needle = foldCaptureText(query.trim());
  return termsForLocale(locale).map(({ key, name, terms }) => {
    const rank = name === needle ? 0 : terms.some((term) => term.startsWith(needle)) ? 1
      : terms.some((term) => term.includes(needle)) ? 2 : 3;
    return { key, rank };
  }).filter((result) => result.rank < 3).sort((a, b) => a.rank - b.rank
    || compareKeys(a.key, b.key, locale)).map((result) => result.key);
}

/** Only draft §3.2's object base keys; no geometry, sections, neighbours or detector rules. */
export function roomPlanBaseKey(category: string, attributes?: RoomPlanAttributes): string {
  switch (normalizeInput(category)) {
    case 'sofa':
      if (attributes?.sofaType === 'lShaped' || attributes?.sofaType === 'lShapedExtension') return 'seating.corner_sofa';
      return attributes?.sofaType === 'singleSeat' ? 'seating.armchair' : 'seating.sofa';
    case 'chair':
      if (attributes?.chairType === 'stool') return 'seating.stool';
      if (attributes?.chairType === 'swivel' || attributes?.chairLegType === 'star') return 'office.chair';
      return 'seating.chair';
    case 'table':
      if (attributes?.tableType === 'dining') return 'tables.dining';
      return attributes?.tableType === 'coffee' ? 'tables.coffee' : 'tables';
    case 'storage':
      if (attributes?.storageType === 'cabinet') return 'storage.cabinet';
      return attributes?.storageType === 'shelf' ? 'storage.shelf' : 'storage';
    case 'bed': return 'beds.bed';
    case 'stove': return 'appliances.hob';
    case 'oven': return 'appliances.oven';
    case 'refrigerator': return 'appliances.refrigerator';
    case 'dishwasher': return 'appliances.dishwasher';
    case 'washerdryer': return 'appliances.washing_machine';
    case 'sink': return 'kitchen.sink';
    case 'toilet': return 'bathroom.toilet';
    case 'bathtub': return 'bathroom.bathtub';
    case 'fireplace': return 'climate.fireplace';
    case 'television': return 'electronics.television';
    case 'stairs': return 'structure.stairs';
    default: return 'unknown';
  }
}
