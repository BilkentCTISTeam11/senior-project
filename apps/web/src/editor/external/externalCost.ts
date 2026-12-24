import type { ExternalCostGroup } from '@keyif/scene-engine';

/** PRO-V1-8: the grand total of a cost sheet; `total` alone is what Renoda's vendors sell. */
export const withExternal = (total: number, external: Pick<ExternalCostGroup, 'subtotal'> | undefined): number =>
  external ? Math.round((total + external.subtotal) * 100) / 100 : total;

/** PRO-V1-8: one room of the home cost sheet with its off-platform products, as the client's presentation counts it. */
export function roomWithExternal(room: { itemCount: number; total: number; cost?: { external?: ExternalCostGroup } }): { itemCount: number; total: number; unpriced: number } {
  const external = room.cost?.external;
  return {
    itemCount: room.itemCount + (external?.lines.reduce((n, line) => n + line.quantity, 0) ?? 0),
    total: withExternal(room.total, external),
    unpriced: external?.unpricedCount ?? 0,
  };
}
