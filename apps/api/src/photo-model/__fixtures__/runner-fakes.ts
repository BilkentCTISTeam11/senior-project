/**
 * OC-10a part 7: what the runner's unit spec and its database check share: a scripted `AiClient`, a queue and a storage
 * that record, photos, a builder that needs no thread, and the wiring of a `PhotoModelRunner` around a given store. No
 * test framework is imported here.
 */
import { NotFoundException } from '@nestjs/common';
import type { CheckRow, CheckTable, PhotoModelDraftOutput } from '@keyif/photo-model';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';
import type { PhotoModelJob } from '@keyif/jobs/photo-model';
import sharp from 'sharp';
import type { AiClient, CaptureCeilingsCrossed } from '../../ai/ai.client';
import { AiError, AiInvalidOutputError } from '../../ai/ai.errors';
import type { AiRequest } from '../../ai/ai.types';
import type { CaptureEvidenceService } from '../../capture-evidence/capture-evidence.service';
import type { ProductPhotoSetService } from '../../capture-evidence/product-photo-set.service';
import type { AppConfigService } from '../../config/app-config.service';
import type { StorageService } from '../../storage/storage.service';
import type { PhotoModelBuilder } from '../photo-model-builder';
import { PhotoModelRunner, type PhotoModelJobs } from '../photo-model.runner';
import { PhotoModelPause, type PhotoModelProduct, type PhotoModelService } from '../photo-model.service';
import type { PhotoModelRoundStore } from '../round-store';
import type { PhotoModelRunStore } from '../run-store';

export const EXAMPLE_DRAFT: Record<string, unknown> = structuredClone(BLUEPRINT_EXAMPLE_DRAFT) as unknown as Record<string, unknown>;
export const EXAMPLE_SIZE = BLUEPRINT_EXAMPLE_SIZE;

/** A small baseline JPEG of one colour (a stored product photo, for the build and the calls). */
export const testPhoto = (colour: string, size = 64): Promise<Buffer> =>
  sharp({ create: { width: size, height: size, channels: 3, background: colour } }).jpeg().toBuffer();

/** A small PNG of one colour (a stored render of a version). */
export const testRender = (colour: string, size = 64): Promise<Buffer> =>
  sharp({ create: { width: size, height: size, channels: 3, background: colour } }).png().toBuffer();

/**
 * One step of a scripted client: an answer (any JSON), an error, `HANG` (a call that ends only when its signal aborts), or
 * `during(effect, answer)`: something that happens while the call is in flight, then its answer.
 */
export type AiStep = unknown | AiError | typeof HANG | During;
export const HANG = Symbol('HANG');
class During {
  constructor(readonly effect: () => void | Promise<void>, readonly answer: unknown) {}
}
export const during = (effect: () => void | Promise<void>, answer: unknown): AiStep => new During(effect, answer);

export interface FakeAi {
  client: AiClient;
  /** Every request `generate` got, in order. */
  calls: AiRequest<unknown>[];
  /** What the look-ahead answers. */
  ceilings: CaptureCeilingsCrossed;
  script: AiStep[];
  /** Resolves when a hanging call has started. */
  hanging: Promise<void>;
}

/**
 * An `AiClient` that answers from a script and calls nothing. Like the real one: `parse` decides whether an answer is
 * usable (undefined: AI_INVALID_OUTPUT), and an aborted signal ends a call as AI_ABORTED.
 */
export function fakeAi(script: AiStep[] = []): FakeAi {
  let started: () => void = () => undefined;
  const fake: FakeAi = {
    calls: [], script, ceilings: { app: false, capture: false, vendor: false, build: false },
    hanging: new Promise<void>((resolve) => { started = resolve; }),
    client: {
      captureCeilings: async () => ({ ...fake.ceilings }),
      generate: async (request: AiRequest<unknown>) => {
        fake.calls.push(request);
        if (fake.script.length === 0) throw new Error('fakeAi: a call the script does not expect');
        const step = fake.script.shift();
        if (step === HANG) {
          started();
          return new Promise((_resolve, reject) => {
            const abort = () => reject(new AiError('AI_ABORTED'));
            if (request.signal?.aborted) abort();
            else request.signal?.addEventListener('abort', abort, { once: true });
          });
        }
        if (step instanceof AiError) throw step;
        if (step instanceof During) await step.effect();
        const data = request.parse(step instanceof During ? step.answer : step);
        if (data === undefined) throw new AiInvalidOutputError();
        return { data, callId: 'call', model: 'test', durationMs: 1 };
      },
    } as unknown as AiClient,
  };
  return fake;
}

