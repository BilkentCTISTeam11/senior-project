import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, NotFoundException, ServiceUnavailableException, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import { ASSET_QUEUE } from '@keyif/jobs';
import {
  PHOTO_MODEL_JOB_OPTIONS, PHOTO_MODEL_RENDER_JOB, PHOTO_MODEL_SCAN_JOB, PHOTO_MODEL_WORKER_DEADLINE_SECONDS, photoModelJobId, type PhotoModelJob,
} from '@keyif/jobs/photo-model';
import { CHECK_CALIBRATED, PhotoModelBuildError, type CheckTable, type PhotoModelBuildOptions, type PhotoModelDraftOutput } from '@keyif/photo-model';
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
import { frameLayerCondition } from './frame';
import { CALL_PHOTO_EDGES, pickCallImages, type CallPhotoEdge } from './image-budget';
import { PHOTO_MODEL_BUILDER, type PhotoModelBuilder } from './photo-model-builder';
import { PhotoModelPause, PhotoModelService, type PhotoModelProduct } from './photo-model.service';
import { blueprintTask, repairTask, revisedOf, roundTask, SYSTEM, type ProductFacts } from './prompts';
import { otherImagesOf, roundImages, type OtherImage, type RoundImages } from './round-images';
import { countsUncheckedRow, roundInputParts, type RoundInputParts } from './round-input';
import { PhotoModelRoundStore, type CorrectionRow, type QuestionRow } from './round-store';
import {
  aiFailureEffect, callStartCounts, mayCall, mayRetryUnderCap, PHOTO_MODEL_MAX_ATTEMPTS, PHOTO_MODEL_ROUND_TASKS, PHOTO_MODEL_TASK_MAX_STARTS, PHOTO_MODEL_VENDOR_BUDGET_CODE,
  roundKindOf, workerDeadlineEffect, workerFailureEffect, type PhotoModelFailureEffect, type PhotoModelRoundKind, type PhotoModelStep,
} from './run-state';
import { PhotoModelRunStore, type ClaimedRun, type PhotoModelVersionFull, type PhotoModelVersionRow } from './run-store';
import {
  draftOfRepairAnswer, PHOTO_MODEL_HOLD_RETRY_MS, PHOTO_MODEL_INPUT_RETRY_MS, PHOTO_MODEL_ROWS_PER_RUN, PHOTO_MODEL_TICK_MS, photoModelStartWarnings,
  scanCheckInput, sizeQuestionParams, storableDraft, versionQuestions, type PhotoModelGate,
} from './runner-rules';
import { roundChangeRows, withCheckRows } from './round-checks';
import { PHOTO_MODEL_BUILD_MAX_BYTES, PHOTO_MODEL_VIEWS, parseRenders, type PhotoModelView } from './storage-keys';

export type PhotoModelRowOutcome = 'ready' | 'waiting-worker' | 'waiting-vendor' | 'waiting-budget' | 'delayed' | 'failed' | 'cancelled' | 'lost';

export interface PhotoModelRunResult {
  gate: PhotoModelGate;
  interrupted: number;
  claimed: number;
  outcomes: PhotoModelRowOutcome[];
}

/** The two worker jobs go onto the asset queue; the runner needs nothing else of it. A refused enqueue throws. */
export interface PhotoModelJobs {
  enqueue(job: PhotoModelJob): Promise<void>;
}
export const PHOTO_MODEL_JOBS = Symbol('PHOTO_MODEL_JOBS');

/** `ASSET_QUEUE` with the photo-model job's own options and id (`pm-scan-<runId>-<wait>-<try>`, `pm-render-<versionId>-<try>`). */
@Injectable()
export class PhotoModelJobQueue implements PhotoModelJobs {
  constructor(@InjectQueue(ASSET_QUEUE) private readonly queue: Queue) {}

  async enqueue(job: PhotoModelJob): Promise<void> {
    await this.queue.add(job.type, job, { ...PHOTO_MODEL_JOB_OPTIONS, jobId: photoModelJobId(job) });
  }
}

