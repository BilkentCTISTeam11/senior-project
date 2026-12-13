/**
 * CV3-01b §6.1 — the template catalogue: what the engine knows about the configurable templates a scene uses (their
 * line, module type, current and pinned revisions and the line's option catalogue). It is an input to `validateScene`,
 * `summarizeCost` and `customFurnitureBaselineOf`; the server builds it from its one catalogue load, the editor from the
 * §5 reads (`/products/batch` `configTemplate`, `/config-templates/revisions`, `/config-lines/:id/options`), both
 * through `templateCatalogOf`, so the two sides read the same rows the same way.
 */
import {
  CONFIG_TEMPLATE_REV_MAX,
  ConfigLineCarcassDefaultsSchema,
  ConfigLineOptionsSchema,
  configRevisionPayloadSchemaFor,
  isStorageModuleType,
  type ConfigLineOptions,
  type ConfigModuleType,
  type ConfigRevisionPayloadAny,
  type ConfigRevisionPayload,
  type PlacedItem,
} from '@keyif/scene-schema';
import { lineCarcassOf, type LineCarcass } from './carcass/constants';
import { allowedFinishIds, resolveConfig, type ConfigRejection } from './config';

export type ConfigLineStatus = 'DRAFT' | 'ACTIVE' | 'HIDDEN';
/** `ConfigLine.kind`: what the line makes (CV3-09 R10: a run is a storage run when its line is `STORAGE`). */
export type ConfigLineKind = 'KITCHEN' | 'STORAGE';

/** The small mutable template facts of a product (`/products/batch` `configTemplate`). */
export interface ProductConfigTemplateRef {
  lineId: string;
  lineStatus: ConfigLineStatus;
  moduleType: ConfigModuleType;
  currentRev: number;
  /** The line's kind when the read carries it (an older API does not; then the line rows or the module type decide). */
  lineKind?: ConfigLineKind;
}

export interface TemplateCatalogEntry extends ProductConfigTemplateRef {
  /**
   * The template product may be placed: active, not taken down, and its owner approved or the platform owner of an
   * ACTIVE line (the editor batch `available` flag; §6.3 visibility rule).
   */
  available: boolean;
  /** Pinned and current revisions by `rev`, each read with the schema of its own payload version. */
  revisions: ReadonlyMap<number, ConfigRevisionPayloadAny>;
  /** The line's option catalogue, hidden entries included (they stay valid for unchanged items, C1). */
  lineOptions: ConfigLineOptions;
  /**
   * CV3-02a §8: the line's carcass defaults, all six keys (frozen once the line leaves DRAFT); gaps filled from the
   * engine defaults. Only meaningful when `lineCarcassKnown`.
   */
  lineCarcass: LineCarcass;
  /**
   * CV3-02a review 13: the reads returned this line's carcass defaults. When false (a failed options read, an older API,
   * a DRAFT line), `lineCarcass` is only the engine defaults: 02b draws the proxy and feasibility is left to the server.
   */
  lineCarcassKnown: boolean;
}

/** Template products by product id. A product missing from it is not a configurable template. */
export type TemplateCatalog = ReadonlyMap<string, TemplateCatalogEntry>;

/** The rows a catalogue is built from, in the shape of the §5 reads. */
export interface TemplateCatalogSource {
  products: readonly { id: string; available: boolean; configTemplate?: ProductConfigTemplateRef | null }[];
  revisions: readonly { productId: string; rev: number; payloadVersion: number; payload: unknown }[];
  /** `carcassDefaults` is absent from an older API's reads (then the engine defaults); `kind` too (then the module type decides). */
  lines: readonly { id: string; options: unknown; carcassDefaults?: unknown; kind?: ConfigLineKind }[];
}

const EMPTY_OPTIONS: ConfigLineOptions = { frontFinish: [], handle: [], carcass: [], worktop: [] };

/**
 * One catalogue from the reads. A revision whose payload version this build does not know, or that does not parse, is
 * left out (an item pinned to it is then treated as unknown or retired, never guessed); a line catalogue that does not
 * parse offers no finish. Revisions and options of a DRAFT line are never used (the reads do not serve them either),
 * so the same inputs give the editor and the server the same catalogue (review C6).
 */
export function templateCatalogOf(source: TemplateCatalogSource): TemplateCatalog {
  const options = new Map<string, ConfigLineOptions>();
  const carcass = new Map<string, LineCarcass>();
  const kinds = new Map<string, ConfigLineKind>();
  for (const line of source.lines) {
    if (line.kind !== undefined) kinds.set(line.id, line.kind);
    const parsed = ConfigLineOptionsSchema.safeParse(line.options);
    options.set(line.id, parsed.success ? parsed.data : EMPTY_OPTIONS);
    if (line.carcassDefaults !== undefined && ConfigLineCarcassDefaultsSchema.safeParse(line.carcassDefaults).success)
      carcass.set(line.id, lineCarcassOf(line.carcassDefaults));
  }
  const revisions = new Map<string, Map<number, ConfigRevisionPayloadAny>>();
  for (const row of source.revisions) {
    const parsed = configRevisionPayloadSchemaFor(row.payloadVersion)?.safeParse(row.payload);
    if (!parsed?.success) continue;
    const byRev = revisions.get(row.productId) ?? new Map<number, ConfigRevisionPayload>();
    byRev.set(row.rev, parsed.data);
    revisions.set(row.productId, byRev);
  }
  const catalog = new Map<string, TemplateCatalogEntry>();
  for (const product of source.products) {
    const template = product.configTemplate;
    if (!template) continue;
    const lineKind = template.lineKind ?? kinds.get(template.lineId);
    catalog.set(product.id, {
      lineId: template.lineId,
      ...(lineKind !== undefined ? { lineKind } : {}),
      lineStatus: template.lineStatus,
      moduleType: template.moduleType,
      currentRev: template.currentRev,
      available: product.available,
      revisions: template.lineStatus === 'DRAFT' ? new Map() : (revisions.get(product.id) ?? new Map()),
      lineOptions: template.lineStatus === 'DRAFT' ? EMPTY_OPTIONS : (options.get(template.lineId) ?? EMPTY_OPTIONS),
      lineCarcass: (template.lineStatus === 'DRAFT' ? undefined : carcass.get(template.lineId)) ?? lineCarcassOf(undefined),
      lineCarcassKnown: template.lineStatus !== 'DRAFT' && carcass.has(template.lineId),
    });
  }
  return catalog;
}

