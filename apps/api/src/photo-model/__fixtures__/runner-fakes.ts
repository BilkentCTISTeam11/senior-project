/**
 * OC-10a part 7: what the runner's unit spec and its database check share: a scripted `AiClient`, a queue and a storage
 * that record, photos, a builder that needs no thread, and the wiring of a `PhotoModelRunner` around a given store. No
 * test framework is imported here.
 */
import { pickMaterials } from '../material-pick';
import type { MaterialLibraryService } from '../material-library.service';
import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import type { CheckRow, CheckTable, PhotoModelDraftOutput } from '@keyif/photo-model';
import { BLUEPRINT_EXAMPLE_DRAFT, BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';
import { parsePhotoModelAgentKey, type PhotoModelJob, type PhotoModelSculptJob } from '@keyif/jobs/photo-model';
import sharp from 'sharp';
import type { AiClient, CaptureCeilingsCrossed } from '../../ai/ai.client';
import { AiError, AiInvalidOutputError } from '../../ai/ai.errors';
import type { AiConverseRequest, AiConverseResult, AiProviderBlock, AiRequest } from '../../ai/ai.types';
import type { CaptureEvidenceService } from '../../capture-evidence/capture-evidence.service';
import type { ProductPhotoSetService } from '../../capture-evidence/product-photo-set.service';
import type { AppConfigService } from '../../config/app-config.service';
import { ReviewObjectError, type StorageService } from '../../storage/storage.service';
import type { PhotoModelSculptJobs } from '../agent-loop';
import { finishAgentGlb } from '../agent-finish';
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
  /** P0 merge review B1: every look-ahead's arguments (feature, maxTokens and the converse call it prices, if any), in order. */
  ceilingCalls: { feature: string; maxTokens: number; call?: { model?: string; promptTokens?: number } }[];
  script: AiStep[];
  /** Resolves when a hanging call has started. */
  hanging: Promise<void>;
  /** OC-17: every request `converse` got, in order, and what it answers from (`ConverseStep`s). */
  converseCalls: AiConverseRequest[];
  /** OC-27: the input tokens a converse answer reports (default 1000), so a test can reach the pruning threshold. */
  converseInputTokens?: number;
  converseScript: ConverseStep[];
  /**
   * OC-31: where a request would have failed the provider's prefix check (`<call>:<message>`): for an answer sent back, the system
   * prompt, the tools or a message before it is not, byte for byte, what it was given with (cache marks aside, which the check
   * does not read). A request with `dropBoundThinking` is not checked. Every answer is held to it, with thinking or without.
   */
  prefixBreaks: string[];
  /** OC-17 part A3: the next this many `acquireVendorLease` calls answer AI_BUSY; `leases` counts the held ones and `released` their releases. */
  leaseBusy: number;
  leases: number;
  released: number;
}

/**
 * OC-17: one step of a scripted `converse`: the answer's blocks (a `tool_use` among them makes the stop reason `tool_use`),
 * an error, or `duringConverse(effect, blocks)`: something that happens while the call is in flight, then its answer.
 */
/** OC-33: or a function of the request (an agent or a reviewer that behaves by what it is sent, its `toolChoice` too). */
export type ConverseStep = AiProviderBlock[] | AiError | DuringConverse | ((request: AiConverseRequest) => AiProviderBlock[] | AiError);
class DuringConverse {
  constructor(readonly effect: () => void | Promise<void>, readonly answer: AiProviderBlock[]) {}
}
export const duringConverse = (effect: () => void | Promise<void>, answer: AiProviderBlock[]): ConverseStep => new DuringConverse(effect, answer);
let toolUseCount = 0;
/** A `tool_use` block as the provider writes one, with an id of its own. */
export const toolUse = (name: string, input: Record<string, unknown> = {}): AiProviderBlock => ({ type: 'tool_use', id: `toolu_${String(++toolUseCount).padStart(6, '0')}`, name, input });
export const say = (text: string): AiProviderBlock => ({ type: 'text', text });

/**
 * An `AiClient` that answers from a script and calls nothing. Like the real one: `parse` decides whether an answer is
 * usable (undefined: AI_INVALID_OUTPUT), and an aborted signal ends a call as AI_ABORTED.
 */
