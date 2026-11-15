import type { SyntheticBuilding } from '@keyif/scene-engine';
import type { MassingBody, MassingUnitRow } from './buildings.api';

/** Test data of the 3D building view (R3-6): massing bodies as `GET /buildings/:id/massing` returns them. */

/** One 8 x 6 m rectangle in the HOME frame (a multi-polygon: polygons of rings of points). */
export const RECT_8X6: number[][][][] = [[[[0, 0], [8, 0], [8, 6], [0, 6]]]];

export const unitRow = (homeId: string, over: Partial<MassingUnitRow> = {}): MassingUnitRow => ({
  homeId,
  kind: 'FLAT',
  unitNo: homeId.replace(/\D/g, '') || null,
  name: `Ev ${homeId}`,
  placement: { bx: 0, bz: 0, bRotationY: 0 },
  by: 0,
  levels: [{ levelId: 'L0', outline: RECT_8X6, floorY: 0, topY: 2.7 }],
  warnings: [],
  ...over,
});

/**
 * Three levels (0, 3, 6 m) and four units: H1 and H2 side by side on L0 (H2 with two warnings), H3 on L1 with `by` = 0.4 (its home-frame
 * floor is 2.6, so the building-frame `floorY` of 3.0 already includes `by`) and H4 on the top level L2.
 */
export function smallBody(): MassingBody {
  return {
    levels: [
      { id: 'L0', elevation: 0, kind: 'GROUND', sortOrder: 0 },
      { id: 'L1', elevation: 3, kind: 'NORMAL', sortOrder: 1 },
      { id: 'L2', elevation: 6, kind: 'NORMAL', sortOrder: 2 },
    ],
    units: [
      unitRow('H1', { unitNo: '1', name: 'Daire 1' }),
      unitRow('H2', {
        unitNo: '2', name: 'Daire 2', kind: 'SHOP', placement: { bx: 8.2, bz: 0, bRotationY: 0 },
        levels: [{ levelId: 'L0', outline: RECT_8X6, floorY: 0, topY: 3 }],
        warnings: [{ code: 'CLEAR_HEIGHT', levelId: 'L0', value: 3, limit: 2.8 }, { code: 'OVERLAP', levelId: 'L0', value: 0.4, otherHomeId: 'H1' }],
      }),
      unitRow('H3', {
        unitNo: '3', name: 'Daire 3', by: 0.4, placement: { bx: 0, bz: 0, bRotationY: 0 },
        levels: [{ levelId: 'L1', outline: RECT_8X6, floorY: 3, topY: 5.7 }],
      }),
      unitRow('H4', { unitNo: '4', name: 'Daire 4', levels: [{ levelId: 'L2', outline: RECT_8X6, floorY: 6, topY: 8.7 }] }),
    ],
  };
}

/**
 * The API body of an engine fixture: every unit gets `by` and its levels' heights are BUILDING-frame values (`by + floorY`,
 * `by + floorY + maxCeiling`, rounded to the millimetre as the API does), so the engine fixture's own home-frame `floorY` is
 * `body.floorY - by`. Used to run the synthetic 50 x 8 building through the body -> engine conversion.
 */
export function bodyOfSynthetic(synth: SyntheticBuilding, by = 0): MassingBody {
  const mm = (v: number) => Math.round(v * 1000) / 1000;
  return {
    levels: synth.levels.map((l) => ({ id: l.id, elevation: l.elevation, kind: l.kind as 'GROUND', sortOrder: l.sortOrder })),
    units: synth.units.map((u) => ({
      homeId: u.homeId,
      kind: u.kind as 'FLAT',
      unitNo: u.unitNo ?? null,
      name: u.name ?? '',
      placement: { ...u.placement! },
      by,
      levels: u.levels.map((l) => ({
        levelId: l.levelId,
        outline: l.outline as number[][][][],
        // The fixture has by = 0, so its `floorY` is already the building-frame height; the unit is only re-labelled with `by`.
        floorY: mm(l.floorY),
        topY: mm(l.floorY + l.maxCeiling),
      })),
      warnings: [],
    })),
  };
}
