import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import {
  PHOTO_MODEL_JOB_OPTIONS, PHOTO_MODEL_QUEUE, PHOTO_MODEL_RENDER_JOB, PHOTO_MODEL_SCULPT_QUEUE, PHOTO_MODEL_WORKER_DEADLINE_SECONDS, photoModelJobId, type PhotoModelJob,
  type PhotoModelSculptJob,
} from '@keyif/jobs/photo-model';
import { PhotoModelBuildError, type CheckTable, type PhotoModelBuildOptions, type PhotoModelDraftOutput } from '@keyif/photo-model';
import { blueprintFromDraft } from '@keyif/scene-engine/blueprint';
import { missingPhotoSlots } from '@keyif/scene-schema';
import type { Queue } from 'bullmq';
import sharp from 'sharp';
import { AiClient, type CaptureCeilingsCrossed } from '../ai/ai.client';
import { AiError } from '../ai/ai.errors';
import type { AiInputMessage } from '../ai/ai.types';
import { CaptureEvidenceService } from '../capture-evidence/capture-evidence.service';
import { startsWithFrames } from '../capture-evidence/evidence-purpose';
import { ProductPhotoSetService, type ProductPhotoSet } from '../capture-evidence/product-photo-set.service';
import { AppConfigService } from '../config/app-config.service';
import { StorageService } from '../storage/storage.service';
import { photoModelCallLimits, PHOTO_MODEL_FEATURE, PHOTO_MODEL_LEASE_SCOPE, type PhotoModelTask } from './call-limits';
import { frameLayerCondition, framePartIds, type StatedCounts } from './frame';
import {
  boxMmOf, builtFramePiecesOf, connectionsInputOf, frameConditionOf, framedDraftOf, frameFixInput, frameNotApplied,
  framePiecesOf, inheritedFrameRecord, isFrameNotApplied, withFrameRows, type FrameNotApplied, type FrameRecord,
} from './frame-layer';
import {
  assemblePhotoFrameSafely, mergePhotoFrameFix, photoFrameCondition, sentSizeOf, photoFrameEvidenceOf, photoFrameNoneOf, photoFrameRecordOf, photoFrameSupportsOf, photoFrameViewsOf,
  type PhotoFrameEvidence, type PhotoFrameView,
} from './frame-photos';
import { CALL_PHOTO_EDGES, pickCallImages, type CallPhotoEdge } from './image-budget';
import { PHOTO_MODEL_BUILDER, type PhotoModelBuilder } from './photo-model-builder';
import { PhotoModelPause, PhotoModelService, type PhotoModelProduct } from './photo-model.service';
import { blueprintTask, PHOTO_FRAME_SCHEMA, photoFrameFixTask, photoFrameTask, repairTask, revisedOf, roundTask, SYSTEM, type ProductFacts } from './prompts';
import { otherImagesOf, roundImages, type OtherImage, type RoundImages } from './round-images';
import { countsUncheckedRow, roundInputParts, type RoundInputParts } from './round-input';
import { PHOTO_MODEL_SCULPT_JOBS, PhotoModelAgentLoop, type AgentClaimState, type PhotoModelSculptJobs } from './agent-loop';
import { PhotoModelRoundStore, type CorrectionRow, type QuestionRow } from './round-store';
import {
  aiFailureEffect, callStartCounts, configurationSettingOf, hasScoreKey, mayCall, mayRetryUnderCap, PHOTO_MODEL_MAX_ATTEMPTS, PHOTO_MODEL_ROUND_TASKS, PHOTO_MODEL_TASK_MAX_STARTS, PHOTO_MODEL_VENDOR_BUDGET_CODE,
  workerDeadlineEffect, workerFailureEffect, type PhotoModelRoundKind, type PhotoModelStep,
} from './run-state';
import { PhotoModelRunStore, type ClaimedRun, type PhotoModelVersionFull, type PhotoModelVersionRow } from './run-store';
import {
  aiKeyStartLine, draftOfRepairAnswer, PHOTO_MODEL_HOLD_RETRY_MS, PHOTO_MODEL_INPUT_RETRY_MS, PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS, PHOTO_MODEL_ROWS_PER_RUN, PHOTO_MODEL_TICK_MS, photoModelStartWarnings,
  storableDraft, versionQuestions, type PhotoModelGate,
} from './runner-rules';
import { roundChangeRows, withCheckRows } from './round-checks';
import { PHOTO_MODEL_BUILD_MAX_BYTES, PHOTO_MODEL_VIEWS, parseRenders, type PhotoModelView } from './storage-keys';
import { MaterialLibraryService } from './material-library.service';
import { httpPerceptionClient } from './perception';
import { laterFinishOf } from './swatch-tile';

export type PhotoModelRowOutcome = 'ready' | 'waiting-worker' | 'waiting-vendor' | 'waiting-budget' | 'delayed' | 'failed' | 'cancelled' | 'lost';

export interface PhotoModelRunResult {
  gate: PhotoModelGate;
  interrupted: number;
  claimed: number;
  outcomes: PhotoModelRowOutcome[];
}

/** The two worker jobs go onto the photo-model queue; the runner needs nothing else of it. A refused enqueue throws. */
export interface PhotoModelJobs {
  enqueue(job: PhotoModelJob): Promise<void>;
}
export const PHOTO_MODEL_JOBS = Symbol('PHOTO_MODEL_JOBS');

/**
 * `PHOTO_MODEL_QUEUE` (not the asset queue: photo-model jobs and scan conversions must not delay each other) with the
 * photo-model job's own options and id (`pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`, unchanged by the move).
 */
@Injectable()
export class PhotoModelJobQueue implements PhotoModelJobs {
  constructor(@InjectQueue(PHOTO_MODEL_QUEUE) private readonly queue: Queue) {}

  async enqueue(job: PhotoModelJob): Promise<void> {
    await this.queue.add(job.type, job, { ...PHOTO_MODEL_JOB_OPTIONS, jobId: photoModelJobId(job) });
  }
}

/**
 * OC-17 part A2: the DETAILED engine's build job goes onto its own queue (`PHOTO_MODEL_SCULPT_QUEUE`: its own Worker and no
 * Blender gate), with the photo-model job's options and the id `pm-sculpt-<runId>-<wait>-<try>` (a later build and a
 * re-enqueue are new jobs; a doubled enqueue of one try is not).
 */
@Injectable()
export class PhotoModelSculptJobQueue implements PhotoModelSculptJobs {
  constructor(@InjectQueue(PHOTO_MODEL_SCULPT_QUEUE) private readonly queue: Queue) {}

  async enqueue(job: PhotoModelSculptJob): Promise<void> {
    await this.queue.add(job.type, job, { ...PHOTO_MODEL_JOB_OPTIONS, jobId: photoModelJobId(job) });
  }
}

/**
 * How a build reads the photos (spec D1; the settings the spike's kept models were built with): a material's colour is the
 * flat patch measured in a photo when the draft points at one, the front photo and swatch tiles are used.
 */
export const PHOTO_MODEL_BUILD_OPTIONS: PhotoModelBuildOptions = { colour: 'sampled', frontPhoto: true, swatch: true };
/**
 * A claim goes on through the steps that need no worker: PREPARE, DRAFT, its repair, BUILD, FIX, BUILD, FRAME and its fix (part
 * 8): eight steps at the most; two more for headroom. Never more.
 */
const MAX_HOPS = 10;
const NO_WORKER = { tries: 0, done: false, failureCode: null, deadlinePassed: false } as const;
/** The paid tasks the runner sends; the first of a kind's list is the round's first call. */
type CallTask = 'draft' | 'repair' | 'revise' | 'fix' | 'frame' | 'frameFix';
const firstTaskOf = (kind: PhotoModelRoundKind): PhotoModelTask => PHOTO_MODEL_ROUND_TASKS[kind][0];
/**
 * How a round runs, read from the round and its step, never decided twice. A first round is FIRST at every step (FRAME
 * included: its frame tasks are the first round's own). A FRAME correction is decided once, at PREPARE (part 8, spec D6): when
 * D4's condition holds on the base draft and the run's scan it goes to FRAME and is a FRAME round there; otherwise it goes to
 * REVISE and runs as a PARTS round. Every other round after the first is REVISE.
 */
const kindOf = (run: Pick<ClaimedRun, 'round' | 'step'>): PhotoModelRoundKind => (run.round.origin === 'FIRST' ? 'FIRST' : run.step === 'FRAME' ? 'FRAME' : 'REVISE');

/** Which photos of the set every call of the round carries, and at which edge: chosen once at PREPARE, the same in every step. */
interface PhotoPlan {
  photos: number[];
  edge: CallPhotoEdge;
}
/** The round's working state on the row (`work`): never leaves the runner. */
interface RoundWork {
  photoPlan: PhotoPlan;
  /** A revise round: how many of its other images (the sheet, then the marked points' images) every call carries. */
  others?: number;
  draft?: Record<string, unknown>;
  /** A draft that could not be read or built, and what the program said: the one repair call's input. */
  repair?: { draft: Record<string, unknown> | null; report: Record<string, unknown> };
  /** A revise round: which task answers `repair` (`repair`, or `fix` once the repair is spent: review of part 9, minor 4). */
  repairTask?: 'repair' | 'fix';
  /**
   * Part 8, the FRAME step's paid answers, kept before anything else can fail: the first frame answer that goes to its fix
   * (`ATTEMPT`), the answer the version is built from (`FINAL`, `fixed` when it is the fix's), or why the drafted frame stays
   * (`NONE`, a first round only).
   */
  frame?:
    | { stage: 'ATTEMPT'; json: Record<string, unknown> }
    /** Review of part 8 (minor 2): a paid answer as it came, kept before it is assembled; `attempt` is the first answer a fix answers. */
    | { stage: 'ANSWERED'; task: 'frame' | 'frameFix'; json: Record<string, unknown>; attempt: Record<string, unknown> | null }
    | { stage: 'FINAL'; json: Record<string, unknown>; fixed: boolean }
    | { stage: 'NONE'; why: FrameNotApplied };
  /** Part 8: a FRAME correction run as PARTS, and why D4's condition did not hold (decided at PREPARE). */
  frameSkip?: FrameNotApplied;
}

/** A revise round's rows, read once per claim. */
interface RoundRows {
  corrections: CorrectionRow[];
  answered: QuestionRow[];
  versions: PhotoModelVersionRow[];
}

interface Claim {
  set: ProductPhotoSet;
  product: PhotoModelProduct;
  /** The version the round made, when the run is back from its render. */
  roundVersionId: string | null;
  /** The set's stored photos, read once per claim. */
  frames?: Buffer[];
  /** The draft of the version the round started from (`round.baseVersionId`); absent in a FIRST round. */
  baseDraft?: unknown;
  /** The version the round started from, whole (its renders, its report, its frames); absent in a FIRST round. */
  base?: PhotoModelVersionFull;
  /** A revise round's other images, made once per claim in memory and dropped with it. */
  images?: RoundImages;
  /** A revise round's rows, read once per claim. */
  roundRows?: RoundRows;
  /** The authors whose consent did not hold at the last call of this claim (their words were left out). */
  withheld?: Set<string>;
  /** Second review of part 8 (minor 3): a paid answer was kept with `freshAttempts` in this claim; the row's attempts are 0. */
  attemptsReset?: boolean;
  /** OC-17: what a claim of a DETAILED run keeps in memory (`agent-loop.ts`): its yield clock and the images it made. */
  agent?: AgentClaimState;
}

type Next = { next: ClaimedRun };
type StepResult = PhotoModelRowOutcome | Next;
/**
 * A call's result: the answer; `unusable` (the round still has its repair); `failed` (only when the caller asked to `keep`:
 * the call failed for a reason that would end the round, and the caller goes on with what it has: part 8's frame calls); or
 * the run's outcome.
 */
