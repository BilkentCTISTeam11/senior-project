import type { ExternalCostGroup } from '@keyif/scene-engine';

/** PRO-V1-8: the grand total of a cost sheet; `total` alone is what Renoda's vendors sell. */
export const withExternal = (total: number, external: Pick<ExternalCostGroup, 'subtotal'> | undefined): number =>
  external ? Math.round((total + external.subtotal) * 100) / 100 : total;
