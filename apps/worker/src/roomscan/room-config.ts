import { z } from 'zod';
import { roomscanEnvSchema } from './gen-config.js';

/**
 * RS-04 (PR-3): the room-level switches on top of the PR-2 chain (gen-config.ts). Pure: parsed from an env-like record.
 *  - ROOMSCAN_DEDUPE=1|0 (default 1): in-room dedupe (one SAM 3D call per cluster of identical objects, the model copied to the others).
 *  - ROOMSCAN_ON_DEMAND=1|0 (default 1): cheap preview first, SAM 3D only when the user edits/places the object. 0 = eager (PR-2).
 *  - ROOMSCAN_PREVIEW=box|sf3d (default box): the FIRST preview, computed while the session starts. `sf3d` makes `start()` wait for SF3D
 *    on every object (tests, offline runs); the product path is box first + ROOMSCAN_SF3D_PREVIEW=1 (below). Without a client: box.
 *  - ROOMSCAN_MODEL_CACHE=off|offer (default OFF until the CLO review): cross-user model cache; `offer` only ever ASKS (top 5).
 *  - Thresholds: provisional, from the synthetic bench's noise model only; to be calibrated on real captures.
 * RS-05 (PR-4):
 *  - ROOMSCAN_SF3D_PREVIEW=0|1 (default 0, the founder turns it on after the staging tests): objects the user has not touched get an SF3D
 *    model in the background (box first, then the upgrade; never over a generated result). Needs an SF3D client (ROOMSCAN_SF3D_URL).
 *  - ROOMSCAN_SF3D_FALLBACK=billing|any|off (default off until the founder turns RS-05 on; `billing` is the intended setting): when a SAM 3D
 *    call fails for balance/quota/access (fal 401/402/403), the
 *    object falls back to SF3D, then to the box; `any` also covers other generator failures; `off` = PR-3 (hull/box). Paid calls are never
 *    retried after such a failure, whatever this switch says (fal-errors.ts).
 *  - ROOMSCAN_FAL_BREAKER_COOLDOWN_S (default 1800): how long the worker-wide fal latch stays shut after a billing failure (then 1 probe).
 * Rollback: `ROOMSCAN_GEN_ALIGN=legacy` (PR-2's whole-path rollback) also turns every PR-3 feature off, and it is parsed first, so a bad
 * PR-3 value cannot block it. Each PR-3 feature has its own off switch as well.
 */
const flag = (def: '0' | '1') => z.enum(['0', '1']).default(def).transform((v) => v === '1');

export const roomEnvSchema = z.object({
  ROOMSCAN_DEDUPE: flag('1'),
  /** Raw image-embedding cosine (SigLIP 2) both ways between two objects' crops. NOT the matcher's mapped value (it saturates at 0.8). */
  ROOMSCAN_DEDUPE_MIN_COS: z.coerce.number().min(0).max(1).default(0.9),
  /** Mean relative axis error of the two measured boxes (the matcher's raw size error); RoomPlan noise is about 3 % per axis. */
  ROOMSCAN_DEDUPE_MAX_DIM_ERR: z.coerce.number().min(0).max(0.5).default(0.08),
  /** Colour distance (dE2000) of the dominant colours, when both objects have one. */
  ROOMSCAN_DEDUPE_MAX_DE: z.coerce.number().min(0).max(100).default(10),
  ROOMSCAN_ON_DEMAND: flag('1'),
  ROOMSCAN_PREVIEW: z.enum(['box', 'sf3d']).default('box'),
  ROOMSCAN_MODEL_CACHE: z.enum(['off', 'offer']).default('off'),
  /** A cached model is offered from this three-part score (PR-2's `similarity`); it is never accepted automatically. */
  ROOMSCAN_CACHE_MIN_SCORE: z.coerce.number().min(0).max(1).default(0.85),
  ROOMSCAN_SF3D_PREVIEW: flag('0'),
  ROOMSCAN_SF3D_FALLBACK: z.enum(['billing', 'any', 'off']).default('off'),
  ROOMSCAN_FAL_BREAKER_COOLDOWN_S: z.coerce.number().int().min(60).max(86_400).default(1800),
});

export interface DedupeThresholds {
  minCos: number;
  maxDimErr: number;
  maxColourDE: number;
}

export interface RoomConfig {
  dedupe: false | DedupeThresholds;
  onDemand: boolean;
  preview: 'box' | 'sf3d';
  cache: false | { minScore: number };
  /** RS-05: background SF3D previews for untouched objects. */
  sf3dPreview: boolean;
  /** RS-05: which SAM 3D failures fall back to SF3D before the box. */
  sf3dFallback: 'billing' | 'any' | 'off';
  falBreakerCooldownMs: number;
}

export const DEFAULT_DEDUPE: Readonly<DedupeThresholds> = Object.freeze({ minCos: 0.9, maxDimErr: 0.08, maxColourDE: 10 });

/** PR-2 behaviour: every object on its own, generated eagerly, no cache. */
export const LEGACY_ROOM: Readonly<RoomConfig> = Object.freeze({
  dedupe: false, onDemand: false, preview: 'box', cache: false, sf3dPreview: false, sf3dFallback: 'off', falBreakerCooldownMs: 1_800_000,
});

export function roomConfig(env: Record<string, string | undefined>): RoomConfig {
  if (roomscanEnvSchema.shape.ROOMSCAN_GEN_ALIGN.parse(env.ROOMSCAN_GEN_ALIGN || undefined) === 'legacy') return { ...LEGACY_ROOM };
  const e = roomEnvSchema.parse(Object.fromEntries(Object.keys(roomEnvSchema.shape).map((k) => [k, env[k] || undefined])));
  return {
    dedupe: e.ROOMSCAN_DEDUPE ? { minCos: e.ROOMSCAN_DEDUPE_MIN_COS, maxDimErr: e.ROOMSCAN_DEDUPE_MAX_DIM_ERR, maxColourDE: e.ROOMSCAN_DEDUPE_MAX_DE } : false,
    onDemand: e.ROOMSCAN_ON_DEMAND,
    preview: e.ROOMSCAN_PREVIEW,
    cache: e.ROOMSCAN_MODEL_CACHE === 'offer' ? { minScore: e.ROOMSCAN_CACHE_MIN_SCORE } : false,
    sf3dPreview: e.ROOMSCAN_SF3D_PREVIEW,
    sf3dFallback: e.ROOMSCAN_SF3D_FALLBACK,
    falBreakerCooldownMs: e.ROOMSCAN_FAL_BREAKER_COOLDOWN_S * 1000,
  };
}