type CallResult = { json: unknown; run: ClaimedRun } | { unusable: true; run: ClaimedRun } | { failed: string; run: ClaimedRun } | { outcome: PhotoModelRowOutcome };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function frameWorkOf(value: unknown): RoundWork['frame'] | undefined {
  if (!isObject(value)) return undefined;
  if (value.stage === 'ATTEMPT' && isObject(value.json)) return { stage: 'ATTEMPT', json: value.json };
  if (value.stage === 'ANSWERED' && isObject(value.json) && (value.task === 'frame' || value.task === 'frameFix')) {
    return { stage: 'ANSWERED', task: value.task, json: value.json, attempt: isObject(value.attempt) ? value.attempt : null };
  }
  if (value.stage === 'FINAL' && isObject(value.json)) return { stage: 'FINAL', json: value.json, fixed: value.fixed === true };
  if (value.stage === 'NONE' && isFrameNotApplied(value.why)) return { stage: 'NONE', why: value.why };
  return undefined;
}

function workOf(value: unknown): RoundWork | null {
  if (!isObject(value) || !isObject(value.photoPlan)) return null;
  const { photos, edge } = value.photoPlan;
  const known = CALL_PHOTO_EDGES.find((candidate) => candidate === edge);
  if (!known || !Array.isArray(photos) || photos.length === 0 || !photos.every((index) => Number.isInteger(index) && index >= 0)) return null;
  const work: RoundWork = { photoPlan: { photos: photos as number[], edge: known } };
  if (typeof value.others === 'number' && Number.isInteger(value.others) && value.others >= 0) work.others = value.others;
  if (value.repairTask === 'repair' || value.repairTask === 'fix') work.repairTask = value.repairTask;
  if (isObject(value.draft)) work.draft = value.draft;
  if (isObject(value.repair) && isObject(value.repair.report)) work.repair = { draft: isObject(value.repair.draft) ? value.repair.draft : null, report: value.repair.report };
  const frame = frameWorkOf(value.frame);
  if (frame) work.frame = frame;
  if (isFrameNotApplied(value.frameSkip)) work.frameSkip = value.frameSkip;
  return work;
}

/** One stored photo at the edge it is sent at: as stored when it is already that small, else scaled down (the same bytes for the same input). */
async function sentPhoto(stored: Buffer, size: { width: number; height: number } | undefined, edge: number): Promise<Buffer> {
  if (size && Math.max(size.width, size.height) <= edge) return stored;
  return sharp(stored).resize({ width: edge, height: edge, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 85 }).toBuffer();
}

/**
 * OC-10a part 7 (spec D1): the photo model job's runner, built like `CaptureJudgeRunner`: a 15 s timer in the API (off
 * under NODE_ENV=test, where tests call `runOnce`), no queue of its own. Each tick fails the runs that used their three
 * claims of a step, then claims due runs one at a time (`PhotoModelRunStore.claim`: SKIP LOCKED, a row lease of 480 s and
 * a lease token every later write carries) and takes each as far as it goes without a worker:
 *
 *   PREPARE       the live set, the slots, the size, the photos of every call (`pickCallImages`, review M9)
 *   (SCAN_MEASURE legacy only, plan rule 32(f), 2026-11-16: the run no longer measures the product's scan; the declared
 *                 size is its measurement. A run stored while it waited there goes on to DRAFT, whatever the worker wrote.)
 *   DRAFT         `blueprintTask` through `AiClient` (`capture-build`, lease scope `build`, the run's one operation id);
 *                 an answer that cannot be read as a blueprint gets the one repair call
 *   BUILD         `runPhotoModelBuild` and the code checks, each in a thread; `build.glb` to the review bucket; the version
 *                 row with its check table and questions; the worker job `photo-model-render`
 *   FIX           the one repair call for a draft that reads but does not build, then BUILD once more
 *   FRAME         part 8b (plan rule 35), only with `PHOTO_MODEL_FRAME_FROM_PHOTOS` on: when the draft has a frame of thin
 *                 metal bars and the call has two frame-view photos (`photoFrameCondition`), after BUILD in a first round
 *                 and straight from PREPARE in a FRAME correction: `frame` and at most one `frameFix` (the bars traced in
 *                 the photos, fitted to the box by `frame-photos.ts`), the bars in place of the drafted frame, then the
 *                 build, the checks and the version as at BUILD. With the flag off no round reaches FRAME (rule 32(f))
 *   RENDER        back from the worker: the round is finished (READY), sent once more, or failed
 *
 * At EVERY claim, before anything is read or spent: the product, its vendor (approved, on the list), the run's photo set
 * (still the product's live set: else the run is cancelled and the purge takes its files), the uploader's consent (still
 * of the version product photos need), and that the set still starts with the frames each version of the round was built
 * from. Before every paid call: the bound on the round's calls (`mayCall`, then `noteCall` on the row), the budget
 * look-ahead (`AiClient.captureCeilings`; a run at a ceiling waits with a date), and the call's start is given back when
 * the fault means it was never billed. Failures follow `run-state.ts`.
 *
 * Runs never overlap in this process; across processes the row lease and SKIP LOCKED keep two runners apart. On shutdown
 * it stops claiming and aborts a call or a build in flight through its signal: the client then books the call at its worst
 * case, so the product's spend shows it (spec D11).
 *
 * SEAM left open: the combined fix call for failing checks (D1's `fix` of a first round): no prompt exists; failing checks
 * are flags and questions on the version. Part 10 (accept) needs nothing here.
 */