export interface FakeJobs extends PhotoModelJobs {
  jobs: PhotoModelJob[];
  /** True: the next enqueues are refused (the queue is down). */
  refuse: boolean;
}
export function fakeJobs(): FakeJobs {
  const fake: FakeJobs = {
    jobs: [], refuse: false,
    enqueue: async (job) => {
      if (fake.refuse) throw new Error('queue down');
      fake.jobs.push(job);
    },
  };
  return fake;
}

export interface FakeStorage {
  service: StorageService;
  /** `build.glb` objects written, by `<runId>/<n>`. */
  builds: Map<string, Uint8Array>;
  /** Objects `getPhotoModelObject` answers (a version's renders), by key; a key not here is REVIEW_OBJECT_MISSING. */
  objects: Map<string, Buffer>;
  /** Every key read. */
  reads: string[];
  failGet: boolean;
  /** Run ids whose prefix was deleted. */
  deleted: string[];
  failPut: boolean;
  failDelete: boolean;
}
export function fakeStorage(): FakeStorage {
  const fake: FakeStorage = {
    builds: new Map(), objects: new Map(), reads: [], failGet: false, deleted: [], failPut: false, failDelete: false,
    service: {
      reviewStorageConfigured: true,
      getPhotoModelObject: async (key: string) => {
        fake.reads.push(key);
        if (fake.failGet) throw new Error('storage down');
        const data = fake.objects.get(key);
        if (!data) throw new Error('REVIEW_OBJECT_MISSING');
        return { data, contentType: 'image/png' };
      },
      putPhotoModelBuild: async (runId: string, n: number, glb: Uint8Array) => {
        if (fake.failPut) throw new Error('storage down');
        fake.builds.set(`${runId}/${n}`, glb);
      },
      deletePhotoModelRun: async (runId: string) => {
        if (fake.failDelete) throw new Error('storage down');
        fake.deleted.push(runId);
        return 1;
      },
    } as unknown as StorageService,
  };
  return fake;
}

const row = (code: string, layer: string, level: CheckRow['level'], extra: Partial<CheckRow> = {}): CheckRow =>
  ({ code, layer: layer as CheckRow['layer'], level, independent: 'partly', calibrated: true, question: false, reshoot: false, detail: {}, ...extra });

/** A check table as `assembleCheckTable` makes it for a clean build without a scan; `fail` adds a failing structure row that asks. */
export function testTable(fail: 'PARTS_INTERSECT' | 'PART_FLOATS' | null = null): CheckTable {
  const rows = [
    row('SIZE_UNCHECKED', 'size', 'NOT_CHECKED'), row('BUILDER', 'structure', 'OK'),
    row('PARTS_INTERSECT', 'structure', fail === 'PARTS_INTERSECT' ? 'FAIL' : 'OK', fail === 'PARTS_INTERSECT' ? { question: true, detail: { count: 2, pairs: [{ a: 'seat', b: 'leg' }] } } : {}),
    row('PART_FLOATS', 'structure', fail === 'PART_FLOATS' ? 'FAIL' : 'OK', fail === 'PART_FLOATS' ? { question: true, detail: { count: 1 } } : {}),
    row('DETAIL_UNCHECKED', 'detail', 'NOT_CHECKED'), row('GLB_VALIDATION', 'file', 'NOT_CHECKED'),
  ];
  return { rows, band: fail ? 'NEEDS_WORK' : 'GOOD', uncheckedLayers: ['size', 'detail', 'file'], counts: { FAIL: fail ? 1 : 0, FLAG: 0, OK: fail ? 2 : 3, NOT_CHECKED: 3 } };
}