/**
 * CV3-09 R10: whether the template belongs to a storage line. The line kind decides; only an entry that does not carry
 * one (an older read, a hand-made catalogue) falls back to its module type.
 */
export const isStorageEntry = (entry: Pick<TemplateCatalogEntry, 'lineKind' | 'moduleType'>): boolean =>
  entry.lineKind === undefined ? isStorageModuleType(entry.moduleType) : entry.lineKind === 'STORAGE';

/**
 * The `(productId, rev)` pairs a scene needs: each configured item's pinned revision and the current revision of every
 * template product it uses (a new or changed config is checked against the current one). A revision outside
 * 1..`CONFIG_TEMPLATE_REV_MAX` is never asked for (review S1; the schema already refuses it).
 */
export function templateRevisionPairs(
  items: readonly Pick<PlacedItem, 'productId' | 'config'>[],
  templates: ReadonlyMap<string, Pick<ProductConfigTemplateRef, 'currentRev'>>,
): { productId: string; rev: number }[] {
  const pairs = new Map<string, { productId: string; rev: number }>();
  const add = (productId: string, rev: number) => {
    if (Number.isInteger(rev) && rev >= 1 && rev <= CONFIG_TEMPLATE_REV_MAX) pairs.set(`${productId}:${rev}`, { productId, rev });
  };
  for (const item of items) {
    const template = templates.get(item.productId);
    if (!template) continue;
    add(item.productId, template.currentRev);
    if (item.config) add(item.productId, item.config.templateRev);
  }
  return [...pairs.values()];
}

export type ConfiguredItemProblem =
  | { code: 'CONFIG_TEMPLATE_UNKNOWN' }
  | { code: 'CONFIG_LINE_UNAVAILABLE' }
  | { code: 'CONFIG_REVISION_STALE'; currentRev: number }
  | { code: 'CONFIG_INVALID'; reasons: ConfigRejection[] };

/**
 * CV3-01b §6.3: what stops a configured item from being placed as it is now, by the rules for new or changed items: its
 * product must be a template (`CONFIG_TEMPLATE_UNKNOWN`) of an ACTIVE line and itself available (visibility rule,
 * `CONFIG_LINE_UNAVAILABLE`), the config must pin the current revision (`CONFIG_REVISION_STALE`) and resolve against it
 * with non-hidden finishes only (`CONFIG_INVALID`). Null when it may be placed. An unchanged item with a problem is
 * only warned about (`CONFIG_REVISION_RETIRED`, C1); the caller decides which applies.
 */
export function configuredItemProblem(
  item: Pick<PlacedItem, 'productId' | 'config'> & { config: NonNullable<PlacedItem['config']> },
  templates: TemplateCatalog,
): ConfiguredItemProblem | null {
  const entry = templates.get(item.productId);
  if (!entry) return { code: 'CONFIG_TEMPLATE_UNKNOWN' };
  if (entry.lineStatus !== 'ACTIVE' || !entry.available) return { code: 'CONFIG_LINE_UNAVAILABLE' };
  if (item.config.templateRev !== entry.currentRev) return { code: 'CONFIG_REVISION_STALE', currentRev: entry.currentRev };
  const payload = entry.revisions.get(entry.currentRev);
  if (!payload) return { code: 'CONFIG_TEMPLATE_UNKNOWN' };
  const resolved = resolveConfig(
    {
      productId: item.productId,
      rev: entry.currentRev,
      payload,
      finishes: allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: false }),
      // Review 13: without the line's own carcass the editor does not judge feasibility; the server always has it.
      carcass: entry.lineCarcassKnown ? { moduleType: entry.moduleType, line: entry.lineCarcass } : null,
    },
    item.config,
    item.productId,
  );
  return resolved.ok ? null : { code: 'CONFIG_INVALID', reasons: resolved.rejections };
}

/** How `templateIssues` writes `CONFIG_INVALID` reasons into an issue's details (`field:reason`, comma separated). */
export const formatConfigReasons = (reasons: readonly ConfigRejection[]): string => reasons.map((r) => `${r.field}:${r.reason}`).join(',');

/**
 * The reasons of a `CONFIG_INVALID` issue, read back from the issue itself (review C5/S9: the 422 details describe the
 * item that produced the issue, even when ids repeat). Fields and reasons never contain `,` or `:`.
 */
export function configReasonsOf(issue: { details?: Record<string, string | number> }): ConfigRejection[] {
  const raw = issue.details?.reasons;
  if (typeof raw !== 'string' || !raw) return [];
  return raw.split(',').map((part) => {
    const at = part.lastIndexOf(':');
    return { field: part.slice(0, at), reason: part.slice(at + 1) as ConfigRejection['reason'] };
  });
}