/**
 * How a build reads the photos (spec D1; the settings the spike's kept models were built with): a material's colour is the
 * flat patch measured in a photo when the draft points at one, the front photo and swatch tiles are used.
 */
export const PHOTO_MODEL_BUILD_OPTIONS: PhotoModelBuildOptions = { colour: 'sampled', frontPhoto: true, swatch: true };
/** A claim goes on through the steps that need no worker: PREPARE, DRAFT or REVISE, its repair, BUILD, FIX, BUILD. Never more. */
const MAX_HOPS = 8;
const NO_WORKER = { tries: 0, done: false, failureCode: null, deadlinePassed: false } as const;
/** The tasks whose answer is the round's draft, by the round's kind; the first is the round's first call. */
type DraftTask = 'draft' | 'repair' | 'revise' | 'fix';
const firstTaskOf = (kind: PhotoModelRoundKind): PhotoModelTask => PHOTO_MODEL_ROUND_TASKS[kind][0];
/**
 * How a round runs (`roundKindOf`). Part 9 runs FIRST and REVISE rounds (PARTS, SURFACE, answers, added photos). A FRAME
 * correction is part 8's: the routes do not queue one, and one that reaches the runner fails as ROUND_NOT_SUPPORTED. It is
 * never run as a PARTS round here, because whether D4's condition holds is the frame layer's to decide.
 */
const kindOf = (run: Pick<ClaimedRun, 'round'>): PhotoModelRoundKind => roundKindOf(run.round, false);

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
}

