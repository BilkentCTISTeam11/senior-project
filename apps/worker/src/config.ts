import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import { parseBlenderGpuDevices } from './blender/gpu.js';

loadEnv({ path: ['.env', '../../.env'], quiet: true });

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.string().default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  S3_ENDPOINT: z.string().url(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().min(1),
  S3_ACCESS_KEY_ID: z.string().min(1),
  S3_SECRET_ACCESS_KEY: z.string().min(1),
  S3_FORCE_PATH_STYLE: bool.default(true),
  ASSET_PUBLIC_URL: z.string().url(),
  ASSET_MAX_TRIANGLES: z.coerce.number().int().default(50_000),
  ASSET_MAX_FILE_BYTES: z.coerce.number().int().default(5 * 1024 * 1024),
  ASSET_MAX_TEXTURE_PX: z.coerce.number().int().default(2048),
  MOBILE_MAX_TRIANGLES: z.coerce.number().int().positive().default(25_000),
  MOBILE_MAX_TEXTURE_PX: z.coerce.number().int().positive().default(1024),
  /**
   * How to reach Blender for FBX/USDZ/thumbnails: "runner" (the live composition: a locked-down Blender container connects
   * to BLENDER_SOCKET_PATH, OC-02), "docker" (sibling container from the image below, needs the Docker socket), "local"
   * (blender on PATH) or "off".
   */
  BLENDER_MODE: z.enum(['runner', 'docker', 'local', 'off']).default('off'),
  BLENDER_DOCKER_IMAGE: z.string().default('keyif-blender:latest'),
  /** Runner mode: the socket the worker listens on, in a directory only the worker can write to. */
  BLENDER_SOCKET_PATH: z.string().startsWith('/').default('/run/keyif-blender/blender.sock'),
  /**
   * Runner mode: the secret the Blender container presents on every connection to the socket (32 to 256 characters,
   * `openssl rand -hex 32`). Both containers get it from the deployment's env file; checked below, only in runner mode.
   */
  BLENDER_RUNNER_TOKEN: z.string().optional(),
  /**
   * Cycles renders on the host's NVIDIA GPU (the `blender` service gets it through CDI): "auto" uses the first available of
   * BLENDER_GPU_DEVICES when at least BLENDER_GPU_MIN_FREE_MB of VRAM is free and falls back to the CPU otherwise; "off" never
   * touches the GPU (the render scripts run exactly as before). See blender/gpu.ts.
   */
  BLENDER_GPU: z.enum(['auto', 'off']).default('auto'),
  BLENDER_GPU_DEVICES: z.string().default('OPTIX,CUDA'),
  BLENDER_GPU_MIN_FREE_MB: z.coerce.number().int().min(0).max(65_536).default(2048),
  /** Runner mode: Blender's --threads (match the container's cpus). */
  BLENDER_THREADS: z.coerce.number().int().min(1).max(16).default(2),
  /** Wall-clock budget of one repair job. It covers up to five serialized Blender launches (repair, re-analysis, two renders, USDZ) and any wait behind other Blender work. */
  REPAIR_TASK_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(900_000),
  /** Wall-clock budget of the analysis + before-preview checkpoint of a vendor scan upload. */
  SCAN_CHECKPOINT_TIMEOUT_MS: z.coerce.number().int().min(60_000).max(3_600_000).default(480_000),
  /** Repair version for new vendor scans (OC-07): v1 today's repair, v2 turns to the declared footprint and closes an open back. Stored children keep their own version. */
  SCAN_REPAIR_VERSION: z.enum(['v1', 'v2']).default('v1'),
  /**
   * OC-11 floor removal (docs/tasks/capture/OC-11-floor-removal.md): with `on` and v2, a new vendor scan's analysis also
   * measures a floor fused under the product, and a v2 child removes it when the measurement says so. `off` (the default):
   * the analysis is exactly v2's. Stored children keep what their analysis measured.
   */
  SCAN_REPAIR_FLOOR_REMOVAL: z.enum(['off', 'on']).default('off'),
  /**
   * OC-11 slice 2a (the AI refinement layer, plan rule 32): with `true` and `SCAN_REPAIR_VERSION=v2`, every analysed root
   * vendor scan gets one `refine-v1` child at the checkpoint, in place of the v2 child and whatever v2's strategy says. The
   * child's run is then passed between this worker (PREPARE, apply, finalise) and the API's runner (`CAPTURE_REFINE`).
   * `false` (the default): nothing changes. Stored runs finish whatever this says now.
   */
  SCAN_REFINE_ENABLED: bool.default(false),
  /** OC-11 slice 2a: a run's time budget from PREPARE's end (R6.4); after it the run is finalised with what was accepted. */
  SCAN_REFINE_DEADLINE_MINUTES: z.coerce.number().int().min(5).max(120).default(20),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(1),
  /**
   * OC-10a: jobs at a time on the photo-model queue (`photo-model-scan`, `photo-model-render`), apart from the asset queue's
   * `WORKER_CONCURRENCY`. Blender runs one job at a time whatever this says (the process's one Blender line); a photo-model job
   * starts only while no asset job is in flight (`QueueGate`). 1 (the default) keeps at most one photo-model job in the
   * Blender line; 2 lets a GLB scan be measured (no Blender) while a render waits. More would only queue renders in memory.
   */
  PHOTO_MODEL_WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(2).default(1),
  ROOM_CAPTURE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
  WORKER_TMP_DIR: z.string().default('./tmp'),
}).superRefine((env, ctx) => {
  // Any process in the Blender container can reach the socket, so without the secret nothing tells the runner from a
  // process a hostile file left behind. The message names the setting, never its value.
  const length = Buffer.byteLength(env.BLENDER_RUNNER_TOKEN ?? '', 'utf8');
  if (env.BLENDER_MODE === 'runner' && (length < 32 || length > 256)) {
    ctx.addIssue({ code: 'custom', path: ['BLENDER_RUNNER_TOKEN'],
      message: 'must be set to 32 to 256 characters when BLENDER_MODE is runner (make one with: openssl rand -hex 32)' });
  }
  try {
    parseBlenderGpuDevices(env.BLENDER_GPU_DEVICES);
  } catch (error) {
    ctx.addIssue({ code: 'custom', path: ['BLENDER_GPU_DEVICES'], message: (error as Error).message });
  }
});

export type WorkerConfig = z.infer<typeof schema>;

export const config: WorkerConfig = (() => {
  const r = schema.safeParse(process.env);
  if (!r.success) {
    const issues = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid worker environment:\n${issues}`);
  }
  return r.data;
})();