export interface FakeBuilder extends PhotoModelBuilder {
  builds: number;
  checks: number;
  /** What the next builds return; default: a small GLB that "built". */
  outputs: (PhotoModelDraftOutput | Error)[];
  table: CheckTable;
}
const GLB = Buffer.concat([Buffer.from('glTF', 'latin1'), Buffer.alloc(60, 1)]);
export const builtOutput = (): PhotoModelDraftOutput => ({
  report: { ok: true, notes: [], issues: [], colours: [], frontPhoto: 'none', swatches: [], triangles: 12, bytes: GLB.length, bounds: null, photosDecoded: 0, ms: { build: 1 } },
  blueprint: {} as PhotoModelDraftOutput['blueprint'], glb: new Uint8Array(GLB),
});
export const unbuiltOutput = (): PhotoModelDraftOutput => ({
  report: { ok: false, notes: ['nothing was built'], issues: [{ code: 'EMPTY' } as never], colours: [], frontPhoto: 'none', swatches: [], triangles: 0, bytes: 0, bounds: null, photosDecoded: 0, ms: { build: 1 } },
  blueprint: {} as PhotoModelDraftOutput['blueprint'], glb: null,
});
/** A builder without threads, for the cases that are about the runner and not about a build. */
export function fakeBuilder(): FakeBuilder {
  const fake: FakeBuilder = {
    builds: 0, checks: 0, outputs: [], table: testTable(),
    build: async () => {
      fake.builds++;
      const next = fake.outputs.shift() ?? builtOutput();
      if (next instanceof Error) throw next;
      return next;
    },
    check: async () => {
      fake.checks++;
      return fake.table;
    },
  };
  return fake;
}

/** A product photo set and its product, as the runner's collaborators answer for them; flip a field to change the world. */
export interface FakeWorld {
  product: PhotoModelProduct | null;
  allowed: boolean;
  consent: boolean;
  /** The set's id, or null when the product has no live set. */
  setId: string | null;
  slots: (string | null)[];
  frames: Buffer[];
  /** True: reading the frames finds the set gone (expired while it was read). */
  framesGone: boolean;
  /** Part 9 review (B1): round authors who have withdrawn their OBJECT_CAPTURE consent. */
  withdrawn?: string[];
}

/**
 * The runner around `store` (a real `PhotoModelRunStore` in the database check, a memory one in the unit spec), with the
 * photo set, the consent and the product answered from `world`. `service`, `sets` and `evidence` may be given instead (the
 * database check passes real ones).
 */
export function runnerWith(parts: {
  store: PhotoModelRunStore; ai: FakeAi; jobs: PhotoModelJobs; storage: FakeStorage; builder: PhotoModelBuilder; world?: FakeWorld;
  service?: PhotoModelService; sets?: ProductPhotoSetService; evidence?: CaptureEvidenceService; pause?: PhotoModelPause;
  /** The round store (part 9): a real one in the database check; the memory store answers for it in the unit spec. */
  rounds?: PhotoModelRoundStore;
  /** Part 8b: `PHOTO_MODEL_FRAME_FROM_PHOTOS` (absent: off, rule 32(f)'s behaviour); a function is read at every use. */
  frameFromPhotos?: boolean | (() => boolean);
}): { runner: PhotoModelRunner; pause: PhotoModelPause } {
  const world = parts.world;
  const pause = parts.pause ?? new PhotoModelPause();
  const service = parts.service ?? ({
    gate: () => 'ON',
    caps: { maxRounds: 6, productBudgetMicroUsd: 6_000_000n },
    product: async () => world!.product,
    isVendorAllowed: () => world!.allowed,
    setConsentHolds: async () => world!.consent,
    authorConsentHolds: async (userId: string) => !(world!.withdrawn ?? []).includes(userId),
  } as unknown as PhotoModelService);
  const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(32);
  const sets = parts.sets ?? ({
    liveSetOfProduct: async () => (world!.setId === null ? null : {
      id: world!.setId, uploadedById: 'uploader', consentVersion: 2, frameCount: world!.frames.length,
      frames: world!.frames.map((frame, index) => ({ width: 64, height: 64, bytes: frame.length, sha256: sha(index) })),
      slots: world!.slots, frontIndex: 0, frameShas: world!.frames.map((_frame, index) => sha(index)), createdAt: new Date(), expiresAt: new Date(Date.now() + 86_400_000), leased: false,
    }),
  } as unknown as ProductPhotoSetService);
  const evidence = parts.evidence ?? ({
    readFrames: async () => {
      if (world!.framesGone || world!.setId === null) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
      return world!.frames;
    },
  } as unknown as CaptureEvidenceService);
  const flag = parts.frameFromPhotos;
  const photoModel = { enabled: true, get frameFromPhotos() { return typeof flag === 'function' ? flag() : flag === true; } };
  const config = { isTest: true, photoModel } as unknown as AppConfigService;
  const rounds = parts.rounds ?? (parts.store as unknown as PhotoModelRoundStore);
  return { runner: new PhotoModelRunner(parts.store, service, pause, parts.ai.client, sets, evidence, parts.storage.service, parts.builder, parts.jobs, config, rounds), pause };
}
