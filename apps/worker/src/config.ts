import { config as loadEnv } from 'dotenv';
import { z } from 'zod';
import { parseBlenderGpuDevices } from './blender/gpu.js';

// KEYIF_NO_DOTENV=1 skips the files, as in the API (tests that build the config from a stubbed env set it).
if (process.env.KEYIF_NO_DOTENV !== '1') loadEnv({ path: ['.env', '../../.env'], quiet: true });

const bool = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1');

/** The sha256 of the pinned forma binary; the same constant as `FORMA_BINARY_SHA256` of `photo-model/sculpt-local.ts` (a test compares them). */
export const FORMA_PINNED_SHA256 = 'e6d845b1abe43d9f451cdbc8d310b336783b13895e4e7dd2a5cb284b6d88067b';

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
  BLENDER_GPU: z.enum(['auto', 'off']).default('off'),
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
  /**
   * OC-27 §5.0b: `on` adds one top light to a DETAILED version's renders (`render.py`'s `light=top`), so a product's
   * upward faces come out lighter than its vertical ones, as in the photos. `off` (the default): renders exactly as before.
   */
  PHOTO_MODEL_DETAILED_TOP_LIGHT: z.enum(['off', 'on']).default('off'),
  /**
   * OC-17 (spec §8): where the DETAILED engine's build job runs forma and the agent's Python, which is model-written code.
   * `off` (the default): the sculpt queue is not consumed. `local`: one locked-down docker container per step, for the test
   * stack only, REFUSED with NODE_ENV=production (below). `runner`: the `sculpt` sidecar (part B2), mandatory in production.
   */
  SCULPT_MODE: z.enum(['off', 'local', 'runner']).default('off'),
  /** Local mode needs this explicit yes besides the mode (an allow-list): it runs model-written code in this host's docker. */
  SCULPT_LOCAL_ALLOW: bool.default(false),
  /**
   * Local mode: the forma binary (v0.4.6, linux x86_64 musl). The sha256 it must have is a constant of the code
   * (`FORMA_BINARY_SHA256`); FORMA_SHA256 cannot move the pin, it can only state it, and any other value is refused.
   */
  FORMA_BIN: z.string().startsWith('/').optional(),
  FORMA_SHA256: z.literal(FORMA_PINNED_SHA256).default(FORMA_PINNED_SHA256),
  /** Local mode: the two sandbox images, by digest only (`python@sha256:…`, `busybox@sha256:…`), present locally (never pulled). */
  SCULPT_PYTHON_IMAGE: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,199}@sha256:[0-9a-f]{64}$/).optional(),
  SCULPT_FORMA_IMAGE: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,199}@sha256:[0-9a-f]{64}$/).optional(),
  /** Local mode: the docker CLI. */
  SCULPT_DOCKER_BIN: z.string().startsWith('/').default('/usr/bin/docker'),
  /** Runner mode (part B2): the sidecar's socket and the secret the worker presents to it first on every connection (32 to 256 characters). */
  SCULPT_SOCKET_PATH: z.string().startsWith('/').default('/run/keyif-sculpt/sculpt.sock'),
  SCULPT_RUNNER_TOKEN: z.string().optional(),
  /** OC-17: jobs at a time on the sculpt queue. Local mode runs one whatever this says (its sandbox takes one step at a time). */
  PHOTO_MODEL_SCULPT_CONCURRENCY: z.coerce.number().int().min(1).max(2).default(1),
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
  // OC-17: the local sandbox is a developer's docker on the test stack. Production runs model-written code only in the
  // sidecar, so the worker does not start with the local mode there.
  if (env.SCULPT_MODE === 'local') {
    if (env.NODE_ENV === 'production') {
      ctx.addIssue({ code: 'custom', path: ['SCULPT_MODE'], message: 'local is refused with NODE_ENV=production (production needs the sculpt sidecar: SCULPT_MODE=runner)' });
    }
    if (!env.SCULPT_LOCAL_ALLOW) ctx.addIssue({ code: 'custom', path: ['SCULPT_LOCAL_ALLOW'], message: 'must be 1 when SCULPT_MODE is local (it runs model-written code in this host\'s docker)' });
    for (const name of ['FORMA_BIN', 'SCULPT_PYTHON_IMAGE', 'SCULPT_FORMA_IMAGE'] as const) {
      if (!env[name]) ctx.addIssue({ code: 'custom', path: [name], message: 'must be set when SCULPT_MODE is local' });
    }
  }
  const sculptToken = Buffer.byteLength(env.SCULPT_RUNNER_TOKEN ?? '', 'utf8');
  if (env.SCULPT_MODE === 'runner' && (sculptToken < 32 || sculptToken > 256)) {
    ctx.addIssue({ code: 'custom', path: ['SCULPT_RUNNER_TOKEN'],
      message: 'must be set to 32 to 256 characters when SCULPT_MODE is runner (make one with: openssl rand -hex 32)' });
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