export const prefixOf = (request: Pick<AiConverseRequest, 'systemPrefix' | 'tools' | 'messages'>, count: number): string =>
  JSON.stringify({ system: request.systemPrefix, tools: request.tools, messages: request.messages.slice(0, count) }, (key, value: unknown) => (key === 'cache' ? undefined : value));

export function fakeAi(script: AiStep[] = []): FakeAi {
  let started: () => void = () => undefined;
  const answered = new Map<string, Set<string>>();
  const fake: FakeAi = {
    prefixBreaks: [],
    calls: [], script, ceilings: { app: false, capture: false, vendor: false, build: false }, ceilingCalls: [], converseCalls: [], converseScript: [], leaseBusy: 0, leases: 0, released: 0,
    hanging: new Promise<void>((resolve) => { started = resolve; }),
    client: {
      captureCeilings: async (feature: string, _vendorId: string, maxTokens: number, call?: { model?: string; promptTokens?: number }) => {
        fake.ceilingCalls.push({ feature, maxTokens, ...(call ? { call: { ...call } } : {}) });
        return { ...fake.ceilings };
      },
      acquireVendorLease: async (vendorId: string) => {
        if (fake.leaseBusy > 0) {
          fake.leaseBusy -= 1;
          throw new AiError('AI_BUSY');
        }
        fake.leases += 1;
        return { subject: `vendor:${vendorId}`, renew: async () => undefined, release: async () => { fake.released += 1; } };
      },
      // As the real one: the request is the caller's own objects; an aborted signal ends a call as AI_ABORTED; no parsing.
      converse: async (request: AiConverseRequest): Promise<AiConverseResult> => {
        fake.converseCalls.push(structuredClone({ ...request, signal: undefined }) as AiConverseRequest);
        if (!request.dropBoundThinking) {
          for (const [at, message] of request.messages.entries()) {
            if (message.role !== 'assistant') continue;
            const given = answered.get(JSON.stringify(message.content));
            if (given && !given.has(prefixOf(request, at))) fake.prefixBreaks.push(`${fake.converseCalls.length}:${at}`);
          }
        }
        if (request.signal?.aborted) throw new AiError('AI_ABORTED');
        if (fake.converseScript.length === 0) throw new Error('fakeAi: a converse call the script does not expect');
        const given = fake.converseScript.shift()!;
        const step = typeof given === 'function' ? given(request) : given;
        if (step instanceof AiError) throw step;
        if (step instanceof DuringConverse) await step.effect();
        const content = structuredClone(step instanceof DuringConverse ? step.answer : step);
        const key = JSON.stringify(content);
        answered.set(key, (answered.get(key) ?? new Set()).add(prefixOf(request, request.messages.length)));
        return {
          content, stopReason: content.some((block) => block.type === 'tool_use') ? 'tool_use' : 'end_turn',
          usage: { inputTokens: fake.converseInputTokens ?? 1000, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: 0 }, callId: randomUUID(), model: 'claude-opus-5-6', durationMs: 1,
        };
      },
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

export interface FakeSculptJobs extends PhotoModelSculptJobs {
  jobs: PhotoModelSculptJob[];
  refuse: boolean;
}
export function fakeSculptJobs(): FakeSculptJobs {
  const fake: FakeSculptJobs = {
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
  /** OC-17: a DETAILED round's objects (transcripts, sources, a job's outputs, a version's script), by key. */
  agentObjects: Map<string, Buffer>;
  /** OC-17: every agent key read and written, in order. */
  agentReads: string[];
  agentWrites: string[];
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
  /** OC-17: how many of the next agent-object writes fail (a dropped connection), then they succeed. */
  failAgentPuts: number;
  failDelete: boolean;
}
export function fakeStorage(): FakeStorage {
  const fake: FakeStorage = {
    builds: new Map(), objects: new Map(), reads: [], failGet: false, deleted: [], failPut: false, failAgentPuts: 0, failDelete: false,
    agentObjects: new Map(), agentReads: [], agentWrites: [],
    service: {
      reviewStorageConfigured: true,
      // As the real ones: the key must be an agent key of the run; the API never writes a job's output directory.
      putPhotoModelAgentObject: async (key: string, owner: { runId: string }, body: Uint8Array) => {
        const parsed = parsePhotoModelAgentKey(key);
        if (!parsed || parsed.runId !== owner.runId || parsed.kind === 'sculpt-output') throw new ReviewObjectError('REVIEW_KEY_INVALID');
        if (fake.failPut) throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
        if (fake.failAgentPuts > 0) {
          fake.failAgentPuts -= 1;
          throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
        }
        fake.agentWrites.push(key);
        fake.agentObjects.set(key, Buffer.from(body));
      },
      getPhotoModelAgentObject: async (key: string, owner: { runId: string }) => {
        const parsed = parsePhotoModelAgentKey(key);
        if (!parsed || parsed.runId !== owner.runId) throw new ReviewObjectError('REVIEW_KEY_INVALID');
        fake.agentReads.push(key);
        if (fake.failGet) throw new ReviewObjectError('REVIEW_OBJECT_UNREADABLE');
        const data = fake.agentObjects.get(key);
        if (!data) throw new ReviewObjectError('REVIEW_OBJECT_MISSING');
        return data;
      },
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
  /** OC-17 A4: finishes asked; the fake runs the real `finishAgentGlb` in process, without a thread. */
  finishes: number;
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
    builds: 0, checks: 0, finishes: 0, outputs: [], table: testTable(),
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
    finish: async (input) => {
      fake.finishes++;
      return finishAgentGlb(input);
    },
    pick: async (input) => pickMaterials(input),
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
  /** OC-18 C1 tests: the sizes the set records for its photos (default 64 x 64 each). */
  sizes?: { width: number; height: number }[];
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
  /** OC-27 step 1: `PHOTO_MODEL_FINISH_VERSION` (absent: f1); a function is read at every use. */
  finishVersion?: 'f1' | 'f2' | 'f3' | 'f4' | (() => 'f1' | 'f2' | 'f3' | 'f4');
  /** OC-27 D1: `PHOTO_MODEL_COMPLEX_LONG_CALLS` (absent: off); a function is read at every use. */
  complexLongCalls?: boolean | (() => boolean);
  /** OC-29 D and E: `PHOTO_MODEL_COST_MODE` (absent: standard); a function is read at every use. */
  costMode?: 'standard' | 'lean' | (() => 'standard' | 'lean');
  /** OC-17: the sculpt queue (absent: one that records and is never asked by a FAST run) and the forma reference the agent's prompt ends with. */
  sculptJobs?: PhotoModelSculptJobs;
  /** OC-30 step 2: the material library (absent: an empty one, so no round selects materials). */
  library?: Pick<MaterialLibraryService, 'pool' | 'material'>;
  /** OC-30 step 6: the product-mask service (absent: none). */
  perception?: { url: string; key: string };
  formaSpec?: string | null;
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
    formaSpec: () => (parts.formaSpec === undefined ? 'FORMA TEST REFERENCE' : parts.formaSpec),
  } as unknown as PhotoModelService);
  const sha = (index: number) => index.toString(16).padStart(2, '0').repeat(32);
  const sets = parts.sets ?? ({
    liveSetOfProduct: async () => (world!.setId === null ? null : {
      id: world!.setId, uploadedById: 'uploader', consentVersion: 2, frameCount: world!.frames.length,
      frames: world!.frames.map((frame, index) => ({ width: world!.sizes?.[index]?.width ?? 64, height: world!.sizes?.[index]?.height ?? 64, bytes: frame.length, sha256: sha(index) })),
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
  const finishFlag = parts.finishVersion;
  const longFlag = parts.complexLongCalls;
  const costFlag = parts.costMode;
  const photoModel = {
    enabled: true, get frameFromPhotos() { return typeof flag === 'function' ? flag() : flag === true; },
    get finishVersion() { return typeof finishFlag === 'function' ? finishFlag() : finishFlag ?? 'f1'; },
    get complexLongCalls() { return typeof longFlag === 'function' ? longFlag() : longFlag === true; },
    get costMode() { return (typeof costFlag === 'function' ? costFlag() : costFlag) ?? 'standard'; },
  };
  const config = { isTest: true, photoModel, perception: parts.perception ?? null } as unknown as AppConfigService;
  const rounds = parts.rounds ?? (parts.store as unknown as PhotoModelRoundStore);
  return { runner: new PhotoModelRunner(parts.store, service, pause, parts.ai.client, sets, evidence, parts.storage.service, parts.builder, parts.jobs, config, rounds, parts.sculptJobs ?? fakeSculptJobs(), (parts.library ?? { pool: async () => [], material: async () => null }) as MaterialLibraryService), pause };
}
