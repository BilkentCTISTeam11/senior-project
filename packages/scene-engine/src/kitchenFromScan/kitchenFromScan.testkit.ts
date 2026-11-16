/**
 * Test-only (M9-1e-A): the real Renoda standard line as a template catalogue (`loadRenodaLine` through
 * `templateCatalogOf`, live revisions, placeholder product ids `tpl-<seedKey>`), and builders for scanned boxes on walls.
 */
import { CONFIG_MODULE_ANCHOR, type CapturedObject, type ConfigRevisionPayload, type RoomDocument } from '@keyif/scene-schema';
import { loadRenodaLine } from '../carcass/lineData.testkit';
import { templateCatalogOf } from '../templateCatalog';
import { wallsOf } from '../polygon';
import type { ProductDims } from '../validation';
import { SEED_KEYS, type KitchenFromScanInput, type SeedKey, type TemplateRef } from './types';

export const LINE = loadRenodaLine();

export function lineCatalog(tweak?: (seed: string, payload: ConfigRevisionPayload) => ConfigRevisionPayload): KitchenFromScanInput['catalog'] {
  const productId = (seed: string) => `tpl-${seed}`;
  const templates = templateCatalogOf({
    products: LINE.templates.map((t) => ({
      id: productId(t.seedKey),
      available: true,
      configTemplate: { lineId: 'renoda-standart', lineStatus: 'ACTIVE' as const, moduleType: t.moduleType, currentRev: 1 },
    })),
    revisions: LINE.templates.map((t) => ({ productId: productId(t.seedKey), rev: 1, payloadVersion: 1, payload: tweak ? tweak(t.seedKey, t.payload) : t.payload })),
    lines: [{ id: 'renoda-standart', options: LINE.raw.line.options, carcassDefaults: LINE.raw.line.carcassDefaults }],
  });
  const bySeedKey = Object.fromEntries(
    SEED_KEYS.map((k) => [k, { productId: productId(k), templateRev: 1, assetVersion: 1 } satisfies TemplateRef]),
  ) as Record<SeedKey, TemplateRef>;
  const products = new Map<string, ProductDims>(
    LINE.templates.map((t) => [
      productId(t.seedKey),
      { productId: productId(t.seedKey), width: t.width, depth: t.depth, height: t.height, anchorType: CONFIG_MODULE_ANCHOR[t.moduleType] },
    ]),
  );
  return { templates, bySeedKey, products };
}

/** A box standing against wall `wall`: `along` is the metres from the wall start to its near edge, `y` its bottom. */
export function boxOnWall(
  room: Pick<RoomDocument, 'floorPolygon'>,
  wall: number,
  spec: { id: string; category: string; along: number; width: number; depth: number; height: number; y?: number; colour?: string; gap?: number; yaw?: number },
): CapturedObject {
  const w = wallsOf(room.floorPolygon)[wall]!;
  const centre = spec.along + spec.width / 2;
  const back = spec.depth / 2 + (spec.gap ?? 0);
  return {
    id: spec.id, category: spec.category, source: 'ROOMPLAN', width: spec.width, depth: spec.depth, height: spec.height,
    position: { x: w.start[0] + w.dir[0] * centre + w.inwardNormal[0] * back, y: spec.y ?? 0, z: w.start[1] + w.dir[1] * centre + w.inwardNormal[1] * back },
    rotationY: Math.atan2(w.inwardNormal[0], w.inwardNormal[1]) + (spec.yaw ?? 0),
    visible: true, userCorrected: false,
    ...(spec.colour ? { colorHex: spec.colour } : {}),
  };
}
