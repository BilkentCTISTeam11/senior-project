/**
 * Test-only (not part of the app bundle): the frozen Renoda Dolap storage line (`packages/catalog-manifest/data/
 * renoda-storage-line.v1.json`, CV3-09f) as an editor template catalogue, and storage items placed at the template defaults.
 */
import { templateCatalogOf, type TemplateCatalog } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem, type SceneDocument, type StorageInterior } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { product } from '../recessTestKit';

interface RawTemplate {
  seedKey: string;
  moduleType: string;
  width: number;
  height: number;
  depth: number;
  payload: { finishKinds?: string[] } & Record<string, unknown>;
}
interface RawLine {
  line: { carcassDefaults: Record<string, number>; options: Record<string, unknown[]> };
  templates: RawTemplate[];
}
const files = import.meta.glob('../../../../../packages/catalog-manifest/data/renoda-storage-line.v1.json', { eager: true, import: 'default' });
export const STORAGE_LINE_JSON = Object.values(files)[0] as RawLine;
if (!STORAGE_LINE_JSON) throw new Error('renoda-storage-line.v1.json not found');

export const STORAGE_LINE_ID = 'line-dolap';
export const storageProductId = (seedKey: string) => `tpl-${seedKey}`;

export const storageProducts = (): EditorProduct[] =>
  STORAGE_LINE_JSON.templates.map((t) =>
    product(storageProductId(t.seedKey), {
      anchorType: 'FLOOR',
      allowedAnchors: ['FLOOR'],
      width: t.width,
      height: t.height,
      depth: t.depth,
      categorySlug: 'dolap-modulu',
      configTemplate: { lineId: STORAGE_LINE_ID, lineStatus: 'ACTIVE', lineKind: 'STORAGE', moduleType: t.moduleType as never, currentRev: 1 },
    }),
  );

export const storageCatalog = (): TemplateCatalog =>
  templateCatalogOf({
    products: storageProducts(),
    revisions: STORAGE_LINE_JSON.templates.map((t) => ({ productId: storageProductId(t.seedKey), rev: 1, payloadVersion: t.payload.interior ? 2 : 1, payload: t.payload })),
    lines: [{ id: STORAGE_LINE_ID, kind: 'STORAGE', options: STORAGE_LINE_JSON.line.options, carcassDefaults: STORAGE_LINE_JSON.line.carcassDefaults }],
  });

/** One storage item at the template's default size and interior (`interior` replaces the default one). */
export function storageItem(
  seedKey: string,
  id: string,
  at: { x: number; z: number } = { x: 1, z: 0.4 },
  extra: { options?: Record<string, string | number | boolean>; interior?: StorageInterior; width?: number; height?: number; depth?: number; frontFinish?: string } = {},
): PlacedItem {
  const t = STORAGE_LINE_JSON.templates.find((x) => x.seedKey === seedKey)!;
  const kinds = t.payload.finishKinds ?? [];
  return {
    id,
    productId: storageProductId(seedKey),
    variantId: null,
    assetVersion: 1,
    position: { x: at.x, y: 0, z: at.z },
    rotationY: 0,
    anchor: 'FLOOR',
    origin: 'MANUAL',
    config: {
      templateRev: 1,
      width: extra.width ?? t.width,
      height: extra.height ?? t.height,
      depth: extra.depth ?? t.depth,
      options: extra.options ?? {},
      ...(extra.interior ? { interior: extra.interior } : {}),
      ...(kinds.includes('frontFinish') ? { frontFinish: extra.frontFinish ?? 'mel-white' } : {}),
      ...(kinds.includes('handle') ? { handle: 'bar-chrome' } : {}),
      ...(kinds.includes('carcass') ? { carcass: 'white' } : {}),
    },
  };
}

export const storageScene = (...items: PlacedItem[]): SceneDocument => ({ ...emptyScene('perf-room'), items });
