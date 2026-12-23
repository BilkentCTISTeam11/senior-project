import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { photoModelChargeKey, photoModelRoundCost } from './charge';
import {
  CORRECTION_POINTS_MAX, parseAnswer, QUESTIONS_PER_VERSION_MAX, type CorrectionPoint, type QuestionKind, type QuestionSource, type QuestionStatus,
} from './correction';
import {
  hasScoreKey, mayStartRound, roundReserveMicroUsd, PHOTO_MODEL_FIRST_STEP, PHOTO_MODEL_LAYERS,
  type PhotoModelCaps, type PhotoModelLayer, type PhotoModelRunStatus,
} from './run-state';
import { DUE_RUN, PhotoModelRunStore, PhotoModelStoreError, type PhotoModelDb } from './run-store';

/** What a queued round is made of. A CORRECTION carries its points, an ANSWER the answers of one sitting, PHOTOS_ADDED nothing. */
export type RoundRequest =
  | { origin: 'CORRECTION'; layer: PhotoModelLayer; baseVersionId: string; points: readonly CorrectionPoint[] }
  | { origin: 'ANSWER'; baseVersionId: string; answers: readonly { questionId: string; answer: unknown }[] }
  | { origin: 'PHOTOS_ADDED'; baseVersionId: string };

export type QueueRoundOutcome =
  | { kind: 'QUEUED'; roundId: string }
  /** Review M8: the run is working, waits, or has ended; a round is queued only from READY or ACCEPTED (the route answers 409). */
  | { kind: 'NOT_IDLE'; status: PhotoModelRunStatus | null }
  /** The run's files are already due (its set ended, its product is deleted): the purge is about to end it; no round starts. */
  | { kind: 'RUN_ENDING' }
  /** An asset made from one of the run's versions waits for an admin (`hasAssetInReview`): the route answers 409 PHOTO_MODEL_IN_REVIEW. */
  | { kind: 'IN_REVIEW' }
  /** D11: the product is at its round or spend cap, over all of its runs. */
  | { kind: 'CAPPED'; reason: 'ROUNDS' | 'SPEND' }
  /** OC-36 (`PhotoModelRunStore.vendorDayPause`): the vendor's failed rounds or cost of this UTC day; nothing was written. */
  | { kind: 'DAY_PAUSED' }
  /** The base is not a rendered version of this run. */
  | { kind: 'BASE_INVALID' }
  /** A render mark names a version that is not a rendered version of this run. */
  | { kind: 'MARK_INVALID' }
  /** An answer names a question that is not an open question of the base version, or does not fit its kind. */
  | { kind: 'ANSWERS_INVALID' }
  /** OC-17 B4: the round could not be paid (the route answers 403 VENDOR_SCAN_CREDITS_EXHAUSTED); nothing was written. */
  | { kind: 'CREDITS_EXHAUSTED'; credits: number };

/** One stored point of a correction round. */
export interface CorrectionRow extends CorrectionPoint {
  id: string;
  runId: string;
  roundId: string;
  baseVersionId: string;
  position: number;
  layer: PhotoModelLayer;
  /** Who wrote it (null once the account is deleted): their consent decides whether the words are sent again (B1 of the part 9 review). */
  createdById: string | null;
  createdAt: Date;
}

export interface QuestionRow {
  id: string;
  runId: string;
  versionId: string | null;
  position: number;
  source: QuestionSource;
  code: string;
  params: unknown;
  kind: QuestionKind;
  options: string[];
  photoIndex: number | null;
  /** A model's own sentence: untrusted text for a client. */
  text: string | null;
  status: QuestionStatus;
  answer: unknown;
  answeredAt: Date | null;
  /** Who answered (null when unanswered or the account is deleted). */
  answeredById: string | null;
  answerRoundId: string | null;
  createdAt: Date;
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []);

/**
 * OC-10a part 2b: corrections, questions and answers (spec D6, D7), and the one statement path that queues a round. A
 * round lives in one slot on its run (`photo_model_runs.round_*`), so a run cannot hold two; this store fills that slot
 * and writes the rows the round is made of, in one transaction. Nothing here calls a model or runs by itself.
 */
