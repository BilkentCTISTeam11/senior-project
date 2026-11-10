import { type DeviceTier } from '@keyif/scene-engine';

/**
 * CV2-20 20b (spec 14.3, 14.16.1): how many spot maps (cookies) a viewport may carry. Every cookie map costs one texture unit in every lit
 * material, and a material that needs more units than the GPU has links to nothing (three only logs it), so the number is DERIVED at runtime.
 */

/** The measured table (S0 on real devices): touch 2, desktop 3. The runtime number is never above it. */
export const COOKIE_SLOTS_TABLE: Readonly<Record<DeviceTier, number>> = { touch: 2, desktop: 3 };
/** Units kept free for the materials the heaviest program does not use yet (clearcoat, emissive, a second shadowed light), spec 14.3. */
export const COOKIE_SPARE_UNITS = 2;
/** The sampler count of the heaviest editor program with no cookie (S0: 11 = map, ao, env, ltc 1+2, dfg, sun and lamp shadows, normal, roughness, metalness). */
export const ASSUMED_BASE_SAMPLERS = 11;

/** `min(table, maxTextures - baseSamplers - spare)`, never below 0. */
export function cookieSlotsFor(input: {
  tier: DeviceTier;
  maxTextures: number;
  baseSamplers?: number;
}): number {
  const base = input.baseSamplers ?? ASSUMED_BASE_SAMPLERS;
  const fits = Math.floor(input.maxTextures - base - COOKIE_SPARE_UNITS);
  return Math.max(0, Math.min(COOKIE_SLOTS_TABLE[input.tier], Number.isFinite(fits) ? fits : 0));
}

interface ProgramLike {
  program: WebGLProgram;
}
interface RendererLike {
  getContext(): WebGL2RenderingContext | WebGLRenderingContext;
  info?: { programs?: ProgramLike[] | null };
}

/** The number of sampler uniforms of a linked program (arrays count each element). */
export function countSamplers(
  gl: WebGL2RenderingContext | WebGLRenderingContext,
  program: WebGLProgram,
): number {
  const g = gl as WebGL2RenderingContext;
  const types = new Set<number>(
    [
      g.SAMPLER_2D,
      g.SAMPLER_CUBE,
      g.SAMPLER_2D_SHADOW,
      g.SAMPLER_2D_ARRAY,
      g.SAMPLER_3D,
      g.SAMPLER_2D_ARRAY_SHADOW,
      0x8dc5 /* SAMPLER_CUBE_SHADOW */,
    ].filter((type) => typeof type === 'number'),
  );
  const count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS) as number;
  let samplers = 0;
  for (let i = 0; i < count; i += 1) {
    const uniform = gl.getActiveUniform(program, i);
    if (uniform && types.has(uniform.type)) samplers += uniform.size;
  }
  return samplers;
}

export interface CookieMeasurement {
  /** Programs compiled so far. */
  programs: number;
  /** Programs whose link failed: a failed program renders nothing. */
  linkFailures: number;
  /** The sampler count of the heaviest program. */
  maxSamplers: number;
}

/**
 * Reads the compiled programs of the renderer: link status and the sampler count of the heaviest one. `null` when nothing can be read (no
 * program list, or the context is lost: a lost context makes every status read back null and is not a link failure). A program whose status is
 * null is unknown, neither linked nor failed.
 */
export function measurePrograms(renderer: RendererLike): CookieMeasurement | null {
  const programs = renderer.info?.programs;
  if (!programs) return null;
  const gl = renderer.getContext();
  if (gl.isContextLost()) return null;
  let linkFailures = 0;
  let maxSamplers = 0;
  for (const entry of programs) {
    const status = gl.getProgramParameter(entry.program, gl.LINK_STATUS) as boolean | null;
    if (status === null) continue;
    if (!status) {
      linkFailures += 1;
      continue;
    }
    maxSamplers = Math.max(maxSamplers, countSamplers(gl, entry.program));
  }
  return { programs: programs.length, linkFailures, maxSamplers };
}

/**
 * Link status only, no sampler counting (review R2): the cheap per-change check. Returns the failures, the programs whose status is unknown
 * (null), and a key of the program ids so a swap with the same count is noticed too. `null` when nothing can be read (no list, lost context).
 */
export function linkStatusOf(
  renderer: RendererLike,
): { programs: number; linkFailures: number; unknown: number; key: string } | null {
  const programs = renderer.info?.programs as ({ id?: number } & ProgramLike)[] | null | undefined;
  if (!programs) return null;
  const gl = renderer.getContext();
  if (gl.isContextLost()) return null;
  let linkFailures = 0;
  let unknown = 0;
  for (const entry of programs) {
    const status = gl.getProgramParameter(entry.program, gl.LINK_STATUS) as boolean | null;
    if (status === null) unknown += 1;
    else if (!status) linkFailures += 1;
  }
  return {
    programs: programs.length,
    linkFailures,
    unknown,
    key: programs.map((entry, index) => entry.id ?? index).join(','),
  };
}

/**
 * The number of maps to keep after measuring a viewport that mounted `mounted` of them: 0 when any program failed to link (cones only), else
 * the table value limited by what the heaviest program leaves free (`maxTextures - (maxSamplers - mounted) - spare`).
 */
export function cookieSlotsAfterMeasure(input: {
  tier: DeviceTier;
  maxTextures: number;
  mounted: number;
  measurement: CookieMeasurement;
}): number {
  if (input.measurement.linkFailures > 0) return 0;
  const base = Math.max(0, input.measurement.maxSamplers - input.mounted);
  return Math.min(
    input.mounted,
    cookieSlotsFor({ tier: input.tier, maxTextures: input.maxTextures, baseSamplers: base }),
  );
}