@Injectable()
export class PhotoModelRunner implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(PhotoModelRunner.name);
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<PhotoModelRunResult> | null = null;
  private stopped = false;
  private readonly abort = new AbortController();

  constructor(
    private readonly store: PhotoModelRunStore,
    private readonly service: PhotoModelService,
    private readonly pause: PhotoModelPause,
    private readonly ai: AiClient,
    private readonly sets: ProductPhotoSetService,
    private readonly evidence: CaptureEvidenceService,
    private readonly storage: StorageService,
    @Inject(PHOTO_MODEL_BUILDER) private readonly builder: PhotoModelBuilder,
    @Inject(PHOTO_MODEL_JOBS) private readonly jobs: PhotoModelJobs,
    private readonly config: AppConfigService,
    private readonly rounds: PhotoModelRoundStore,
    @Inject(PHOTO_MODEL_SCULPT_JOBS) private readonly sculptJobs: PhotoModelSculptJobs,
    private readonly library: MaterialLibraryService,
  ) {}

  /**
   * OC-17 part A2: the DETAILED engine's steps (`agent-loop.ts`), around this runner's own ways of ending, holding and
   * re-checking a run. Made at its first use; a FAST run never touches it.
   */
  private agentLoop: PhotoModelAgentLoop<Claim> | null = null;
  private get agent(): PhotoModelAgentLoop<Claim> {
    this.agentLoop ??= new PhotoModelAgentLoop<Claim>({
      store: this.store, ai: this.ai, storage: this.storage, sculptJobs: this.sculptJobs, log: this.log, signal: this.abort.signal,
      stopped: () => this.stopped,
      caps: () => this.service.caps,
      formaSpec: () => this.service.formaSpec(),
      fail: (run, code, pauseMs) => this.fail(run, code, pauseMs),
      retryOrFail: (run, code) => this.retryOrFail(run, code),
      shutdown: (run) => this.shutdown(run),
      setStillHolds: (run, claim) => this.setStillHolds(run, claim),
      frames: (run, claim) => this.frames(run, claim),
      enqueueRender: (versionId) => this.enqueue({ type: PHOTO_MODEL_RENDER_JOB, versionId, tries: 1 }),
      afterRender: (run, claim) => this.afterRender(run, claim),
      pauseDetailedStarts: (ms) => this.pause.pauseDetailedStarts(ms),
      // A hand-built test config has no `ai`: the default TTL (120 s).
      aiLeaseTtlSeconds: () => this.config.ai?.leaseTtlSeconds ?? 120,
      finishGlb: (input) => this.builder.finish(input, this.abort.signal),
      roundCorrections: (run) => this.rounds.correctionsOfRound(run.id, run.round.id),
      authorConsentHolds: (userId) => this.service.authorConsentHolds(userId),
      // OC-27 step 1 and D1: read when a round is recorded at PREPARE (a hand-built test config has neither: f1, off).
      finishVersion: () => laterFinishOf(this.config.photoModel.finishVersion) ?? 'f1',
      longCalls: () => this.config.photoModel.complexLongCalls === true,
      leanCost: () => this.config.photoModel.costMode === 'lean',
      marksGate: () => this.config.photoModel.marksGate === true,
      // OC-30 step 2: the library a round with material selection picks from, and the pick in the builder's thread.
      library: {
        version: () => this.config.photoModel.libraryVersion ?? 'v1', pool: (version) => this.library.pool(version), material: (slug, revision) => this.library.material(slug, revision),
        pick: (input) => this.builder.pick(input, this.abort.signal),
      },
      // OC-30 step 6: the product-mask service, when this deployment has one.
      ...(this.config.perception ? { perception: httpPerceptionClient({ ...this.config.perception, signal: this.abort.signal }) } : {}),
    });
    return this.agentLoop;
  }

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.config.photoModel.enabled) return;
    const gate = this.service.gate();
    const warnings = photoModelStartWarnings({
      enabled: true, gate, buildBudgetMicroUsd: this.config.aiCapture.buildMonthlyBudgetMicroUsd, vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      productBudgetMicroUsd: this.config.photoModel.productBudgetMicroUsd, allowedVendors: this.config.photoModel.allowedVendorIds.length,
      detailedWithoutForma: this.config.photoModel.detailedEnabled && this.service.formaSpec() === null,
    });
    for (const warning of warnings) this.log.warn(warning);
    // OC-27 0.5 (2): whether the provider key is there and well formed (its shape only; no provider call, no part of it logged).
    const keyLine = aiKeyStartLine(this.config.ai?.key, this.config.ai?.baseUrl);
    this.log[keyLine.level]({ aiKey: keyLine.aiKey }, keyLine.message);
    if (gate === 'LEASE_TOO_SHORT') {
      this.log.error('Photo model runner not started: the build lease or the row lease would end before the longest call deadline.');
      return;
    }
    this.timer = setInterval(() => void this.tick(), PHOTO_MODEL_TICK_MS);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    // A call in flight ends as AI_ABORTED and is booked at its worst case by the client; a build in flight ends its thread.
    this.abort.abort();
    await this.running?.catch(() => undefined);
  }

  /** One run; a call while one runs joins it instead of starting a second. */
  runOnce(): Promise<PhotoModelRunResult> {
    this.running ??= this.run().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async tick(): Promise<void> {
    try {
      await this.runOnce();
    } catch (error) {
      // Database errors only; the message names no key, prompt or answer.
      this.log.error(`Photo model run failed: ${(error as Error)?.name ?? 'error'}`);
    }
  }

  private async run(): Promise<PhotoModelRunResult> {
    const gate = this.service.gate();
    const result: PhotoModelRunResult = { gate, interrupted: 0, claimed: 0, outcomes: [] };
    if (gate !== 'ON' || this.stopped) return result;
    result.interrupted = await this.store.failInterrupted();
    // OC-17 (spec §5.1, fairness): a DETAILED row given back in this run (a yield, a busy lease) is not taken again in it,
    // however long the run lasts; the next oldest row (a FAST run, say) is claimed instead.
    const givenBack: string[] = [];
    for (let i = 0; i < PHOTO_MODEL_ROWS_PER_RUN && !this.stopped && Date.now() >= this.pause.claimsPausedUntil; i++) {
      // OC-30 step 0 (S0.2.2): a vendor's DETAILED rounds past its share wait at PREPARE.
      const perVendor = this.config.photoModel.detailedRoundsPerVendor ?? 0;
      const row = await this.store.claim(givenBack, perVendor > 0 ? { detailedRoundsPerVendor: perVendor } : {});
      if (!row) break;
      result.claimed++;
      const outcome = await this.process(row);
      if (row.engine === 'DETAILED' && outcome === 'delayed') givenBack.push(row.id);
      result.outcomes.push(outcome);
    }
    return result;
  }

  /** One claimed run: the checks of every claim, then its steps until it waits, ends or is released. */
  async process(claimed: ClaimedRun): Promise<PhotoModelRowOutcome> {
    // Second review of part 8 (minor 3): a fault is counted against the run as it is NOW (its step, its attempts after a paid
    // answer was kept with `freshAttempts`), not as it was claimed.
    let run = claimed;
    let claim: Claim | null = null;
    try {
      const guarded = await this.guard(claimed);
      if (typeof guarded === 'string') return guarded;
      claim = guarded;
      for (let hop = 0; hop < MAX_HOPS; hop++) {
        if (this.stopped) return this.shutdown(run);
        const result = await this.step(run, claim);
        if (typeof result === 'string') return result;
        run = result.next;
      }
      return this.retryOrFail(run, 'INTERNAL');
    } catch (error) {
      // A fault of this code or of the database, not of the run's inputs. Nothing of the run is in the message.
      this.log.error(`Photo model: run ${claimed.id} stopped at ${run.step}: ${(error as Error)?.name ?? 'error'}`);
      try {
        return await this.retryOrFail(claim?.attemptsReset ? { ...run, attempts: 0 } : run, 'INTERNAL');
      } catch {
        return 'lost';
      }
    }
  }

  // ---------------------------------------------------------------------------------------------- every claim's checks

  private async guard(run: ClaimedRun): Promise<Claim | PhotoModelRowOutcome> {
    if (!run.productId || !run.vendorId || !run.evidenceId) return this.cancel(run, run.evidenceId ? 'PRODUCT_GONE' : 'EVIDENCE_GONE');
    const product = await this.service.product(run.productId);
    if (!product || !product.object || product.vendorId !== run.vendorId) return this.cancel(run, 'PRODUCT_GONE');
    // A condition that may pass: the run is held without counting the attempt, and ends at the latest with its photo set.
    if (!product.vendorApproved) return this.hold(run, 'VENDOR_NOT_APPROVED');
    if (!this.service.isVendorAllowed(run.vendorId)) return this.hold(run, 'VENDOR_NOT_ALLOWED');

    // The set ends without telling the run (withdrawal, a withdrawn consent, an admin, approval, 30 days): asked here, every
    // time. "No longer live" is cancel plus purge (the cancel makes the files due; the sweep deletes them after its grace).
    const set = await this.sets.liveSetOfProduct(run.productId);
    if (!set || set.id !== run.evidenceId) return this.cancel(run, set ? 'SET_REPLACED' : 'EVIDENCE_GONE');
    if (!(await this.service.setConsentHolds(set))) return this.cancel(run, 'CONSENT_WITHDRAWN');

    // Review M7: a version records the frames it was built from; the set may only have grown behind them.
    const versions = run.step === 'RENDER' ? await this.store.versionsOfRunUnscoped(run.id) : [];
    const roundVersionId = versions.find((version) => version.roundId === run.round.id)?.id ?? null;
    let base: PhotoModelVersionFull | undefined;
    for (const versionId of [run.round.baseVersionId, roundVersionId]) {
      if (!versionId) continue;
      const version = await this.store.versionForRunner(run.id, versionId);
      if (!version || !startsWithFrames(set.frameShas, version.frameShas)) return this.fail(run, 'SET_CHANGED');
      if (versionId === run.round.baseVersionId) base = version;
    }
    return { set, product, roundVersionId, ...(base === undefined ? {} : { baseDraft: base.draft, base }) };
  }

  /**
   * Review of part 7 (M2, minor 13): the set and the consent ONCE MORE, inside a claim. A claim can send two paid calls and
   * build from photos it read minutes ago; the checks of `guard` are then as old as the claim. Asked immediately before every
   * paid call's start is noted and before the one file is written: the product's live set must still be the run's, and its
   * uploader must still hold the consent. Otherwise the run is cancelled as `guard` would cancel it (a replaced set is
   * SET_REPLACED, a set that ended EVIDENCE_GONE, a withdrawn consent CONSENT_WITHDRAWN) and nothing more is sent or
   * written. Null: go on.
   */
  private async setStillHolds(run: ClaimedRun, claim: Claim): Promise<PhotoModelRowOutcome | null> {
    const set = await this.sets.liveSetOfProduct(claim.product.id);
    if (!set || set.id !== claim.set.id) return this.cancel(run, set ? 'SET_REPLACED' : 'EVIDENCE_GONE');
    if (!(await this.service.setConsentHolds(set))) return this.cancel(run, 'CONSENT_WITHDRAWN');
    return null;
  }

  /**
   * Review of part 7 (minor 2): a write that keeps a paid answer is tried once more when the statement itself fails (a
   * dropped connection), before the answer is given up to the next claim, which would pay for it again. A write that
   * answers "the lease is lost" is not a failure and is not repeated.
   */
  private async twice<T>(write: () => Promise<T>): Promise<T> {
    try {
      return await write();
    } catch {
      return write();
    }
  }

  private step(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    // OC-17: every step below is the FAST engine's. A DETAILED run is never walked through them: it has steps of its own
    // (`agent-loop.ts`; PREPARE and RENDER are shared by name only, and its RENDER comes back to `afterRender` here).
    if (run.engine === 'DETAILED') return this.agent.step(run, claim);
    if (run.engine !== 'FAST') return this.fail(run, 'ROUND_NOT_SUPPORTED');
    switch (run.step) {
      case 'PREPARE': return this.prepare(run, claim);
      case 'SCAN_MEASURE': return this.afterScan(run);
      case 'DRAFT': return this.draft(run, claim);
      // A revise round's repair re-sends its own task with what was wrong (`roundTask`'s `previous`), never the first
      // draft's repair, which knows no correction.
      case 'FIX': return kindOf(run) === 'REVISE' ? this.revise(run, claim) : this.draft(run, claim);
      case 'REVISE': return this.revise(run, claim);
      case 'BUILD': return this.build(run, claim);
      case 'RENDER': return this.afterRender(run, claim);
      case 'FRAME': return this.frame(run, claim);
      // SIZE_QUESTION and READY are never claimed (they wait for a person).
      default: return this.fail(run, 'ROUND_NOT_SUPPORTED');
    }
  }

  // ------------------------------------------------------------------------------------------------------------- steps

  private async prepare(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    // Part 9: a CORRECTION (PARTS, SURFACE), ANSWER or PHOTOS_ADDED round goes PREPARE -> REVISE. Part 8: a FRAME correction
    // goes PREPARE -> FRAME when D4's condition holds on the base draft and the run's scan, else PREPARE -> REVISE as PARTS.
    // Rule 32(f): the run's stored scan measure is never read. Part 8b: with the frame measured against the photos the
    // condition is `photoFrameCondition` (a thin frame, two frame-view photos); with the flag off it is D4's without a scan,
    // which never holds, and the round runs as PARTS with the reason the condition gives (no thin frame, or no scan).
    if (run.round.origin !== 'FIRST') {
      const size = sizeOf(claim.product);
      if (run.round.layer === 'FRAME' && size && claim.base && isObject(claim.base.draft)) {
        const condition = this.photoFrames(run)
          ? photoFrameCondition(claim.base.draft, this.frameViews(claim, range(0, claim.set.frameCount)))
          : frameConditionOf(claim.base.draft, null, boxMmOf(size));
        if (condition.run) return this.prepareFrame(run, claim);
        return this.prepareRevise(run, claim, condition.skip ?? 'NOT_RUN');
      }
      return this.prepareRevise(run, claim, run.round.layer === 'FRAME' ? 'NOT_RUN' : undefined);
    }
    if (missingPhotoSlots(claim.set.slots).length > 0 || !sizeOf(claim.product)) return this.fail(run, 'NOT_READY_TO_BUILD');
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return frames;
    // D9: the photos of every call of this round, chosen once from their sizes; over 12 MiB every photo goes to 1024 px.
    let plan: PhotoPlan | null = null;
    for (const edge of CALL_PHOTO_EDGES) {
      const photos = [];
      for (const [index, frame] of frames.entries()) photos.push({ index, slot: claim.set.slots[index] ?? null, bytes: (await sentPhoto(frame, claim.set.frames[index], edge)).length });
      const pick = pickCallImages({ task: 'draft', photos });
      if (pick.fits) {
        plan = { photos: pick.photos, edge };
        break;
      }
    }
    if (!plan) return this.fail(run, 'INPUTS_UNREADABLE');
    const work: RoundWork = { photoPlan: plan };
    // Plan rule 32(f): no scan is measured, whatever the run's `scanAssetId` says (a run stored before may name one); the
    // declared size is the measurement.
    return this.advance(run, 'DRAFT', work);
  }

  /**
   * Part 9: PREPARE of a round after the first. The base version must be there (the guard read it); the set must still
   * have its required views and the product a size. The round's images (the base's six views on one sheet, one image per
   * marked point) are made in memory and measured, and the photos are chosen once for every call of the round (D9:
   * `pickCallImages` with the marked photos, which are never dropped, and the other images' sizes; over 12 MiB every photo
   * goes to 1024 px). Photos keep set order, so the photo prefix of the round's calls is the same bytes every time (the
   * cache); "the referred ones first" is read as "the referred ones are kept first", not as a new order.
   */
  private async prepareRevise(run: ClaimedRun, claim: Claim, frameSkip?: FrameNotApplied): Promise<StepResult> {
    if (kindOf(run) !== 'REVISE') return this.fail(run, 'ROUND_NOT_SUPPORTED');
    if (!claim.base || !isObject(claim.base.draft)) return this.fail(run, 'INTERNAL');
    if (missingPhotoSlots(claim.set.slots).length > 0 || !sizeOf(claim.product)) return this.fail(run, 'NOT_READY_TO_BUILD');
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return frames;
    const prepared = await this.roundInputOf(run, claim);
    if ('outcome' in prepared) return prepared.outcome;
    const others = otherImagesOf(prepared.images).map((other) => other.image.length);
    const referredPhotos = (await this.rounds.correctionsOfRound(run.id, run.round.id)).flatMap((row) => (row.photo ? [row.photo.index] : []));
    let plan: (PhotoPlan & { others: number }) | null = null;
    for (const edge of CALL_PHOTO_EDGES) {
      const photos = [];
      for (const [index, frame] of frames.entries()) photos.push({ index, slot: claim.set.slots[index] ?? null, bytes: (await sentPhoto(frame, claim.set.frames[index], edge)).length });
      const pick = pickCallImages({ task: 'revise', photos, otherBytes: others, referredPhotos });
      if (pick.fits) {
        plan = { photos: pick.photos, edge, others: pick.others };
        break;
      }
    }
    if (!plan) return this.fail(run, 'INPUTS_UNREADABLE');
    return this.advance(run, 'REVISE', { photoPlan: { photos: plan.photos, edge: plan.edge }, others: plan.others, ...(frameSkip ? { frameSkip } : {}) });
  }

  /**
   * Part 8: PREPARE of a FRAME correction that runs as one (D4's condition holds). As `prepareRevise`, the base, the slots, the
   * size, the photos and the round's images are read and checked here; which photos and images the frame call carries is the
   * FRAME step's choice (`framePlan`), once the map is drawn. The plan here is every photo at the larger edge.
   */
  private async prepareFrame(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    if (missingPhotoSlots(claim.set.slots).length > 0 || !sizeOf(claim.product)) return this.fail(run, 'NOT_READY_TO_BUILD');
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return frames;
    const prepared = await this.roundInputOf(run, claim);
    if ('outcome' in prepared) return prepared.outcome;
    return this.advance(run, 'FRAME', { photoPlan: { photos: range(0, Math.min(frames.length, 12)), edge: CALL_PHOTO_EDGES[0] } });
  }

  /**
   * Part 9, a round's rows and images, read once per claim: the run's corrections, answered questions and versions (what
   * `roundInputParts` makes the task's parts of, per call, with the authors' consent of that moment), and the images
   * (`roundImages`). The base version's renders are read from the review bucket with the row's own keys
   * (`getPhotoModelObject` checks each against the run, the version and its hash). A storage fault is tried again, counted;
   * renders that are gone leave the sheet and the render halves out.
   */
  private async roundInputOf(run: ClaimedRun, claim: Claim): Promise<{ rows: RoundRows; images: RoundImages } | { outcome: PhotoModelRowOutcome }> {
    if (claim.roundRows && claim.images) return { rows: claim.roundRows, images: claim.images };
    const base = claim.base!;
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const rows = await this.roundRowsOf(run);
    const own = rows.corrections.filter((row) => row.roundId === run.round.id).sort((a, b) => a.position - b.position);

    let renders: Record<PhotoModelView, Uint8Array> | null = null;
    const keys = base.filesPurged ? null : parseRenders(base.renders, base);
    if (keys) {
      try {
        const read: Partial<Record<PhotoModelView, Uint8Array>> = {};
        for (const render of keys) read[render.view] = (await this.storage.getPhotoModelObject(render.key, { runId: run.id, n: base.n })).data;
        renders = PHOTO_MODEL_VIEWS.every((view) => read[view]) ? (read as Record<PhotoModelView, Uint8Array>) : null;
      } catch {
        return { outcome: await this.retryOrFail(run, 'STORAGE_UNAVAILABLE') };
      }
    }
    let images: RoundImages;
    try {
      images = await roundImages({ renders, frames, points: own, baseVersionId: base.id });
    } catch {
      return { outcome: await this.retryOrFail(run, 'INPUTS_UNREADABLE') };
    }
    claim.roundRows = rows;
    claim.images = images;
    return { rows, images };
  }

  private async roundRowsOf(run: ClaimedRun): Promise<RoundRows> {
    const [corrections, answered, versions] = await Promise.all([
      this.rounds.correctionsOfRunUnscoped(run.id), this.rounds.questionsOfRunUnscoped(run.id, 'ANSWERED'), this.store.versionsOfRunUnscoped(run.id),
    ]);
    return { corrections, answered, versions };
  }

  /** The task's parts from the round's rows, the authors in `withheld` left out (`roundInputParts`). */
  private partsOf(run: ClaimedRun, rows: RoundRows, images: RoundImages | null, withheld: ReadonlySet<string>, sent: readonly OtherImage[] = []): RoundInputParts {
    return roundInputParts({
      roundId: run.round.id, baseVersionId: run.round.baseVersionId, corrections: rows.corrections, answered: rows.answered, versions: rows.versions, withheld,
      imageOfPoint: (position) => {
        const look = images?.looks.find((candidate) => candidate.point === position);
        const inRequest = look !== undefined && sent.some((other) => other.image === look.image);
        return { image: inRequest, render: inRequest && look.render };
      },
    });
  }

  /**
   * Review of part 9 (B1): the OBJECT_CAPTURE consent of every author whose words the round would send, asked right before
   * the call. Returns the authors whose consent no longer holds (an author whose account is gone is ''), or the outcome
   * when the round's OWN author has withdrawn: the round ends as CONSENT_WITHDRAWN and nothing is sent. The set's uploader
   * is asked by `setStillHolds` as before.
   */
  private async withheldAuthors(run: ClaimedRun, parts: RoundInputParts): Promise<{ withheld: Set<string> } | { outcome: PhotoModelRowOutcome }> {
    const withheld = new Set<string>();
    for (const author of [...new Set([...parts.authors, ...parts.ownAuthors])]) {
      if (author === '' || !(await this.service.authorConsentHolds(author))) withheld.add(author);
    }
    if (parts.ownAuthors.some((author) => withheld.has(author))) return { outcome: await this.fail(run, 'CONSENT_WITHDRAWN') };
    return { withheld };
  }

  /**
   * Review of part 9 (B1): the authors' consent asked once more immediately before a call's start is noted (as the set and the
   * uploader's consent are, `call`). A withdrawn own author ends the round; an earlier author who withdrew in this instant
   * makes the claim end unsent, and the next claim builds the task without their words.
   */
  private authorsRecheck(input: RoundInputParts): (current: ClaimedRun) => Promise<PhotoModelRowOutcome | null> {
    return async (current) => {
      for (const author of [...new Set([...input.authors, ...input.ownAuthors])]) {
        if (author !== '' && (await this.service.authorConsentHolds(author))) continue;
        if (input.ownAuthors.includes(author)) return this.fail(current, 'CONSENT_WITHDRAWN');
        return (await this.store.release(current, { afterMs: 1000, countAttempt: false, code: 'CONSENT_CHANGED' })) ? 'delayed' : 'lost';
      }
      return null;
    };
  }

  /** Part 9: the round's stated counts without its images (for the check row at BUILD, which may be a later claim). */
  private async roundCounts(run: ClaimedRun, claim: Claim): Promise<RoundInputParts> {
    return this.partsOf(run, claim.roundRows ?? (await this.roundRowsOf(run)), null, claim.withheld ?? new Set());
  }

  /**
   * Part 9: REVISE, and FIX of a revise round. One paid call (`roundTask` through `call`) with the base version's draft and
   * report, the photos of the round's plan, the sheet of the base's six views and one image per marked point, this round's
   * points, every earlier sentence, stated count and answer of the run. Its answer is `{plan, revised, questions}`; only the
   * blueprint is kept, with the answer's questions in it (they are the version's questions: `versionQuestions` reads them
   * there), and the `uncertain` strings it copied from the base dropped (they were asked already).
   *  - an answer that cannot be read, or carries no blueprint the engine reads: the round's one repair, the same task with
   *    what was wrong (task `repair`, the revise task's limits);
   *  - at FIX (the blueprint read but did not build): the same task with that blueprint and the build's notes;
   *  - after the repair: DRAFT_UNUSABLE, and the run goes back to READY with the round counted (`failRound`).
   */
  private async revise(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const kind = kindOf(run);
    const work = workOf(run.work);
    const size = sizeOf(claim.product);
    const base = claim.base;
    if (kind !== 'REVISE' || !work || !size || !base || !isObject(base.draft) || (run.step === 'FIX' && !work.repair)) return this.fail(run, 'INTERNAL');
    const prepared = await this.roundInputOf(run, claim);
    if ('outcome' in prepared) return prepared.outcome;
    const { rows, images } = prepared;
    const origin = run.round.origin === 'FIRST' ? 'CORRECTION' : run.round.origin;
    // Part 8 (D6): a FRAME correction that D4's condition does not let the frame layer take runs as a PARTS round.
    const layer = run.round.layer === 'FRAME' ? 'PARTS' : run.round.layer === 'PARTS' || run.round.layer === 'SURFACE' ? run.round.layer : null;
    const others = otherImagesOf(images).slice(0, work.others ?? 0);
    // B1: the authors' consent right before this call; a withdrawn author's earlier words, answers and counts are left out.
    const check = await this.withheldAuthors(run, this.partsOf(run, rows, images, new Set(), others));
    if ('outcome' in check) return check.outcome;
    claim.withheld = check.withheld;
    const input = this.partsOf(run, rows, images, check.withheld, others);
    const task: CallTask = work.repair ? work.repairTask ?? 'repair' : 'revise';
    const text = roundTask({
      product: { name: claim.product.name, category: claim.product.category, ...size },
      origin, layer, draft: base.draft, build: baseReportOf(base),
      points: input.points, earlier: input.earlier, counts: input.counts, answers: input.answers,
      addedPhotos: run.round.origin === 'PHOTOS_ADDED' ? range(base.frameShas.length, claim.set.frameCount) : [],
      sheet: others.some((other) => other.sheet),
      ...(work.repair ? { previous: { blueprint: work.repair.draft, notes: notesOf(work.repair.report) } } : {}),
    });
    const answer = await this.call(run, claim, work, task, text, kind, others, this.authorsRecheck(input));
    if ('outcome' in answer) return answer.outcome;
    if ('failed' in answer) return this.fail(answer.run, answer.failed);

    const revised = 'unusable' in answer ? null : storableDraft(revisedOf(answer.json));
    const read = revised ? blueprintFromDraft(revised, size) : { blueprint: null, notes: ['the answer has no "revised" blueprint object'] };
    if (revised && read.blueprint) {
      const json = 'json' in answer ? answer.json : null;
      const questions = isObject(json) && Array.isArray(json.questions) ? json.questions : [];
      const baseUncertain = new Set(Array.isArray(base.draft.uncertain) ? base.draft.uncertain : []);
      const draft = { ...revised, questions, uncertain: (Array.isArray(revised.uncertain) ? revised.uncertain : []).filter((entry) => !baseUncertain.has(entry)) };
      const kept = storableDraft(draft);
      if (kept) {
        return this.twice(() => this.advance(answer.run, 'BUILD', {
          photoPlan: work.photoPlan, ...(work.others === undefined ? {} : { others: work.others }), ...(work.frameSkip ? { frameSkip: work.frameSkip } : {}), draft: kept,
        }));
      }
    }
    if (task === 'revise' && mayCall(kind, answer.run.roundTasks, 'repair')) {
      const next: RoundWork = { ...work, repairTask: 'repair', repair: { draft: revised, report: { ok: false, notes: read.notes } } };
      if (!(await this.twice(() => this.store.saveWork(answer.run, { ...next })))) return 'lost';
      return { next: { ...answer.run, work: { ...next } } };
    }
    return this.fail(answer.run, 'DRAFT_UNUSABLE');
  }

  /**
   * Legacy (plan rule 32(f), 2026-11-16): a run stored while it waited for `photo-model-scan`. The scan is no longer the
   * run's measurement, so whatever the worker wrote (a measure, a failure code, nothing yet) is not read, no job is sent
   * again and no size question is asked: the round goes on to DRAFT with the declared size. A late result of the job is
   * refused by its own guard (the run is no longer at SCAN_MEASURE).
   */
  private afterScan(run: ClaimedRun): Promise<StepResult> {
    return this.advance(run, 'DRAFT');
  }

  /**
   * DRAFT, and FIX for a draft that did not build: one paid call whose answer is the draft. At DRAFT the task is `draft`,
   * or `repair` when the first answer could not be read; at FIX it is `repair` with what the build reported. A round has
   * ONE repair: an answer that is still unusable after it fails the round (DRAFT_UNUSABLE).
   * SEAM (parts 4 and 8): the combined fix call for failing checks (task `fix`) has no prompt yet; a version's failing
   * checks are flags and questions.
   */
  private async draft(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const work = workOf(run.work);
    const size = sizeOf(claim.product);
    if (!work || !size || (run.step === 'FIX' && !work.repair)) return this.fail(run, 'INTERNAL');
    const facts: ProductFacts = { name: claim.product.name, category: claim.product.category, ...size };
    const task = work.repair ? 'repair' : 'draft';
    const text = work.repair ? repairTask(facts, work.repair.draft, work.repair.report) : blueprintTask(facts, { questions: true });
    const answer = await this.call(run, claim, work, task, text, 'FIRST', []);
    if ('outcome' in answer) return answer.outcome;

    if ('failed' in answer) return this.fail(answer.run, answer.failed);
    const candidate = 'unusable' in answer ? null : task === 'repair' ? draftOfRepairAnswer(answer.json) : answer.json;
    const draft = storableDraft(candidate);
    // Reading a draft is cheap (no geometry is built): whether it BUILDS is the build thread's to find out.
    const read = draft ? blueprintFromDraft(draft, size) : { blueprint: null, notes: ['the answer is not a blueprint object'] };
    // The paid answer is kept by ONE statement (the step and the draft together); should that statement fail it is tried once more.
    if (draft && read.blueprint) return this.twice(() => this.advance(answer.run, 'BUILD', { photoPlan: work.photoPlan, draft }));
    if (task === 'draft' && mayCall('FIRST', answer.run.roundTasks, 'repair')) {
      const next: RoundWork = { photoPlan: work.photoPlan, repair: { draft, report: { ok: false, notes: read.notes } } };
      if (!(await this.twice(() => this.store.saveWork(answer.run, { ...next })))) return 'lost';
      return { next: { ...answer.run, work: { ...next } } };
    }
    return this.fail(answer.run, 'DRAFT_UNUSABLE');
  }

  /**
   * BUILD: the build in its thread. A draft that does not build goes to its repair (FIX). Part 8: a first round whose draft
   * has a frame of thin metal bars that the run's scan can measure (D4) goes on to FRAME, which writes the version; otherwise
   * the checks, the version, its file and its render job (`recordBuilt`).
   */
  private async build(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const work = workOf(run.work);
    const size = sizeOf(claim.product);
    const draft = storableDraft(work?.draft);
    if (!work || !size || !draft) return this.fail(run, 'INTERNAL');
    const built = await this.buildDraft(run, claim, draft, size);
    if ('outcome' in built) return built.outcome;
    const { output } = built;
    const kind = kindOf(run);
    if (!builtWell(output)) {
      // The draft reads but does not build: the round's one repair call, when it is still unused (BUILD -> FIX -> BUILD).
      // Review of part 9 (minor 4, D1): in a revise round whose repair is spent (an unreadable answer took it), the one
      // `fix` call of the round takes the build's error instead. A first round keeps its one repair.
      const repairTask = mayCall(kind, run.roundTasks, 'repair') ? 'repair' : kind === 'REVISE' && mayCall(kind, run.roundTasks, 'fix') ? 'fix' : null;
      if (!repairTask) return this.fail(run, 'DRAFT_UNUSABLE');
      const report = { ok: false, notes: output.report.notes, issues: output.report.issues };
      return this.advance(run, 'FIX', {
        photoPlan: work.photoPlan, ...(work.others === undefined ? {} : { others: work.others }), ...(work.frameSkip ? { frameSkip: work.frameSkip } : {}), repairTask, repair: { draft, report },
      });
    }
    // Part 8 (D1, D4): the drafted frame built; when the frame layer can measure it, it replaces it. Nothing is checked or
    // written here: FRAME builds, checks and writes the version, and falls back to this draft when the frame layer cannot apply.
    // Rule 32(f): no scan is read; part 8b: with the flag on the frame is measured against the round's frame-view photos.
    if (kind === 'FIRST' && this.photoFrames(run) && photoFrameCondition(draft, this.frameViews(claim, work.photoPlan.photos)).run) {
      return this.advance(run, 'FRAME', { photoPlan: work.photoPlan, draft });
    }
    // A FRAME correction run as PARTS (D6): the version says the frame layer did not apply, and why.
    const record = run.round.layer === 'FRAME' ? frameNotApplied(work.frameSkip ?? 'NOT_RUN', 'PARTS') : null;
    return this.recordBuilt(run, claim, work, draft, size, output, record);
  }

  /** One build in the build thread. The build reads the stored photos (2048 px), all of them, by the set's own numbers. */
  private async buildDraft(run: ClaimedRun, claim: Claim, draft: Record<string, unknown>, size: BuildSize): Promise<{ output: PhotoModelDraftOutput } | { outcome: PhotoModelRowOutcome }> {
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    try {
      return { output: await this.builder.build({ draft, size, photos: frames, options: PHOTO_MODEL_BUILD_OPTIONS }, this.abort.signal) };
    } catch (error) {
      return { outcome: await this.threadFault(run, error) };
    }
  }

  /** A fault of the build or the check thread: a stop, a full queue (not counted), or a fault that may pass (counted). */
  private async threadFault(run: ClaimedRun, error: unknown): Promise<PhotoModelRowOutcome> {
    if (!(error instanceof PhotoModelBuildError)) throw error;
    if (error.code === 'ABORTED') return this.shutdown(run);
    if (error.code === 'QUEUE_FULL') return (await this.store.release(run, { afterMs: PHOTO_MODEL_INPUT_RETRY_MS, countAttempt: false, code: 'BUILD_BUSY' })) ? 'delayed' : 'lost';
    return this.retryOrFail(run, 'INPUTS_UNREADABLE');
  }

  /**
   * A draft that built: the code checks in their thread, the rows of rule 19 and of the frame layer, then the version, its file
   * and its render job. `record` is what the frame layer did in this round (part 8), null when it had nothing to do.
   */
  private async recordBuilt(
    run: ClaimedRun, claim: Claim, work: RoundWork, draft: Record<string, unknown>, size: BuildSize, output: PhotoModelDraftOutput, given: FrameRecord | null,
  ): Promise<StepResult> {
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return frames;
    if (!output.glb) return this.fail(run, 'INTERNAL');
    // D4, by part 4's one rule (`frameLayerCondition`): asked without a scan it says "unmeasured" exactly when the draft has
    // frame cylinders of a metal no thicker than a bar.
    const framePresent = frameLayerCondition(draft, null).unmeasured;
    // Part 8 let a later round keep a base's measured frame (`inheritedFrameRecord`). Plan rule 32(f): a scan never measures a
    // version built now, so a scan-measured record is never inherited; part 8b: a frame fitted from the photos that the round
    // left exactly as it was keeps its record, its ends checked again against this draft's parts.
    let record = given;
    if (!record && this.photoFrames(run) && claim.base && isObject(claim.base.frame) && claim.base.frame.source === 'PHOTOS') {
      record = inheritedFrameRecord(claim.base.frame, claim.base.draft, draft, boxMmOf(size));
    }
    // Review of part 8 (minor 7): a thin frame the frame layer could not measure says why. Rule 32(f): with the flag off no
    // scan is read, so that is NO_SCAN for every thin frame drawn from the photos; part 8b: with it on, ONE_VIEW when fewer
    // than two frame-view photos could be used, else NOT_RUN (a later round changed a fitted frame).
    if (!record && framePresent) {
      const condition = this.photoFrames(run) ? photoFrameCondition(draft, this.frameViews(claim, work.photoPlan.photos)) : frameConditionOf(draft, null, boxMmOf(size));
      if (condition.skip && condition.unmeasured) record = frameNotApplied(condition.skip);
    }
    let table: CheckTable;
    try {
      table = await this.builder.check({
        // Rule 32(f): no scan measure; the size row is SIZE_UNCHECKED (the declared size is the measurement).
        output, size, photos: frames, scan: null,
        // Part 8: the ends of the bars the frame layer built (`checkConnections`), for FRAME_END_LOOSE; null when it built none.
        framePresent, connections: connectionsInputOf(record),
        // The file is validated by the render job; a version that fails it never becomes READY.
        validation: null,
      }, this.abort.signal);
    } catch (error) {
      return this.threadFault(run, error);
    }
    if (output.glb.byteLength > PHOTO_MODEL_BUILD_MAX_BYTES) return this.fail(run, 'BUILD_TOO_LARGE');
    // Rule 19, for every round after the first (parts 8 and 9): what the round changed against the version it started from.
    // A part that disappeared, or a change outside the round's layer, is a FAIL row of the version (`round-checks.ts`); no
    // other check looks at what was there before. Part 8: a FRAME round may replace exactly the frame's own parts (what the bars
    // replaced and became); a FRAME correction run as PARTS may change exactly the frame's parts of either draft. A FIRST round
    // has no base and gets no such row.
    if (claim.baseDraft !== undefined) {
      // Review of part 8 (M1): only a frame the bars replaced (`replaceFrame` ran) may lose its old parts without a FAIL; in a
      // FRAME correction run as PARTS the frame's parts may change, but one the revise answer left out is PARTS_REMOVED.
      const frameRows = run.round.layer !== 'FRAME' ? {}
        : given?.applied ? { replacedParts: [...given.removed, ...given.parts] } : { frameParts: [...new Set([...framePartIds(claim.baseDraft), ...framePartIds(draft)])] };
      table = withCheckRows(table, roundChangeRows({ previous: claim.baseDraft, next: draft, layer: run.round.layer, ...frameRows }));
    }
    // Part 9: stated counts that no code counted in this round are said to be unchecked, never passed silently. Part 8: when
    // the frame's bars were built (or kept, and checked again), the program counts the legs (COUNT_DIFFERS); the rest stay unchecked.
    let statedLegs: number | undefined;
    if (run.round.origin !== 'FIRST') {
      const counts = (await this.roundCounts(run, claim)).counts;
      if (record?.applied) statedLegs = counts.filter((count) => count.key === 'LEGS').at(-1)?.count;
      const unchecked = countsUncheckedRow(record?.applied ? counts.filter((count) => count.key !== 'LEGS') : counts);
      if (unchecked) table = withCheckRows(table, [unchecked]);
    }
    table = withFrameRows(table, { record, framePresent, statedLegs, basePieces: given?.applied && run.round.layer === 'FRAME' ? framePiecesOf(claim.base?.frame) : null });

    const n = 1 + Math.max(0, ...(await this.store.versionsOfRunUnscoped(run.id)).map((version) => version.n));
    // The set and the consent once more, and the lease, immediately before the one file the API writes (review B1): a run
    // that was cancelled, or whose set ended or was replaced meanwhile, writes nothing.
    const ended = await this.setStillHolds(run, claim);
    if (ended) return ended;
    if (!(await this.store.renew(run))) return 'lost';
    try {
      await this.storage.putPhotoModelBuild(run.id, n, output.glb);
    } catch {
      return this.retryOrFail(run, 'STORAGE_UNAVAILABLE');
    }
    const version = await this.store.recordVersion(run, {
      // Part 8: what the frame layer did (its bars, ends, legs and pieces, or why it did not apply); never sent to a vendor.
      draft, frame: record ? (record as unknown as Record<string, unknown>) : null,
      buildReport: { ...output.report, photoPlan: work.photoPlan },
      // D5: the check table is stored with the version (rule 19: nothing ships silently); FAIL rows open questions (D7).
      checks: table.rows,
      frameShas: claim.set.frameShas,
      questions: versionQuestions(table.rows, draft),
      renderDeadlineSeconds: PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render,
    });
    if (!version) return 'lost';
    if (version.n !== n) this.log.error(`Photo model: version ${version.id} got number ${version.n}, its build was written for ${n}; the render job will find no file.`);
    await this.enqueue({ type: PHOTO_MODEL_RENDER_JOB, versionId: version.id, tries: 1 });
    return 'waiting-worker';
  }

  // ------------------------------------------------------------------------------------------------- part 8: the frame layer

  /**
   * FRAME (spec D4, D6; part 8, part 8b): the frame as bars traced in the frame-view photos, fitted to the declared box by the
   * program (`frame-photos.ts`), with, in a FRAME correction, the vendor's points. One `frame` call; when the program finds a
   * bar the photos do not place, an end in the air, a stated leg count the frame does not have, a bar through a part or no
   * bar at all, one `frameFix` call with what it found. The bars replace the draft's frame (`replaceFrame`: nothing else
   * changes), and the version is built, checked and written here (FRAME -> RENDER).
   *  - First round: the draft is the round's (BUILD proved it builds). Nothing the frame layer does fails the round: a failed or
   *    unusable call, the product's cap, an answer without one buildable bar, a framed draft that does not build: the drafted
   *    frame stays and the version says why (FRAME_UNMEASURED NOT_CHECKED).
   *  - FRAME round: the draft is the base version's. A frame call that fails fails the round (part 9's rule gives it back when
   *    nothing was started); a framed draft that does not build fails it as DRAFT_UNUSABLE.
   *  - Either: a fix that fails keeps the first answer, its faults FAIL rows. Every paid answer is kept on the row (`work.frame`)
   *    before anything else can fail; a later claim builds from it without paying again.
   */
  private async frame(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const kind = kindOf(run);
    const work = workOf(run.work);
    const size = sizeOf(claim.product);
    const source = kind === 'FIRST' ? storableDraft(work?.draft) : storableDraft(claim.base?.draft);
    if (!work || !size || !source || kind === 'REVISE') return this.fail(run, 'INTERNAL');
    const box = boxMmOf(size);
    // Part 8b: the frame-view photos of the round's plan (BACK and CLOSEUP travel as evidence, never fitted). The plan is the
    // same on every claim, so a later claim re-assembles a kept answer from the same evidence. With the flag off (a run stored
    // at FRAME before rule 32(f)), or should the condition not hold now, a first round keeps its draft.
    const views = this.frameViews(claim, work.photoPlan.photos);
    const condition = this.photoFrames(run) ? photoFrameCondition(source, views) : null;
    const evidence = condition?.run ? photoFrameEvidenceOf(source, box, views) : null;
    if (!evidence) {
      const why = condition?.skip ?? 'NOT_RUN';
      return kind === 'FIRST' ? this.buildFramed(run, claim, work, source, size, frameNotApplied(why), null) : this.fail(run, condition ? 'INPUTS_UNREADABLE' : 'INTERNAL');
    }

    // A FRAME round's rows and the images of its marked points (made once per claim, in memory).
    let rows: RoundRows | null = null;
    let images: RoundImages | null = null;
    if (kind === 'FRAME') {
      const prepared = await this.roundInputOf(run, claim);
      if ('outcome' in prepared) return prepared.outcome;
      ({ rows, images } = prepared);
    }
    const statedOf = (input: RoundInputParts | null): StatedCounts => {
      const legs = input?.counts.filter((count) => count.key === 'LEGS').at(-1)?.count;
      return legs === undefined ? {} : { legs };
    };

    const frameWork = work.frame;
    if (frameWork?.stage === 'NONE') return kind === 'FIRST' ? this.buildFramed(run, claim, work, source, size, frameNotApplied(frameWork.why), null) : this.fail(run, 'DRAFT_UNUSABLE');
    if (frameWork?.stage === 'FINAL' || frameWork?.stage === 'ANSWERED' || frameWork?.stage === 'ATTEMPT') {
      // Second review (minor 7): a paid answer replayed by a later claim is held to the stated counts of the authors whose consent
      // holds NOW (a withdrawn author's count must not decide whether a fix is sent); a withdrawn own author ends the round.
      let counted: RoundInputParts | null = null;
      if (rows) {
        const check = await this.withheldAuthors(run, this.partsOf(run, rows, null, new Set()));
        if ('outcome' in check) return check.outcome;
        claim.withheld = check.withheld;
        counted = this.partsOf(run, rows, null, check.withheld);
      }
      if (frameWork.stage === 'FINAL') return this.finishFrame(run, claim, work, source, size, evidence, frameWork.json, frameWork.fixed, statedOf(counted), kind);
      // Review of part 8 (minor 2): a paid answer kept on the row by an earlier claim is assembled, never asked for again.
      if (frameWork.stage === 'ANSWERED') return this.afterFrameAnswer(run, claim, work, source, size, evidence, frameWork.task, frameWork.json, frameWork.attempt, statedOf(counted), kind);
      // Second review (minor 2): on the step's last claim a first answer that waits for its fix is kept as it is (its faults are rows).
      if (run.attempts >= PHOTO_MODEL_MAX_ATTEMPTS) return this.keepFrame(run, claim, work, source, size, evidence, frameWork.json, false, statedOf(counted), kind);
    }
    // Review of part 8 (minor 1), second review (minor 2): a first round on its last claim of the step, with no paid answer on
    // the row, does not risk its buildable model on another call.
    if (kind === 'FIRST' && run.attempts >= PHOTO_MODEL_MAX_ATTEMPTS) return this.frameNone(run, claim, work, source, size, 'RETRIES_USED');

    // The images: (a FRAME round) the first two marked points' images after the photos; no map (part 8b: the photos are the
    // measurement). The frame-view photos are never dropped (`pickCallImages` drops only unmarked close-ups).
    const looks = images ? otherImagesOf(images).filter((other) => !other.sheet).slice(0, 2) : [];
    const plan = await this.framePlan(run, claim, work, looks);
    if ('outcome' in plan) return plan.outcome;
    if (!plan.fits) return kind === 'FIRST' ? this.frameNone(run, claim, work, source, size, 'INPUT_TOO_LARGE') : this.fail(run, 'INPUTS_UNREADABLE');

    // A FRAME round: the authors' consent right before the call (review of part 9, B1); a withdrawn earlier author's words are left out.
    let input: RoundInputParts | null = null;
    if (rows) {
      const check = await this.withheldAuthors(run, this.partsOf(run, rows, images, new Set(), plan.others));
      if ('outcome' in check) return check.outcome;
      claim.withheld = check.withheld;
      input = this.partsOf(run, rows, images, check.withheld, plan.others);
    }
    const stated = statedOf(input);
    const text = photoFrameTask({
      product: { name: claim.product.name, category: claim.product.category, ...size },
      // pm-8: each photo's size as sent, so the model's units cannot be read two ways.
      views: evidence.views.map(({ photo, slot }) => ({ photo, slot, ...sentSizeOf(claim.set.frames[photo]!, plan.photoPlan.edge) })), supports: photoFrameSupportsOf(evidence.geometry),
      currentFrame: evidence.currentFrame, toleranceMm: evidence.toleranceMm,
      points: input?.points ?? [], earlier: input?.earlier ?? [], answers: input?.answers ?? [], counts: input?.counts ?? [],
    });
    const attempt = frameWork?.stage === 'ATTEMPT' ? frameWork.json : null;
    const task: CallTask = attempt ? 'frameFix' : 'frame';
    let callText = text;
    if (attempt) {
      const found = frameFixInput(assemblePhotoFrameSafely(attempt, evidence, source, stated));
      callText = photoFrameFixTask(text, attempt, found.dangling, found.lines);
    }
    // Part 8b: the frame-from-photos calls (frame and frameFix) go at medium; every other task stays at high. The first paid
    // trial (OC-10a "Part 8b — first paid trial", 2026-11-16) used all 32 000 output tokens thinking at high, with no answer;
    // medium answered in 129 and 157 s with 10 000 to 12 000 thinking tokens.
    const PHOTO_FRAME_EFFORT = 'medium' as const;
    // A first round's frame calls, and every frame fix, keep what the round has when they fail (see above). Review of part 8
    // (minor 3): a first round's frame calls never wait for a budget; the drafted frame ships flagged instead.
    const keep = kind === 'FIRST' || task === 'frameFix';
    const answer = await this.call(run, claim, { ...work, photoPlan: plan.photoPlan }, task, callText, kind, plan.others, input ? this.authorsRecheck(input) : undefined, {
      schema: PHOTO_FRAME_SCHEMA, keep, budgetFallback: kind === 'FIRST', effort: PHOTO_FRAME_EFFORT,
    });
    if ('outcome' in answer) return answer.outcome;
    const json = 'json' in answer && isObject(answer.json) && !hasScoreKey(answer.json) ? answer.json : null;
    if (json) {
      // Review of part 8 (minor 2): the paid answer is kept on the row before anything is done with it; the step's claims start
      // again, since a paid answer is progress (minor 1).
      const answered: RoundWork = { ...work, frame: { stage: 'ANSWERED', task: task === 'frameFix' ? 'frameFix' : 'frame', json, attempt } };
      if (!(await this.twice(() => this.store.saveWork(answer.run, { ...answered }, { freshAttempts: true })))) return 'lost';
      claim.attemptsReset = true;
      return this.afterFrameAnswer({ ...answer.run, attempts: 0, work: { ...answered } }, claim, answered, source, size, evidence, task === 'frameFix' ? 'frameFix' : 'frame', json, attempt, stated, kind);
    }
    if (task === 'frameFix') return this.keepFrame(answer.run, claim, work, source, size, evidence, attempt!, false, stated, kind);
    const failed = 'failed' in answer ? answer.failed : null;
    const why: FrameNotApplied = failed === null || failed === 'AI_INVALID_OUTPUT' ? 'ANSWER_UNUSABLE' : failed === 'PRODUCT_CAPPED' ? 'PRODUCT_CAPPED' : failed === 'BUDGET' ? 'BUDGET' : 'CALL_FAILED';
    return kind === 'FIRST' ? this.frameNone(answer.run, claim, work, source, size, why) : this.fail(answer.run, failed ?? 'DRAFT_UNUSABLE');
  }

  /**
   * A frame answer that is on the row: the first one is sent back once when the program found something (`ATTEMPT`, the step's
   * claims start again), else kept; the fix's answer is kept when it has a bar to build, else the first answer, whose faults
   * the checks then show. The assembly never throws (`assemblePhotoFrameSafely`).
   */
  private async afterFrameAnswer(
    run: ClaimedRun, claim: Claim, work: RoundWork, source: Record<string, unknown>, size: BuildSize, evidence: PhotoFrameEvidence,
    task: 'frame' | 'frameFix', json: Record<string, unknown>, attempt: Record<string, unknown> | null, stated: StatedCounts, kind: PhotoModelRoundKind,
  ): Promise<StepResult> {
    // pm-7: the fix answers with what it changes; it is put over the first answer by name (`mergePhotoFrameFix`), and the
    // merged answer is the one built and kept (FINAL), so a later claim rebuilds it without merging again.
    const answered = task === 'frameFix' && attempt !== null ? mergePhotoFrameFix(attempt, json) : json;
    const assembly = assemblePhotoFrameSafely(answered, evidence, source, stated);
    if (task === 'frame') {
      if (!assembly.ok && mayCall(kind, run.roundTasks, 'frameFix')) {
        const next: RoundWork = { ...work, frame: { stage: 'ATTEMPT', json } };
        if (!(await this.twice(() => this.store.saveWork(run, { ...next }, { freshAttempts: true })))) return 'lost';
        claim.attemptsReset = true;
        return { next: { ...run, attempts: 0, work: { ...next } } };
      }
      return this.keepFrame(run, claim, work, source, size, evidence, json, false, stated, kind);
    }
    const fixed = assembly.buildable || attempt === null;
    return this.keepFrame(run, claim, work, source, size, evidence, fixed ? answered : attempt!, fixed && attempt !== null, stated, kind);
  }

  /** The answer the version is built from, kept on the row first (a paid answer is never paid for twice), then built. */
  private async keepFrame(
    run: ClaimedRun, claim: Claim, work: RoundWork, source: Record<string, unknown>, size: BuildSize, evidence: PhotoFrameEvidence,
    json: Record<string, unknown>, fixed: boolean, stated: StatedCounts, kind: PhotoModelRoundKind,
  ): Promise<StepResult> {
    // Second review (minor 2): the answer to build is progress too; the build gets the step's claims afresh (once: a later
    // claim finds FINAL and builds without saving it again).
    const next: RoundWork = { ...work, frame: { stage: 'FINAL', json, fixed } };
    if (!(await this.twice(() => this.store.saveWork(run, { ...next }, { freshAttempts: true })))) return 'lost';
    claim.attemptsReset = true;
    return this.finishFrame({ ...run, attempts: 0, work: { ...next } }, claim, next, source, size, evidence, json, fixed, stated, kind);
  }

  /** A first round whose frame layer gives nothing: why is kept on the row (the step's claims afresh, once), and the drafted frame is built. */
  private async frameNone(run: ClaimedRun, claim: Claim, work: RoundWork, source: Record<string, unknown>, size: BuildSize, why: FrameNotApplied): Promise<StepResult> {
    const next: RoundWork = { ...work, frame: { stage: 'NONE', why } };
    if (!(await this.twice(() => this.store.saveWork(run, { ...next }, { freshAttempts: true })))) return 'lost';
    claim.attemptsReset = true;
    return this.buildFramed({ ...run, attempts: 0, work: { ...next } }, claim, next, source, size, frameNotApplied(why), null);
  }

  /**
   * The answer's bars in place of the draft's frame, then the build. A first round falls back to its drafted frame. Part 8b:
   * an answer with a bar traced in one photo only (or no photo the program could fit) is not built at all: the drafted frame
   * stays, flagged ONE_VIEW (a FRAME round fails as DRAFT_UNUSABLE, as for an answer without a bar).
   */
  private async finishFrame(
    run: ClaimedRun, claim: Claim, work: RoundWork, source: Record<string, unknown>, size: BuildSize, evidence: PhotoFrameEvidence,
    json: Record<string, unknown>, fixed: boolean, stated: StatedCounts, kind: PhotoModelRoundKind,
  ): Promise<StepResult> {
    const assembly = assemblePhotoFrameSafely(json, evidence, source, stated);
    const none = photoFrameNoneOf(assembly);
    const draft = none === null ? storableDraft(framedDraftOf(assembly, source, kind === 'FIRST')) : null;
    if (!draft && kind === 'FIRST' && none === 'ONE_VIEW') {
      // The task asks the model to keep a bar it saw in one photo and to ask about it: its questions go on the drafted frame's
      // version (before the draft's own), so the vendor is asked although the bars are not built.
      const asked = Array.isArray(assembly.answer.questions) ? assembly.answer.questions : [];
      const kept = storableDraft({ ...source, questions: [...asked, ...(Array.isArray(source.questions) ? source.questions : [])] }) ?? source;
      return this.buildFramed(run, claim, work, kept, size, frameNotApplied('ONE_VIEW'), kept === source ? null : source);
    }
    if (!draft) return kind === 'FIRST' ? this.buildFramed(run, claim, work, source, size, frameNotApplied(none ?? 'NO_BARS'), null) : this.fail(run, 'DRAFT_UNUSABLE');
    // Review of part 8 (M2): the frame replaced was the model's own guess in a first round, and in a FRAME round on a base whose
    // frame layer did not apply; its straight pieces are what the new frame is held to (a FLAG). A measured base is held by its record.
    const replacedDrafted = kind === 'FIRST' || framePiecesOf(claim.base?.frame) === null ? builtFramePiecesOf(source, boxMmOf(size)) : null;
    return this.buildFramed(run, claim, work, draft, size, photoFrameRecordOf(assembly, evidence, fixed, replacedDrafted), kind === 'FIRST' ? source : null);
  }

  /** The build of a FRAME step; a framed draft that does not build gives way to `fallback` (the drafted frame) when there is one. */
  private async buildFramed(
    run: ClaimedRun, claim: Claim, work: RoundWork, draft: Record<string, unknown>, size: BuildSize, record: FrameRecord, fallback: Record<string, unknown> | null,
  ): Promise<StepResult> {
    let built = await this.buildDraft(run, claim, draft, size);
    if ('outcome' in built) return built.outcome;
    if (builtWell(built.output)) return this.recordBuilt(run, claim, work, draft, size, built.output, record);
    if (!fallback) return this.fail(run, 'DRAFT_UNUSABLE');
    built = await this.buildDraft(run, claim, fallback, size);
    if ('outcome' in built) return built.outcome;
    if (!builtWell(built.output)) return this.fail(run, 'DRAFT_UNUSABLE');
    return this.recordBuilt(run, claim, work, fallback, size, built.output, frameNotApplied('DID_NOT_BUILD'));
  }

  /**
   * Part 8b: whether this run's frame layer is measured against the photos: `PHOTO_MODEL_FRAME_FROM_PHOTOS` is on (default
   * off; turning it off stops the layer at once, the kill switch) AND the run was enrolled with the prompt version that
   * carries the traced frame (`pm-8`), so a run's recorded version always names the texts its calls were made from. A run
   * enrolled with `pm-5`, `pm-6` or `pm-7` (box corners; marks without each photo's units) behaves as with the flag off: no further frame call.
   */
  private photoFrames(run: Pick<ClaimedRun, 'promptVersion'>): boolean {
    return this.config.photoModel.frameFromPhotos === true && run.promptVersion === PHOTO_MODEL_PROMPT_VERSION_FRAME_FROM_PHOTOS;
  }

  /** Part 8b: the frame-view photos among `photos` (the round's plan), by the set's slots and stored sizes. */
  private frameViews(claim: Claim, photos: readonly number[]): PhotoFrameView[] {
    return photoFrameViewsOf({ slots: claim.set.slots, frames: claim.set.frames }, photos);
  }

  /**
   * D9 for a frame call: the round's photos at their edge with the marked points' images (at most two other images; part 8b
   * sends no map). A first round's plan was chosen for the draft, with no other image, so it is asked again here. Over 12 MiB
   * the unmarked close-ups go first, then the points' images, then every photo at 1024 px. `fits: false`: the photos alone do
   * not fit one request.
   */
  private async framePlan(run: ClaimedRun, claim: Claim, work: RoundWork, others: readonly OtherImage[]): Promise<{ fits: true; photoPlan: PhotoPlan; others: OtherImage[] } | { fits: false } | { outcome: PhotoModelRowOutcome }> {
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const referredPhotos = (claim.roundRows?.corrections ?? []).filter((row) => row.roundId === run.round.id).flatMap((row) => (row.photo ? [row.photo.index] : []));
    for (const edge of CALL_PHOTO_EDGES.filter((candidate) => candidate <= work.photoPlan.edge)) {
      const photos = [];
      for (const index of work.photoPlan.photos) {
        const frame = frames[index];
        if (!frame) continue;
        photos.push({ index, slot: claim.set.slots[index] ?? null, bytes: (await sentPhoto(frame, claim.set.frames[index], edge)).length });
      }
      for (const kept of [others, others.slice(0, 1), []]) {
        const pick = pickCallImages({ task: 'frame', photos, otherBytes: kept.map((other) => other.image.length), referredPhotos });
        if (pick.fits) return { fits: true, photoPlan: { photos: pick.photos, edge }, others: kept.slice(0, pick.others) };
      }
    }
    return { fits: false };
  }

  /** Back from `photo-model-render`: the version is READY (the round is done), failed, or its deadline passed. */
  private async afterRender(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const { worker } = run;
    if (!claim.roundVersionId) return this.fail(run, 'INTERNAL');
    if (worker.done && worker.failureCode === null) return (await this.store.finishRound(run)) ? 'ready' : 'lost';
    const effect = worker.done ? workerFailureEffect('RENDER', worker.failureCode!) : workerDeadlineEffect('RENDER', Math.max(1, worker.tries));
    if (effect.kind === 'REENQUEUE') {
      const again = await this.store.enqueueAgain(run, PHOTO_MODEL_WORKER_DEADLINE_SECONDS.render);
      if (!again) return 'lost';
      await this.enqueue({ type: PHOTO_MODEL_RENDER_JOB, versionId: claim.roundVersionId, tries: again.tries });
      return 'waiting-worker';
    }
    return effect.kind === 'FAIL_ROUND' ? this.fail(run, effect.code, effect.pauseEnrolmentMs) : this.fail(run, 'INTERNAL');
  }

  // --------------------------------------------------------------------------------------------------------- paid calls

  /**
   * One paid call, in D11's order: the bound (`mayCall`), the budget look-ahead, the photos, the start noted on the row
   * (`noteCall`: a call that dies with its process is still counted), the call, and the start given back when the fault
   * means nothing was billed. Returns the answer with the run as the row now holds it, `unusable` when the answer could not
   * be read and the round still has its repair, or the run's outcome.
   */
  private async call(
    run: ClaimedRun, claim: Claim, work: RoundWork, task: CallTask, text: string, kind: PhotoModelRoundKind, otherImages: readonly OtherImage[],
    recheck?: (run: ClaimedRun) => Promise<PhotoModelRowOutcome | null>,
    /**
     * `budgetFallback` (review of part 8, minor 3): the call is optional to the round (a first round's frame calls): a budget
     * that would make the run wait comes back as `failed: 'BUDGET'` instead, and nothing waits for it.
     */
    options: { schema?: Record<string, unknown>; keep?: boolean; budgetFallback?: boolean; effort?: 'medium' | 'high' } = {},
  ): Promise<CallResult> {
    const keep = options.keep === true;
    const starts = run.roundTasks.filter((started) => started === task).length;
    const retry = starts === 1;
    // Two starts of a task at most. A third can only be asked for after the process died inside the second.
    if (starts >= PHOTO_MODEL_TASK_MAX_STARTS || !mayCall(kind, run.roundTasks, task, { retry })) {
      return keep ? { failed: 'INTERRUPTED', run } : { outcome: await this.fail(run, 'INTERRUPTED') };
    }
    const limits = photoModelCallLimits(kind, task);

    // The look-ahead, before anything is read: a run at a ceiling waits, and the vendor sees a date (D11, B5.6).
    let crossed: CaptureCeilingsCrossed;
    try {
      crossed = await this.ai.captureCeilings(PHOTO_MODEL_FEATURE, run.vendorId!, limits.maxTokens);
    } catch (error) {
      const code = error instanceof AiError ? error.code : 'INTERNAL';
      // Second review (minor 11): for an optional call (a first round's frame) the failed read counts as a claim of the step, so
      // a ceilings read that keeps failing ends, on the step's third claim (`PHOTO_MODEL_MAX_ATTEMPTS`, about 30 minutes at the
      // 15-minute hold), with the drafted frame shipped (RETRIES_USED) instead of holding a built first model for ever. Every
      // other call waits uncounted, as before: nothing else is ready to ship.
      return { outcome: (await this.store.release(run, { afterMs: PHOTO_MODEL_HOLD_RETRY_MS, countAttempt: options.budgetFallback === true, code })) ? 'delayed' : 'lost' };
    }
    const waiting = budgetCodeOf(crossed);
    if (waiting && options.budgetFallback) return { failed: 'BUDGET', run };
    if (waiting) return { outcome: (await this.store.waitForBudget(run, waiting)) ? 'waiting-budget' : 'lost' };

    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return { outcome: frames };
    const content: AiInputMessage['content'][number][] = [];
    for (const [position, index] of work.photoPlan.photos.entries()) {
      const stored = frames[index];
      if (!stored) return { outcome: await this.fail(run, 'SET_CHANGED') };
      const data = (await sentPhoto(stored, claim.set.frames[index], work.photoPlan.edge)).toString('base64');
      // A photo is named by its number in the set, so the draft's photo numbers are the set's. One cache flag, on the last
      // photo (D9: with no other image in a draft call it is also the last image).
      content.push({ type: 'text', text: `Photo ${index}` }, { type: 'image', mediaType: 'image/jpeg', data, ...(position === work.photoPlan.photos.length - 1 ? { cache: true as const } : {}) });
    }
    // Part 9, a revise call (D9): the sheet and the marked points' images after the photos; the second cache flag on the
    // last of them (the client allows two). Made in memory for this claim, never stored.
    for (const [position, other] of otherImages.entries()) {
      content.push(
        { type: 'text', text: other.label },
        { type: 'image', mediaType: other.mediaType ?? 'image/jpeg', data: other.image.toString('base64'), ...(position === otherImages.length - 1 ? { cache: true as const } : {}) },
      );
    }
    content.push({ type: 'text', text });
    if (this.stopped) return { outcome: await this.shutdown(run) };

    // Review M2: this may be the claim's second paid call, minutes after its checks, with the photos held in memory. The set
    // and the uploader's consent are asked again here, immediately before the start is noted: nothing is sent for a set that
    // ended or was replaced, or after the consent was withdrawn. Part 9 review (B1): and the round's authors' consent.
    const ended = (await this.setStillHolds(run, claim)) ?? (await recheck?.(run)) ?? null;
    if (ended) return { outcome: ended };

    // D11: the round starts under the cap less one call (`mayStartRound`); every later start is sent only while the
    // product's booked spend is under its cap. The store checks that for a task's second start; a task's FIRST start after
    // the round's first call (the repair) is checked here, so a product can end at most one call over its cap.
    if (task !== firstTaskOf(kind) && !retry && !mayRetryUnderCap(await this.store.productUsage(claim.product.id), this.service.caps)) {
      return keep ? { failed: 'PRODUCT_CAPPED', run } : { outcome: await this.fail(run, 'PRODUCT_CAPPED') };
    }

    const noted = await this.store.noteCall(run, kind, task, { retry, caps: this.service.caps });
    if (noted.kind === 'PRODUCT_CAPPED') return keep ? { failed: 'PRODUCT_CAPPED', run } : { outcome: await this.fail(run, 'PRODUCT_CAPPED') };
    if (noted.kind === 'REFUSED') return { outcome: 'lost' };
    const current: ClaimedRun = { ...run, roundTasks: noted.started };
    // Review of part 7 (minor 4): the process began to stop between the note and the send. Nothing was sent, so nothing is
    // booked: the start is given back and the run goes to the queue as it was.
    if (this.abort.signal.aborted) {
      const started = await this.store.unnoteCall(current, task);
      return { outcome: await this.shutdown(started ? { ...current, roundTasks: started } : current) };
    }
    try {
      const result = await this.ai.generate<Record<string, unknown>>({
        feature: PHOTO_MODEL_FEATURE,
        vendorId: run.vendorId!,
        leaseScope: PHOTO_MODEL_LEASE_SCOPE,
        // D11: one ledger operation per run; the product's spend is the sum over its runs.
        operationId: run.operationId,
        systemPrefix: SYSTEM,
        messages: [{ role: 'user', content }],
        effort: options.effort ?? 'high',
        maxTokens: limits.maxTokens,
        timeoutMs: limits.timeoutMs,
        // Part 8: a frame call's answer is a structured output of `FRAME_SCHEMA`, as the spike's and part 4's frame calls were.
        // Every other task answers plain JSON (a blueprint cannot be a structured output: OC-01 finding 1).
        ...(options.schema ? { schema: options.schema } : {}),
        // Plain JSON: anything that is not an object is an invalid answer (the client books it and throws AI_INVALID_OUTPUT).
        parse: (json) => (isObject(json) ? json : (undefined as unknown as Record<string, unknown>)),
        signal: this.abort.signal,
      });
      return { json: result.data, run: current };
    } catch (error) {
      return this.afterFailedCall(current, task, error, kind, limits.maxTokens, keep, options.budgetFallback === true);
    }
  }

  /**
   * D11's failure table (`aiFailureEffect`) for a call that threw. `keep` (part 8's frame calls): an effect that would end the
   * round without pausing anything (an unusable answer, a refusal, a truncation, an input too large, a second transient fault)
   * comes back as `failed`, and the caller goes on with what the round has.
   */
  private async afterFailedCall(run: ClaimedRun, task: CallTask, error: unknown, kind: PhotoModelRoundKind, maxTokens: number, keep = false, budgetFallback = false): Promise<CallResult> {
    if (!(error instanceof AiError)) {
      this.log.error(`Photo model: a call of run ${run.id} failed outside the client: ${(error as Error)?.name ?? 'error'}`);
      return { outcome: await this.retryOrFail(run, 'INTERNAL') };
    }
    // Review of part 7 (minor 3): an abort this process caused by stopping (a deploy) never fails a round. The call is booked
    // at its worst case by the client either way. When it was the task's first start, the start stays on the row and the
    // next process sends the second. When it was already the second, the table would fail the round (no third start); that
    // start is given back instead, so the next process sends it again as a second start, which the store lets through only
    // while the product's booked spend (this aborted call included) is under its cap. The attempt is not counted.
    if (this.stopped && error.code === 'AI_ABORTED') {
      let current = run;
      if (run.roundTasks.filter((started) => started === task).length >= PHOTO_MODEL_TASK_MAX_STARTS) {
        const started = await this.store.unnoteCall(run, task);
        if (started) current = { ...run, roundTasks: started };
      }
      return { outcome: (await this.store.release(current, { afterMs: 1000, countAttempt: false, code: error.code })) ? 'delayed' : 'lost' };
    }
    const effect = aiFailureEffect(error.code, { kind, task, started: run.roundTasks, ...(error.retryAfterSeconds === undefined ? {} : { retryAfterSeconds: error.retryAfterSeconds }) });
    // Never billed (a budget, a busy lease, a rate limit, configuration): the start is given back, so waiting never uses up a task.
    let current = run;
    if (!callStartCounts(error.code)) {
      const started = await this.store.unnoteCall(run, task);
      if (started) current = { ...run, roundTasks: started };
    }
    switch (effect.kind) {
      case 'WAIT_BUDGET': {
        // The look-ahead passed, but a ceiling refused the call (spend of other processes or features since): which one?
        const crossed = await this.ai.captureCeilings(PHOTO_MODEL_FEATURE, run.vendorId!, maxTokens).catch(() => null);
        const code = (crossed && budgetCodeOf(crossed)) ?? 'AI_BUDGET_EXCEEDED';
        // Review of part 8 (minor 3): an optional call never makes the run wait for a budget.
        if (budgetFallback) return { failed: 'BUDGET', run: current };
        return { outcome: (await this.store.waitForBudget(current, code)) ? 'waiting-budget' : 'lost' };
      }
      case 'RELEASE':
        return { outcome: (await this.store.release(current, { afterMs: effect.afterMs, countAttempt: effect.countAttempt, code: error.code })) ? 'delayed' : 'lost' };
      case 'REPAIR':
        return { unusable: true, run: current };
      case 'FAIL_ROUND':
        if (keep && !effect.pauseEnrolmentMs) return { failed: effect.code, run: current };
        // Review of part 8 (minor 4): a first round's frame call refused for configuration (the request, the key, the price) keeps
        // the pause of every other call, and the paid draft: the drafted frame ships flagged.
        if (keep && kind === 'FIRST' && effect.pauseEnrolmentMs) {
          this.pauseFor(effect.code, effect.pauseEnrolmentMs);
          return { failed: effect.code, run: current };
        }
        return { outcome: await this.fail(current, effect.code, effect.pauseEnrolmentMs) };
      case 'KEEP_PREVIOUS':
        // Part 8: a frame call that keeps what the round has. Otherwise: a revise round's `fix` answers with the whole draft
        // (minor 4 of the part 9 review), and a FRAME round's `frame` call is its first: an unusable answer leaves nothing to keep.
        if (keep) return { failed: error.code, run: current };
        return { outcome: await this.fail(current, 'DRAFT_UNUSABLE') };
      default:
        // The worker effects never come from a call.
        return { outcome: await this.fail(current, error.code) };
    }
  }

  // ------------------------------------------------------------------------------------------------------------ helpers

  /** The set's stored photos, read once per claim. The read is the set's own live check (`readFrames` looks before and after). */
  private async frames(run: ClaimedRun, claim: Claim): Promise<Buffer[] | PhotoModelRowOutcome> {
    if (claim.frames) return claim.frames;
    try {
      const frames = await this.evidence.readFrames(claim.set.id);
      // Photos appended since the claim lie behind the ones the round uses.
      if (frames.length < claim.set.frameCount) return await this.retryOrFail(run, 'INPUTS_UNREADABLE');
      claim.frames = frames.slice(0, claim.set.frameCount);
      return claim.frames;
    } catch (error) {
      // Expired or withdrawn while it was read: the set is gone, and the run with it.
      if (error instanceof NotFoundException) return this.cancel(run, 'EVIDENCE_GONE');
      // Evidence storage off for now: wait, nothing was spent.
      if (error instanceof ServiceUnavailableException) return this.hold(run, 'EVIDENCE_UNAVAILABLE');
      return this.retryOrFail(run, 'INPUTS_UNREADABLE');
    }
  }

  private async advance(run: ClaimedRun, to: PhotoModelStep, work?: RoundWork): Promise<StepResult> {
    if (!(await this.store.advance(run, to, work === undefined ? undefined : { ...work }))) return 'lost';
    return { next: { ...run, step: to, attempts: 0, worker: { ...NO_WORKER }, ...(work === undefined ? {} : { work: { ...work } }) } };
  }

  private async enqueue(job: PhotoModelJob): Promise<void> {
    try {
      await this.jobs.enqueue(job);
    } catch (error) {
      // D1: a refused enqueue counts as the try; the row's deadline passes and the job is sent once more, or the round ends.
      this.log.warn(`Photo model: a ${job.type} job could not be enqueued (${(error as Error)?.name ?? 'error'}); its deadline will count the try.`);
    }
  }

  /** The round is over without a version (`roundFailureTarget` says where the run goes). */
  private async fail(run: ClaimedRun, code: string, pauseMs?: number): Promise<PhotoModelRowOutcome> {
    // OC-27 0.5: the vendor sees "service unavailable" for every AI_* code; the operator gets the real cause, the run and the
    // setting to check in one line (the code and the setting's name only: never a key, a message or a response).
    const setting = configurationSettingOf(code);
    if (setting) this.log.error({ runId: run.id, failureCode: code, failureClass: 'CONFIGURATION', check: setting }, `Photo model: run ${run.id} failed with ${code} (configuration); check ${setting}.`);
    if (pauseMs) this.pauseFor(code, pauseMs);
    return (await this.store.failRound(run, code)) ? 'failed' : 'lost';
  }

  /** D1: an unavailable Blender pauses new runs; a configuration fault of the provider pauses claims too (as the judge). */
  private pauseFor(code: string, pauseMs: number): void {
    if (code === 'BLENDER_UNAVAILABLE') this.pause.pauseStarts(pauseMs);
    else this.pause.pauseClaims(pauseMs);
    this.log.warn(`Photo model paused for ${Math.round(pauseMs / 60_000)} min after ${code}.`);
  }

  /** Cancel plus purge: the run is CANCELLED with the reason, its files become due and the sweep deletes them after its grace. */
  private async cancel(run: ClaimedRun, code: string): Promise<PhotoModelRowOutcome> {
    return (await this.store.cancelUnscoped({ runId: run.id }, code)).length === 1 ? 'cancelled' : 'lost';
  }

  private async hold(run: ClaimedRun, code: string): Promise<PhotoModelRowOutcome> {
    return (await this.store.release(run, { afterMs: PHOTO_MODEL_HOLD_RETRY_MS, countAttempt: false, code })) ? 'delayed' : 'lost';
  }

  /** The process is stopping: the run goes back to the queue at once, the attempt not counted. */
  private async shutdown(run: ClaimedRun): Promise<PhotoModelRowOutcome> {
    return (await this.store.release(run, { afterMs: 1000, countAttempt: false, code: 'SHUTDOWN' })) ? 'delayed' : 'lost';
  }

  /** A fault that may pass (storage, a build thread): once more after a minute, counted; the third claim of the step fails the round. */
  private async retryOrFail(run: ClaimedRun, code: string): Promise<PhotoModelRowOutcome> {
    if (run.attempts >= PHOTO_MODEL_MAX_ATTEMPTS) return this.fail(run, code);
    return (await this.store.release(run, { afterMs: PHOTO_MODEL_INPUT_RETRY_MS, countAttempt: true, code })) ? 'delayed' : 'lost';
  }
}

