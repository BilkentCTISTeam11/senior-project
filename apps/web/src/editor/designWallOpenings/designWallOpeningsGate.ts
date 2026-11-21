/**
 * LV-8f-4: `design-wall-openings-v1` is declared by default (the build renders every designed wall opening). `VITE_DECLARE_DESIGN_WALL_OPENINGS=0`
 * withdraws the declaration: such a build opens a design holding one read-only (rollback without a revert). Pure with an injectable flag for tests.
 */
export const designWallOpeningsDeclared = (flag?: string): boolean => (flag ?? (import.meta.env.VITE_DECLARE_DESIGN_WALL_OPENINGS as string | undefined)) !== '0';