@Injectable()
export class PhotoModelRoundStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly runs: PhotoModelRunStore,
  ) {}

  /**
   * Queues a round on an idle run (review M8, D6, D7, D11), in the caller's transaction when given one (the seam's
   * `onAppended` queues PHOTOS_ADDED beside the statement that adds the frames), else in its own:
   *  1. the run's row is locked, and it must be this vendor's (another vendor's run reads as not there); anything but
   *     READY or ACCEPTED is NOT_IDLE (two requests at once: the second waits for the lock and then finds the run
   *     PENDING); a run whose files are already due (`DUE_RUN`) is RUN_ENDING: no round is paid for on a run the purge
   *     is about to end;
   *  2. the product's caps over all of its runs (`mayStartRound`): every such round counts as one;
   *  3. the base must be a rendered version of this run (any of them: that is how a vendor goes back);
   *  4. a CORRECTION's render marks must name rendered versions of this run; an ANSWER's answers must name open questions
   *     of the base version and fit their kind (`parseAnswer`);
   *  4b. OC-17 B4: the round is charged (`photoModelRoundCost`) under `pm-<runId>-<roundId>`, after every check and before
   *     the first write: a CORRECTION is free while the run has no READY version of an earlier CORRECTION or ANSWER, else 5 credits;
   *     an ANSWER round is charged the same way, on the same counter (owner, 2026-12-14); PHOTOS_ADDED is free (never
   *     charged, so the seam's own transaction is never refused). EXHAUSTED is
   *     CREDITS_EXHAUSTED with nothing written;
   *  5. the run becomes PENDING at PREPARE with the round in its slot and `rounds_used + 1`; the points are inserted, or
   *     the questions are marked ANSWERED with this round's id.
   * Nothing is written unless every check passed. The points must come from `parseCorrectionRound`.
   */
  async queueRound(
    input: { vendorId: string; runId: string; createdById: string; caps: PhotoModelCaps; round: RoundRequest }, db?: PhotoModelDb,
  ): Promise<QueueRoundOutcome> {

    const { round } = input;
    if (round.origin === 'CORRECTION') {
      if (!PHOTO_MODEL_LAYERS.includes(round.layer) || round.points.length < 1 || round.points.length > CORRECTION_POINTS_MAX) {
        throw new PhotoModelStoreError('INPUT_INVALID', 'a correction round is 1 to 5 points of one layer');
      }
      if (round.points.some((point) => hasScoreKey(point))) throw new PhotoModelStoreError('SCORE_KEY', 'a correction point holds a "score" key (plan rule 21)');
    }
    const work = async (tx: PhotoModelDb): Promise<QueueRoundOutcome> => {
      const [run] = await tx.$queryRaw<{ product_id: string | null; status: PhotoModelRunStatus; due: boolean; engine?: string | null }[]>`
        SELECT r.product_id, r.status, ${DUE_RUN} AS due, r.engine
        FROM photo_model_runs r
        LEFT JOIN products p ON p.id = r.product_id
        LEFT JOIN capture_evidence e ON e.id = r.evidence_id
        WHERE r.id = ${input.runId} AND r.vendor_id = ${input.vendorId}
        FOR UPDATE OF r`;
      if (!run || run.product_id === null || (run.status !== 'READY' && run.status !== 'ACCEPTED')) return { kind: 'NOT_IDLE', status: run?.status ?? null };
      if (run.due) return { kind: 'RUN_ENDING' };
      // Review of part 9 (M5): nothing changes a run whose accepted model waits for an admin (as cancel and replace).
      if (await this.runs.hasAssetInReview(input.runId, tx)) return { kind: 'IN_REVIEW' };
      // OC-17: the reserve held back under the product cap is the run's engine's (0.82 USD for DETAILED).
      const start = mayStartRound(round.origin, await this.runs.productUsage(run.product_id, tx), input.caps, run.engine === 'DETAILED' ? 'DETAILED' : 'FAST');
      if (!start.ok) return { kind: 'CAPPED', reason: start.reason };
      const pause = await this.runs.vendorDayPause(input.vendorId, input.caps, roundReserveMicroUsd(run.engine === 'DETAILED' ? 'DETAILED' : 'FAST', true), tx);
      if (pause) return { kind: 'DAY_PAUSED' };

      const ready = async (ids: readonly string[]): Promise<boolean> => {
        const unique = [...new Set(ids)];
        if (unique.length === 0) return true;
        const found = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM photo_model_versions WHERE run_id = ${input.runId} AND status = 'READY' AND id IN (${Prisma.join(unique)})`;
        return found.length === unique.length;
      };
      if (!(await ready([round.baseVersionId]))) return { kind: 'BASE_INVALID' };

      const roundId = randomUUID();
      const answers: { id: string; answer: string }[] = [];
      if (round.origin === 'CORRECTION') {
        const marked = round.points.flatMap((point) => (point.render ? [point.render.versionId] : []));
        if (!(await ready(marked))) return { kind: 'MARK_INVALID' };
      } else if (round.origin === 'ANSWER') {
        const ids = round.answers.map((entry) => entry.questionId);
        if (ids.length < 1 || ids.length > QUESTIONS_PER_VERSION_MAX || new Set(ids).size !== ids.length) return { kind: 'ANSWERS_INVALID' };
        const open = await tx.$queryRaw<{ id: string; kind: QuestionKind; options: unknown }[]>`
          SELECT id, kind, options FROM photo_model_questions
          WHERE run_id = ${input.runId} AND version_id = ${round.baseVersionId} AND status = 'OPEN' AND id IN (${Prisma.join(ids)})
          FOR UPDATE`;
        for (const entry of round.answers) {
          const question = open.find((row) => row.id === entry.questionId);
          const answer = question ? parseAnswer({ kind: question.kind, options: strings(question.options) }, entry.answer) : null;
          if (!answer) return { kind: 'ANSWERS_INVALID' };
          answers.push({ id: entry.questionId, answer: JSON.stringify(answer) });
        }
      }

      const engine = run.engine === 'DETAILED' ? 'DETAILED' : 'FAST';
      let priorRevisions = 0;
      if (round.origin === 'CORRECTION' || round.origin === 'ANSWER') {
        const [prior] = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM photo_model_versions WHERE run_id = ${input.runId} AND origin IN ('CORRECTION', 'ANSWER') AND status = 'READY'`;
        priorRevisions = Number(prior?.n ?? 0);
      }
      const cost = photoModelRoundCost({ origin: round.origin, engine, priorRevisions });
      if (cost && (await this.runs.charge.charge(input.vendorId, { ...cost, operationKey: photoModelChargeKey(input.runId, roundId) }, tx)) !== 'OK') {
        return { kind: 'CREDITS_EXHAUSTED', credits: cost.credits };
      }

      const layer = round.origin === 'CORRECTION' ? round.layer : null;
      const queued = await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'PENDING', step = ${PHOTO_MODEL_FIRST_STEP}, round_id = ${roundId}, round_origin = ${round.origin}, round_layer = ${layer},
          round_base_version_id = ${round.baseVersionId}, round_tasks = '[]'::jsonb, round_calls = 0, work = NULL, rounds_used = rounds_used + 1, failure_code = NULL,
          attempts = 0, next_attempt_at = NULL
        WHERE id = ${input.runId} AND status IN ('READY', 'ACCEPTED')`;
      if (queued !== 1) {
        // The row is locked FOR UPDATE above, so this does not happen; if it did, a charge made in this transaction is undone.
        if (cost) throw new PhotoModelStoreError('INVARIANT', 'the locked idle run could not be queued after its charge; the transaction (and the charge) is rolled back');
        return { kind: 'NOT_IDLE', status: run.status };
      }

      if (round.origin === 'CORRECTION') {
        for (const [position, point] of round.points.entries()) {
          await tx.$executeRaw`
            INSERT INTO photo_model_corrections (id, run_id, round_id, base_version_id, position, layer, text, photo, render, counts, created_by_id, created_at)
            VALUES (${randomUUID()}, ${input.runId}, ${roundId}, ${round.baseVersionId}, ${position}::int, ${round.layer}, ${point.text},
              ${point.photo ? JSON.stringify(point.photo) : null}::jsonb, ${point.render ? JSON.stringify(point.render) : null}::jsonb,
              ${point.counts ? JSON.stringify(point.counts) : null}::jsonb, ${input.createdById}, now())`;
        }
      }
      for (const entry of answers) {
        await tx.$executeRaw`
          UPDATE photo_model_questions SET status = 'ANSWERED', answer = ${entry.answer}::jsonb, answered_at = now(), answered_by_id = ${input.createdById},
            answer_round_id = ${roundId}
          WHERE id = ${entry.id} AND run_id = ${input.runId} AND status = 'OPEN'`;
      }
      return { kind: 'QUEUED', roundId };
    };
    return db ? work(db) : this.prisma.$transaction((tx) => work(tx));
  }

  /** For the vendor: the corrections of one of the vendor's runs, oldest round first and in each round's own order. */
  correctionsForVendor(vendorId: string, runId: string): Promise<CorrectionRow[]> {
    return this.corrections(Prisma.sql`c.run_id = ${runId} AND r.vendor_id = ${vendorId}`, this.prisma);
  }

  /** NOT SCOPED TO A VENDOR: for the admin (after `runOfAcceptedAsset`). The corrections of a run, oldest round first. */
  correctionsOfRunUnscoped(runId: string, db: PhotoModelDb = this.prisma): Promise<CorrectionRow[]> {
    return this.corrections(Prisma.sql`c.run_id = ${runId}`, db);
  }

  /** For the runner, which holds the run: the points of the run's round, in order (what it sends as the round's ground truth). */
  correctionsOfRound(runId: string, roundId: string): Promise<CorrectionRow[]> {
    return this.corrections(Prisma.sql`c.run_id = ${runId} AND c.round_id = ${roundId}`, this.prisma);
  }

  private async corrections(where: Prisma.Sql, db: PhotoModelDb): Promise<CorrectionRow[]> {
    const rows = await db.$queryRaw<{
      id: string; run_id: string; round_id: string; base_version_id: string; position: number; layer: PhotoModelLayer; text: string;
      photo: CorrectionPoint['photo']; render: CorrectionPoint['render']; counts: CorrectionPoint['counts']; created_by_id: string | null; created_at: Date;
    }[]>`
      SELECT c.id, c.run_id, c.round_id, c.base_version_id, c.position, c.layer, c.text, c.photo, c.render, c.counts, c.created_by_id, c.created_at
      FROM photo_model_corrections c JOIN photo_model_runs r ON r.id = c.run_id
      WHERE ${where}
      ORDER BY c.created_at, c.round_id, c.position`;
    return rows.map((row) => ({
      id: row.id, runId: row.run_id, roundId: row.round_id, baseVersionId: row.base_version_id, position: row.position, layer: row.layer, text: row.text,
      photo: row.photo, render: row.render, counts: row.counts, createdById: row.created_by_id, createdAt: row.created_at,
    }));
  }

  /**
   * For the vendor: the questions of one of the vendor's runs, by version and position. `status` narrows (OPEN for what
   * the vendor is asked now). The projection decides which a vendor sees: those of the newest rendered version, and the
   * size question while the run waits.
   */
  questionsForVendor(vendorId: string, runId: string, status: QuestionStatus | null = null): Promise<QuestionRow[]> {
    return this.questions(Prisma.sql`q.run_id = ${runId} AND r.vendor_id = ${vendorId}`, status, this.prisma);
  }

  /** For the vendor (OC-37's list): the OPEN questions of a page of the vendor's runs, in one statement. */
  openQuestionsForVendor(vendorId: string, runIds: readonly string[]): Promise<QuestionRow[]> {
    if (runIds.length === 0) return Promise.resolve([]);
    return this.questions(Prisma.sql`q.run_id = ANY(${[...runIds]}::text[]) AND r.vendor_id = ${vendorId}`, 'OPEN', this.prisma);
  }

  /** NOT SCOPED TO A VENDOR: for the admin (after `runOfAcceptedAsset`) and the runner. The questions of a run. */
  questionsOfRunUnscoped(runId: string, status: QuestionStatus | null = null, db: PhotoModelDb = this.prisma): Promise<QuestionRow[]> {
    return this.questions(Prisma.sql`q.run_id = ${runId}`, status, db);
  }

  /** For the runner: the answers its round carries into its task as stated facts (D7). */
  answersOfRound(runId: string, roundId: string): Promise<QuestionRow[]> {
    return this.questions(Prisma.sql`q.run_id = ${runId} AND q.answer_round_id = ${roundId}`, 'ANSWERED', this.prisma);
  }

  private async questions(where: Prisma.Sql, status: QuestionStatus | null, db: PhotoModelDb): Promise<QuestionRow[]> {
    const rows = await db.$queryRaw<{
      id: string; run_id: string; version_id: string | null; position: number; source: QuestionSource; code: string; params: unknown; kind: QuestionKind;
      options: unknown; photo_index: number | null; text: string | null; status: QuestionStatus; answer: unknown; answered_at: Date | null;
      answered_by_id: string | null; answer_round_id: string | null; created_at: Date;
    }[]>`
      SELECT q.id, q.run_id, q.version_id, q.position, q.source, q.code, q.params, q.kind, q.options, q.photo_index, q.text, q.status, q.answer, q.answered_at,
        q.answered_by_id, q.answer_round_id, q.created_at
      FROM photo_model_questions q JOIN photo_model_runs r ON r.id = q.run_id
      WHERE ${where} ${status === null ? Prisma.empty : Prisma.sql`AND q.status = ${status}`}
      ORDER BY q.created_at, q.version_id NULLS FIRST, q.position`;
    return rows.map((row) => ({
      id: row.id, runId: row.run_id, versionId: row.version_id, position: row.position, source: row.source, code: row.code, params: row.params,
      kind: row.kind, options: strings(row.options), photoIndex: row.photo_index, text: row.text, status: row.status, answer: row.answer,
      answeredAt: row.answered_at, answeredById: row.answered_by_id, answerRoundId: row.answer_round_id, createdAt: row.created_at,
    }));
  }
}