type Next = { next: ClaimedRun };
type StepResult = PhotoModelRowOutcome | Next;
type CallResult = { json: unknown; run: ClaimedRun } | { unusable: true; run: ClaimedRun } | { outcome: PhotoModelRowOutcome };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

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
 *   SCAN_MEASURE  when the product has a scan: the worker job `photo-model-scan`; one re-enqueue; then on, measured or not
 *   DRAFT         `blueprintTask` through `AiClient` (`capture-build`, lease scope `build`, the run's one operation id);
 *                 an answer that cannot be read as a blueprint gets the one repair call
 *   BUILD         `runPhotoModelBuild` and the code checks, each in a thread; `build.glb` to the review bucket; the version
 *                 row with its check table and questions; the worker job `photo-model-render`
 *   FIX           the one repair call for a draft that reads but does not build, then BUILD once more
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
 * SEAMS, marked where they connect: part 8 (the frame layer: BUILD -> FRAME, `FRAME_END_LOOSE`), part 9 (rounds after the
 * first: PREPARE -> REVISE, the size question's answer, PHOTOS_ADDED), parts 4 and 8 (the combined fix call for failing
 * checks). Part 10 (accept) needs nothing here.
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
  ) {}

  onApplicationBootstrap(): void {
    if (this.config.isTest || !this.config.photoModel.enabled) return;
    const gate = this.service.gate();
    const warnings = photoModelStartWarnings({
      enabled: true, gate, buildBudgetMicroUsd: this.config.aiCapture.buildMonthlyBudgetMicroUsd, vendorBudgetMicroUsd: this.config.aiCapture.vendorMonthlyBudgetMicroUsd,
      productBudgetMicroUsd: this.config.photoModel.productBudgetMicroUsd, allowedVendors: this.config.photoModel.allowedVendorIds.length,
    });
    for (const warning of warnings) this.log.warn(warning);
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
    for (let i = 0; i < PHOTO_MODEL_ROWS_PER_RUN && !this.stopped && Date.now() >= this.pause.claimsPausedUntil; i++) {
      const row = await this.store.claim();
      if (!row) break;
      result.claimed++;
      result.outcomes.push(await this.process(row));
    }
    return result;
  }

  /** One claimed run: the checks of every claim, then its steps until it waits, ends or is released. */
  async process(claimed: ClaimedRun): Promise<PhotoModelRowOutcome> {
    try {
      const claim = await this.guard(claimed);
      if (typeof claim === 'string') return claim;
      let run = claimed;
      for (let hop = 0; hop < MAX_HOPS; hop++) {
        if (this.stopped) return this.shutdown(run);
        const result = await this.step(run, claim);
        if (typeof result === 'string') return result;
        run = result.next;
      }
      return this.retryOrFail(run, 'INTERNAL');
    } catch (error) {
      // A fault of this code or of the database, not of the run's inputs. Nothing of the run is in the message.
      this.log.error(`Photo model: run ${claimed.id} stopped at ${claimed.step}: ${(error as Error)?.name ?? 'error'}`);
      try {
        return await this.retryOrFail(claimed, 'INTERNAL');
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
      // SEAM (part 8): FRAME. SIZE_QUESTION and READY are never claimed (they wait for a person).
      default: return this.fail(run, 'ROUND_NOT_SUPPORTED');
    }
  }

  // ------------------------------------------------------------------------------------------------------------- steps

  private async prepare(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    // Part 9: a CORRECTION (PARTS, SURFACE), ANSWER or PHOTOS_ADDED round goes PREPARE -> REVISE. SEAM (part 8): a FRAME
    // correction goes PREPARE -> FRAME; no route queues one yet.
    if (run.round.origin !== 'FIRST') return this.prepareRevise(run, claim);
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

    if (run.scanAssetId) {
      // D4: the scan is a measurement. The worker reads the scan's key from the row; the payload carries ids, the try and
      // the wait's nonce. A refused enqueue needs nothing more: the deadline passes and counts as the try.
      if (!(await this.store.saveWork(run, { ...work }))) return 'lost';
      const wait = await this.store.waitForWorker(run, 'SCAN_MEASURE', PHOTO_MODEL_WORKER_DEADLINE_SECONDS.scan);
      if (wait === null) return 'lost';
      await this.enqueue({ type: PHOTO_MODEL_SCAN_JOB, runId: run.id, wait, tries: 1 });
      return 'waiting-worker';
    }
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
  private async prepareRevise(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    if (kindOf(run) !== 'REVISE' || run.round.layer === 'FRAME') return this.fail(run, 'ROUND_NOT_SUPPORTED');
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
    return this.advance(run, 'REVISE', { photoPlan: { photos: plan.photos, edge: plan.edge }, others: plan.others });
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
    const layer = run.round.layer === 'PARTS' || run.round.layer === 'SURFACE' ? run.round.layer : null;
    const others = otherImagesOf(images).slice(0, work.others ?? 0);
    // B1: the authors' consent right before this call; a withdrawn author's earlier words, answers and counts are left out.
    const check = await this.withheldAuthors(run, this.partsOf(run, rows, images, new Set(), others));
    if ('outcome' in check) return check.outcome;
    claim.withheld = check.withheld;
    const input = this.partsOf(run, rows, images, check.withheld, others);
    const task: DraftTask = work.repair ? work.repairTask ?? 'repair' : 'revise';
    const text = roundTask({
      product: { name: claim.product.name, category: claim.product.category, ...size },
      origin, layer, draft: base.draft, build: baseReportOf(base),
      points: input.points, earlier: input.earlier, counts: input.counts, answers: input.answers,
      addedPhotos: run.round.origin === 'PHOTOS_ADDED' ? range(base.frameShas.length, claim.set.frameCount) : [],
      sheet: others.some((other) => other.sheet),
      ...(work.repair ? { previous: { blueprint: work.repair.draft, notes: notesOf(work.repair.report) } } : {}),
    });
    // Asked once more immediately before the start is noted (as the set and the uploader's consent are, `call`).
    const recheck = async (current: ClaimedRun): Promise<PhotoModelRowOutcome | null> => {
      for (const author of [...new Set([...input.authors, ...input.ownAuthors])]) {
        if (author !== '' && (await this.service.authorConsentHolds(author))) continue;
        if (input.ownAuthors.includes(author)) return this.fail(current, 'CONSENT_WITHDRAWN');
        // An earlier author withdrew in this instant: nothing is sent; the next claim builds the task without their words.
        return (await this.store.release(current, { afterMs: 1000, countAttempt: false, code: 'CONSENT_CHANGED' })) ? 'delayed' : 'lost';
      }
      return null;
    };
    const answer = await this.call(run, claim, work, task, text, kind, others, recheck);
    if ('outcome' in answer) return answer.outcome;

    const revised = 'unusable' in answer ? null : storableDraft(revisedOf(answer.json));
    const read = revised ? blueprintFromDraft(revised, size) : { blueprint: null, notes: ['the answer has no "revised" blueprint object'] };
    if (revised && read.blueprint) {
      const json = 'json' in answer ? answer.json : null;
      const questions = isObject(json) && Array.isArray(json.questions) ? json.questions : [];
      const baseUncertain = new Set(Array.isArray(base.draft.uncertain) ? base.draft.uncertain : []);
      const draft = { ...revised, questions, uncertain: (Array.isArray(revised.uncertain) ? revised.uncertain : []).filter((entry) => !baseUncertain.has(entry)) };
      const kept = storableDraft(draft);
      if (kept) return this.twice(() => this.advance(answer.run, 'BUILD', { photoPlan: work.photoPlan, ...(work.others === undefined ? {} : { others: work.others }), draft: kept }));
    }
    if (task === 'revise' && mayCall(kind, answer.run.roundTasks, 'repair')) {
      const next: RoundWork = { ...work, repairTask: 'repair', repair: { draft: revised, report: { ok: false, notes: read.notes } } };
      if (!(await this.twice(() => this.store.saveWork(answer.run, { ...next })))) return 'lost';
      return { next: { ...answer.run, work: { ...next } } };
    }
    return this.fail(answer.run, 'DRAFT_UNUSABLE');
  }

  /** Back from `photo-model-scan`: a measure, a failure code, or a passed deadline. The measure is optional (D1, part 3c). */
  private async afterScan(run: ClaimedRun): Promise<StepResult> {
    const { worker } = run;
    if (worker.done && worker.failureCode === null) {
      const scan = scanCheckInput(run.scanMeasure);
      // D4, the one waiting rule: a size mismatch holds the run before anything is spent. Asked only once the thresholds
      // are calibrated (part 6: `CHECK_CALIBRATED.SIZE_MISMATCH`, false today); until then the mismatch is a flag on the
      // version. SEAM (part 9): the vendor's answer (`answerSizeQuestion`) and the product's size update.
      if (scan?.size.verdict === 'MISMATCH' && CHECK_CALIBRATED.SIZE_MISMATCH) {
        // Flat numbers (`scanLongMm` …): the vendor's projection keeps numbers and flags of a question's params, nothing nested.
        return (await this.store.waitForVendor(run, sizeQuestionParams(scan.size))) ? 'waiting-vendor' : 'lost';
      }
      return this.advance(run, 'DRAFT');
    }
    const effect: PhotoModelFailureEffect = worker.done
      ? workerFailureEffect('SCAN_MEASURE', worker.failureCode!)
      : worker.tries === 0 ? { kind: 'CONTINUE_UNMEASURED' } : workerDeadlineEffect('SCAN_MEASURE', worker.tries);
    if (effect.kind === 'REENQUEUE') {
      const again = await this.store.enqueueAgain(run, PHOTO_MODEL_WORKER_DEADLINE_SECONDS.scan);
      if (!again) return 'lost';
      await this.enqueue({ type: PHOTO_MODEL_SCAN_JOB, runId: run.id, wait: again.wait, tries: again.tries });
      return 'waiting-worker';
    }
    if (effect.kind === 'FAIL_ROUND') return this.fail(run, effect.code, effect.pauseEnrolmentMs);
    // CONTINUE_UNMEASURED: the size is SIZE_UNCHECKED and a frame FRAME_UNMEASURED on the version.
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

  /** BUILD: the build and the code checks, each in its thread; then the version, its file and its render job. */
  private async build(run: ClaimedRun, claim: Claim): Promise<StepResult> {
    const work = workOf(run.work);
    const size = sizeOf(claim.product);
    const draft = storableDraft(work?.draft);
    if (!work || !size || !draft) return this.fail(run, 'INTERNAL');
    const frames = await this.frames(run, claim);
    if (!Array.isArray(frames)) return frames;

    let output: PhotoModelDraftOutput;
    let table: CheckTable | null = null;
    try {
      // The build reads the stored photos (2048 px), all of them, by the set's own numbers: a draft's photo numbers are the set's.
      output = await this.builder.build({ draft, size, photos: frames, options: PHOTO_MODEL_BUILD_OPTIONS }, this.abort.signal);
      if (output.report.ok && output.glb && output.blueprint) {
        table = await this.builder.check({
          output, size, photos: frames, scan: scanCheckInput(run.scanMeasure),
          // D4, by part 4's one rule (`frameLayerCondition`): asked without a scan it says "unmeasured" exactly when the draft
          // has frame cylinders of a metal no thicker than a bar. Whether the scan measured them is the check's own to say
          // (`checkFrameMeasured`). SEAM (part 8): the frame layer runs here when the condition holds WITH the scan's
          // landmarks (BUILD -> FRAME), and gives `connections` (`checkConnections`) for FRAME_END_LOOSE.
          framePresent: frameLayerCondition(draft, null).unmeasured, connections: null,
          // The file is validated by the render job; a version that fails it never becomes READY.
          validation: null,
        }, this.abort.signal);
      }
    } catch (error) {
      if (!(error instanceof PhotoModelBuildError)) throw error;
      if (error.code === 'ABORTED') return this.shutdown(run);
      if (error.code === 'QUEUE_FULL') return (await this.store.release(run, { afterMs: PHOTO_MODEL_INPUT_RETRY_MS, countAttempt: false, code: 'BUILD_BUSY' })) ? 'delayed' : 'lost';
      return this.retryOrFail(run, 'INPUTS_UNREADABLE');
    }
    if (!table || !output.glb) {
      // The draft reads but does not build: the round's one repair call, when it is still unused (BUILD -> FIX -> BUILD).
      // Review of part 9 (minor 4, D1): in a revise round whose repair is spent (an unreadable answer took it), the one
      // `fix` call of the round takes the build's error instead. A first round keeps its one repair.
      const kind = kindOf(run);
      const repairTask = mayCall(kind, run.roundTasks, 'repair') ? 'repair' : kind === 'REVISE' && mayCall(kind, run.roundTasks, 'fix') ? 'fix' : null;
      if (!repairTask) return this.fail(run, 'DRAFT_UNUSABLE');
      const report = { ok: false, notes: output.report.notes, issues: output.report.issues };
      return this.advance(run, 'FIX', { photoPlan: work.photoPlan, ...(work.others === undefined ? {} : { others: work.others }), repairTask, repair: { draft, report } });
    }
    if (output.glb.byteLength > PHOTO_MODEL_BUILD_MAX_BYTES) return this.fail(run, 'BUILD_TOO_LARGE');
    // Rule 19, for every round after the first (parts 8 and 9): what the round changed against the version it started from.
    // A part that disappeared, or a change outside the round's layer, is a FAIL row of the version (`round-checks.ts`); no
    // other check looks at what was there before. SEAM (part 8): a FRAME round passes the frame's own part ids as
    // `replacedParts`. A FIRST round has no base and gets no such row.
    if (claim.baseDraft !== undefined) table = withCheckRows(table, roundChangeRows({ previous: claim.baseDraft, next: draft, layer: run.round.layer }));
    // Part 9: stated counts that no code counted in this round are said to be unchecked, never passed silently.
    if (run.round.origin !== 'FIRST') {
      const unchecked = countsUncheckedRow((await this.roundCounts(run, claim)).counts);
      if (unchecked) table = withCheckRows(table, [unchecked]);
    }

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
      draft, frame: null,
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
    run: ClaimedRun, claim: Claim, work: RoundWork, task: DraftTask, text: string, kind: PhotoModelRoundKind, otherImages: readonly OtherImage[],
    recheck?: (run: ClaimedRun) => Promise<PhotoModelRowOutcome | null>,
  ): Promise<CallResult> {
    const starts = run.roundTasks.filter((started) => started === task).length;
    const retry = starts === 1;
    // Two starts of a task at most. A third can only be asked for after the process died inside the second.
    if (starts >= PHOTO_MODEL_TASK_MAX_STARTS || !mayCall(kind, run.roundTasks, task, { retry })) return { outcome: await this.fail(run, 'INTERRUPTED') };
    const limits = photoModelCallLimits(kind, task);

    // The look-ahead, before anything is read: a run at a ceiling waits, and the vendor sees a date (D11, B5.6).
    let crossed: CaptureCeilingsCrossed;
    try {
      crossed = await this.ai.captureCeilings(PHOTO_MODEL_FEATURE, run.vendorId!, limits.maxTokens);
    } catch (error) {
      const code = error instanceof AiError ? error.code : 'INTERNAL';
      return { outcome: (await this.store.release(run, { afterMs: PHOTO_MODEL_HOLD_RETRY_MS, countAttempt: false, code })) ? 'delayed' : 'lost' };
    }
    const waiting = budgetCodeOf(crossed);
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
        { type: 'image', mediaType: 'image/jpeg', data: other.image.toString('base64'), ...(position === otherImages.length - 1 ? { cache: true as const } : {}) },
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
      return { outcome: await this.fail(run, 'PRODUCT_CAPPED') };
    }

    const noted = await this.store.noteCall(run, kind, task, { retry, caps: this.service.caps });
    if (noted.kind === 'PRODUCT_CAPPED') return { outcome: await this.fail(run, 'PRODUCT_CAPPED') };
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
        effort: 'high',
        maxTokens: limits.maxTokens,
        timeoutMs: limits.timeoutMs,
        // Plain JSON: anything that is not an object is an invalid answer (the client books it and throws AI_INVALID_OUTPUT).
        parse: (json) => (isObject(json) ? json : (undefined as unknown as Record<string, unknown>)),
        signal: this.abort.signal,
      });
      return { json: result.data, run: current };
    } catch (error) {
      return this.afterFailedCall(current, task, error, kind, limits.maxTokens);
    }
  }

  /** D11's failure table (`aiFailureEffect`) for a call that threw. */
  private async afterFailedCall(run: ClaimedRun, task: DraftTask, error: unknown, kind: PhotoModelRoundKind, maxTokens: number): Promise<CallResult> {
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
        return { outcome: (await this.store.waitForBudget(current, code)) ? 'waiting-budget' : 'lost' };
      }
      case 'RELEASE':
        return { outcome: (await this.store.release(current, { afterMs: effect.afterMs, countAttempt: effect.countAttempt, code: error.code })) ? 'delayed' : 'lost' };
      case 'REPAIR':
        return { unusable: true, run: current };
      case 'FAIL_ROUND':
        return { outcome: await this.fail(current, effect.code, effect.pauseEnrolmentMs) };
      case 'KEEP_PREVIOUS':
        // A revise round's `fix` answers with the whole draft: an unusable one leaves nothing to keep (minor 4 of the part 9
        // review). The frame calls' KEEP_PREVIOUS is part 8's.
        return { outcome: await this.fail(current, kind === 'REVISE' ? 'DRAFT_UNUSABLE' : error.code) };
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
    if (pauseMs) {
      // D1: an unavailable Blender pauses new runs; a configuration fault of the provider pauses claims too (as the judge).
      if (code === 'BLENDER_UNAVAILABLE') this.pause.pauseStarts(pauseMs);
      else this.pause.pauseClaims(pauseMs);
      this.log.warn(`Photo model paused for ${Math.round(pauseMs / 60_000)} min after ${code}.`);
    }
    return (await this.store.failRound(run, code)) ? 'failed' : 'lost';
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
