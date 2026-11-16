/** 66-E E1: whether this build declares `bedding-fold-v1` and `bedding-drape-v1`: only a build with `VITE_DECLARE_BEDDING_DRAPE=1` (default undeclared: such a design opens read-only). */
export const beddingDrapeDeclared = (flag?: string): boolean => (flag ?? (import.meta.env.VITE_DECLARE_BEDDING_DRAPE as string | undefined)) === '1';