/** What the program reported for the base version, as the revise task quotes it: the build's notes and issues, and every failing check. */
function baseReportOf(base: PhotoModelVersionFull): Record<string, unknown> {
  const report = isObject(base.buildReport) ? base.buildReport : {};
  const failing = (Array.isArray(base.checks) ? base.checks : [])
    .filter((row): row is Record<string, unknown> => isObject(row) && row.level === 'FAIL')
    .map((row) => ({ code: row.code, layer: row.layer, detail: row.detail }));
  return { ok: report.ok === true, notes: Array.isArray(report.notes) ? report.notes : [], issues: Array.isArray(report.issues) ? report.issues : [], failingChecks: failing };
}

/** The notes of a repair's report, with the codes of the build's issues. */
function notesOf(report: Record<string, unknown>): string[] {
  const notes = (Array.isArray(report.notes) ? report.notes : []).filter((note): note is string => typeof note === 'string');
  const issues = (Array.isArray(report.issues) ? report.issues : []).flatMap((issue) => (isObject(issue) && typeof issue.code === 'string' ? [`${issue.code}${typeof issue.detail === 'string' ? `: ${issue.detail}` : ''}`] : []));
  return [...notes, ...issues].slice(0, 20);
}

const range = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_unused, index) => from + index);

type BuildSize = { width: number; depth: number; height: number };

/** A build that made a model the checks can read: its report says ok, and it has its GLB and its blueprint. */
const builtWell = (output: PhotoModelDraftOutput): boolean => output.report.ok && output.glb !== null && output.blueprint !== null;

/** The declared size in metres, or null when a side is missing. */
function sizeOf(product: PhotoModelProduct): { width: number; depth: number; height: number } | null {
  const { width, depth, height } = product;
  return [width, depth, height].every((side) => Number.isFinite(side) && side > 0) ? { width, depth, height } : null;
}

/**
 * D11, orchestrator's choice 3 of part 2b: a capture, build or app ceiling is looked at again in six hours
 * (`AI_BUDGET_EXCEEDED`); the vendor's own month alone waits for the next UTC month (`VENDOR_BUDGET`). Null: no ceiling is crossed.
 */
function budgetCodeOf(crossed: CaptureCeilingsCrossed): string | null {
  if (crossed.app || crossed.capture || crossed.build) return 'AI_BUDGET_EXCEEDED';
  return crossed.vendor ? PHOTO_MODEL_VENDOR_BUDGET_CODE : null;
}
