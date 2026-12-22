import { z } from 'zod';
import type { Vec3 } from './gen-align.js';
import type { GenView } from './gen-chain.js';
import { PreviewUnavailable, type Sf3dLocalClient, type Sf3dReconstruction } from './preview.js';

/**
 * RS-05 (PR-4): the worker's client for the staging SF3D service (`apps/gpu-sf3d`, POST /v1/sf3d). One request per object: the GEN
 * crop (JPEG bytes, loaded by the injected `loadCrop` from the private bucket), its mask and the ARKit camera pose. The service crops to
 * the mask, runs Stable Fast 3D, undoes the camera pitch (the bench's rotation) and answers a levelled GLB + surface samples.
 * A 503 (GPU busy / not enough free VRAM / weights missing) becomes `PreviewUnavailable('GPU_BUSY' | 'MODEL_UNAVAILABLE')`: the caller keeps
 * the box and this client never retries. SF3D is free ($0, local), so nothing here touches the fal budget.
 * Config (worker env, staging): ROOMSCAN_SF3D_URL (unset = no client), ROOMSCAN_SF3D_KEY, ROOMSCAN_SF3D_TIMEOUT_MS (default 120 s: the
 * first job after a restart loads the model, ~77 s in the bench).
 */
export const sf3dEnvSchema = z.object({
  ROOMSCAN_SF3D_URL: z.string().url().refine((u) => /^https?:\/\//.test(u), 'http(s) only').optional(),
  ROOMSCAN_SF3D_KEY: z.string().min(24).optional(),
  ROOMSCAN_SF3D_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(120_000),
});

export interface Sf3dServiceConfig {
  url: string;
  key: string;
  timeoutMs: number;
}

/** null when no service is configured (the default everywhere but staging). */
export function sf3dServiceConfig(env: Record<string, string | undefined>): Sf3dServiceConfig | null {
  const e = sf3dEnvSchema.parse(Object.fromEntries(Object.keys(sf3dEnvSchema.shape).map((k) => [k, env[k] || undefined])));
  if (!e.ROOMSCAN_SF3D_URL) return null;
  if (!e.ROOMSCAN_SF3D_KEY) throw new Error('ROOMSCAN_SF3D_KEY is required with ROOMSCAN_SF3D_URL');
  return { url: e.ROOMSCAN_SF3D_URL.replace(/\/+$/, ''), key: e.ROOMSCAN_SF3D_KEY, timeoutMs: e.ROOMSCAN_SF3D_TIMEOUT_MS };
}

const okSchema = z.object({
  glb_b64: z.string().min(1),
  points_b64: z.string().min(1),
  points: z.number().int().min(3),
  levelled: z.boolean(),
  tilt_axis: z.tuple([z.number(), z.number(), z.number()]),
  dimensions: z.tuple([z.number(), z.number(), z.number()]),
});

const errSchema = z.object({ error_type: z.string() });

export interface Sf3dHttpOptions extends Sf3dServiceConfig {
  /** The view's GEN crop bytes (JPEG/PNG), or null when it is not available. */
  loadCrop(view: GenView): Promise<Uint8Array | null>;
  fetch?: typeof fetch;
  /** Surface samples requested (64..20000). */
  points?: number;
}

const b64 = (u: Uint8Array) => Buffer.from(u.buffer, u.byteOffset, u.byteLength).toString('base64');

function decodePoints(s: string, n: number): Float64Array {
  const buf = Buffer.from(s, 'base64');
  if (buf.byteLength !== n * 12) throw new PreviewUnavailable('CLIENT_FAILED');
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n * 3; i++) {
    const v = buf.readFloatLE(i * 4);
    if (!Number.isFinite(v)) throw new PreviewUnavailable('CLIENT_FAILED');
    out[i] = v;
  }
  return out;
}

export function httpSf3dClient(o: Sf3dHttpOptions): Sf3dLocalClient {
  const doFetch = o.fetch ?? fetch;
  return {
    async reconstruct(view): Promise<Sf3dReconstruction | null> {
      if (!view.mask) throw new PreviewUnavailable('NO_MASK');
      const image = await o.loadCrop(view);
      if (!image?.byteLength) throw new PreviewUnavailable('CLIENT_FAILED');
      const m = view.mask;
      const body = JSON.stringify({
        image_b64: b64(image),
        mask: { width: m.width, height: m.height, data_b64: b64(m.data) },
        camera_to_world: [...view.meta.cameraToWorld],
        points: o.points ?? 4096,
      });
      let res: Response;
      try {
        res = await doFetch(`${o.url}/v1/sf3d`, {
          method: 'POST', body, signal: AbortSignal.timeout(o.timeoutMs),
          headers: { 'Content-Type': 'application/json', Authorization: `Key ${o.key}` },
        });
      } catch {
        throw new PreviewUnavailable('CLIENT_FAILED');
      }
      const json: unknown = await res.json().catch(() => null);
      if (!res.ok) {
        const type = errSchema.safeParse(json).success ? (json as { error_type: string }).error_type : '';
        if (res.status === 503 && type === 'model_unavailable') throw new PreviewUnavailable('MODEL_UNAVAILABLE');
        if (res.status === 503) throw new PreviewUnavailable('GPU_BUSY');
        throw new PreviewUnavailable('CLIENT_FAILED');
      }
      const ok = okSchema.safeParse(json);
      if (!ok.success) throw new PreviewUnavailable('CLIENT_FAILED');
      const r = ok.data;
      return {
        points: decodePoints(r.points_b64, r.points),
        tiltAxis: r.tilt_axis as Vec3,
        levelled: r.levelled,
        glb: new Uint8Array(Buffer.from(r.glb_b64, 'base64')),
        dimensions: r.dimensions as Vec3,
      };
    },
  };
}
