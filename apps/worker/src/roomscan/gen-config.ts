import { z } from 'zod';

/**
 * RS-03 (PR-2): the room-scan chain's switches. Pure: parsed from an env-like record so the M9 tool's port and tests read the same rules.
 * Rollback: `ROOMSCAN_GEN_ALIGN=legacy` restores today's whole SAM 3D path (one best view, bin-centre yaw, no QA, no hull fallback: the
 * box/template is the only fallback) and `ROOMSCAN_MATCH_POLICY=threshold` restores PR-1's accept-at-threshold rule.
 */
const viewsSchema = z
  .union([z.literal('auto'), z.coerce.number().int().min(1).max(4)])
  .default('auto');

export const roomscanEnvSchema = z.object({
  /** measured (default): yaw from the measured points; legacy: today's fit.py emulation (rollback). */
  ROOMSCAN_GEN_ALIGN: z.enum(['measured', 'legacy']).default('measured'),
  /**
   * How many GEN views are sent to SAM 3D per object ($0.02 each on fal). auto: 4 when LiDAR depth is part of the measured points, else 1.
   * Replay of the recorded bench outputs: best of 4 helps only with depth (3.1 vs 3.2 cm); with the hull alone it equals 1 view (3.3 cm).
   */
  ROOMSCAN_GEN_VIEWS: viewsSchema,
  /** QA: a placed mesh farther than this (mean, m) from the measured points is rejected. Provisional (synthetic bench). */
  ROOMSCAN_GEN_QA_MAX_RESIDUAL_M: z.coerce.number().positive().max(1).default(0.1),
  /** Hull fallback: depth (default: only with LiDAR free-space, the 3.5-4.5 cm path), always (hull alone too, 5.8 cm), off. */
  ROOMSCAN_HULL_FALLBACK: z.enum(['depth', 'always', 'off']).default('depth'),
  /** Catalogue: ask (default: never auto-accept, the user picks among the top 5 or "none"); threshold: PR-1's rule (rollback). */
  ROOMSCAN_MATCH_POLICY: z.enum(['ask', 'threshold']).default('ask'),
});

export type RoomscanEnv = z.infer<typeof roomscanEnvSchema>;

export interface GenChainConfig {
  align: 'measured' | 'legacy';
  views: 'auto' | number;
  qaMaxResidual: number | null;
  hullFallback: 'depth' | 'always' | 'off';
}

export function genChainConfig(env: Record<string, string | undefined>): GenChainConfig {
  // The rollback must work even when another switch carries a bad value.
  if (roomscanEnvSchema.shape.ROOMSCAN_GEN_ALIGN.parse(env.ROOMSCAN_GEN_ALIGN || undefined) === 'legacy') return LEGACY_CHAIN;
  const e = roomscanEnvSchema.parse({
    ROOMSCAN_GEN_ALIGN: env.ROOMSCAN_GEN_ALIGN || undefined,
    ROOMSCAN_GEN_VIEWS: env.ROOMSCAN_GEN_VIEWS || undefined,
    ROOMSCAN_GEN_QA_MAX_RESIDUAL_M: env.ROOMSCAN_GEN_QA_MAX_RESIDUAL_M || undefined,
    ROOMSCAN_HULL_FALLBACK: env.ROOMSCAN_HULL_FALLBACK || undefined,
    ROOMSCAN_MATCH_POLICY: env.ROOMSCAN_MATCH_POLICY || undefined,
  });
  return { align: 'measured', views: e.ROOMSCAN_GEN_VIEWS, qaMaxResidual: e.ROOMSCAN_GEN_QA_MAX_RESIDUAL_M, hullFallback: e.ROOMSCAN_HULL_FALLBACK };
}

/**
 * Today's placement and fallback: one best view, bin-centre yaw, no QA, no hull. Two M9 bug fixes stay on in legacy too: a missing azimuth
 * comes from the pose instead of bin 0 (bug 3), and only GEN crops are eligible (bug 4).
 */
export const LEGACY_CHAIN: Readonly<GenChainConfig> = Object.freeze({ align: 'legacy', views: 1, qaMaxResidual: null, hullFallback: 'off' });

export function matchPolicy(env: Record<string, string | undefined>): 'ask' | 'threshold' {
  return roomscanEnvSchema.shape.ROOMSCAN_MATCH_POLICY.parse(env.ROOMSCAN_MATCH_POLICY || undefined);
}
