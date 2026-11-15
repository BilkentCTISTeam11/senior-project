import { Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CORRECTION_POINTS_MAX, parseAnswer, QUESTIONS_PER_VERSION_MAX, type CorrectionPoint, type QuestionKind, type QuestionSource, type QuestionStatus,
} from './correction';
import {
  hasScoreKey, mayStartRound, PHOTO_MODEL_FIRST_STEP, PHOTO_MODEL_LAYERS,
  type PhotoModelCaps, type PhotoModelLayer, type PhotoModelRunStatus,
} from './run-state';
import { PhotoModelRunStore, PhotoModelStoreError, type PhotoModelDb } from './run-store';

/** What a queued round is made of. A CORRECTION carries its points, an ANSWER the answers of one sitting, PHOTOS_ADDED nothing. */
export type RoundRequest =
  | { origin: 'CORRECTION'; layer: PhotoModelLayer; baseVersionId: string; points: readonly CorrectionPoint[] }
  | { origin: 'ANSWER'; baseVersionId: string; answers: readonly { questionId: string; answer: unknown }[] }
  | { origin: 'PHOTOS_ADDED'; baseVersionId: string };

export type QueueRoundOutcome =
  | { kind: 'QUEUED'; roundId: string }
  /** Review M8: the run is working, waits, or has ended; a round is queued only from READY or ACCEPTED (the route answers 409). */
  | { kind: 'NOT_IDLE'; status: PhotoModelRunStatus | null }
  /** D11: the product is at its round or spend cap, over all of its runs. */
  | { kind: 'CAPPED'; reason: 'ROUNDS' | 'SPEND' }
  /** The base is not a rendered version of this run. */
  | { kind: 'BASE_INVALID' }
  /** A render mark names a version that is not a rendered version of this run. */
  | { kind: 'MARK_INVALID' }
  /** An answer names a question that is not an open question of the base version, or does not fit its kind. */
  | { kind: 'ANSWERS_INVALID' };

/** One stored point of a correction round. */
export interface CorrectionRow extends CorrectionPoint {
  id: string;
  runId: string;
  roundId: string;
  baseVersionId: string;
  position: number;
  layer: PhotoModelLayer;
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
   *  1. the run's row is locked; anything but READY or ACCEPTED is NOT_IDLE (two requests at once: the second waits for
   *     the lock and then finds the run PENDING);
   *  2. the product's caps over all of its runs (`mayStartRound`): every such round counts as one;
   *  3. the base must be a rendered version of this run (any of them: that is how a vendor goes back);
   *  4. a CORRECTION's render marks must name rendered versions of this run; an ANSWER's answers must name open questions
   *     of the base version and fit their kind (`parseAnswer`);
   *  5. the run becomes PENDING at PREPARE with the round in its slot and `rounds_used + 1`; the points are inserted, or
   *     the questions are marked ANSWERED with this round's id.
   * Nothing is written unless every check passed. The points must come from `parseCorrectionRound`.
   */
  async queueRound(input: { runId: string; createdById: string; caps: PhotoModelCaps; round: RoundRequest }, db?: PhotoModelDb): Promise<QueueRoundOutcome> {

    const { round } = input;
    if (round.origin === 'CORRECTION') {
      if (!PHOTO_MODEL_LAYERS.includes(round.layer) || round.points.length < 1 || round.points.length > CORRECTION_POINTS_MAX) {
        throw new PhotoModelStoreError('INPUT_INVALID', 'a correction round is 1 to 5 points of one layer');
      }
      if (round.points.some((point) => hasScoreKey(point))) throw new PhotoModelStoreError('SCORE_KEY', 'a correction point holds a "score" key (plan rule 21)');
    }
    const work = async (tx: PhotoModelDb): Promise<QueueRoundOutcome> => {
      const [run] = await tx.$queryRaw<{ product_id: string | null; status: PhotoModelRunStatus }[]>`
        SELECT product_id, status FROM photo_model_runs WHERE id = ${input.runId} FOR UPDATE`;
      if (!run || run.product_id === null || (run.status !== 'READY' && run.status !== 'ACCEPTED')) return { kind: 'NOT_IDLE', status: run?.status ?? null };
      const start = mayStartRound(round.origin, await this.runs.productUsage(run.product_id, tx), input.caps);
      if (!start.ok) return { kind: 'CAPPED', reason: start.reason };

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

      const layer = round.origin === 'CORRECTION' ? round.layer : null;
      const queued = await tx.$executeRaw`
        UPDATE photo_model_runs SET status = 'PENDING', step = ${PHOTO_MODEL_FIRST_STEP}, round_id = ${roundId}, round_origin = ${round.origin}, round_layer = ${layer},
          round_base_version_id = ${round.baseVersionId}, round_tasks = '[]'::jsonb, work = NULL, rounds_used = rounds_used + 1, failure_code = NULL,
          attempts = 0, next_attempt_at = NULL
        WHERE id = ${input.runId} AND status IN ('READY', 'ACCEPTED')`;
      if (queued !== 1) return { kind: 'NOT_IDLE', status: run.status };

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

  /** The corrections of a run, oldest round first and in each round's own order (the vendor's and the admin's history). */
  async correctionsOfRun(runId: string, db: PhotoModelDb = this.prisma): Promise<CorrectionRow[]> {
    const rows = await db.$queryRaw<{
      id: string; run_id: string; round_id: string; base_version_id: string; position: number; layer: PhotoModelLayer; text: string;
      photo: CorrectionPoint['photo']; render: CorrectionPoint['render']; counts: CorrectionPoint['counts']; created_at: Date;
    }[]>`
      SELECT id, run_id, round_id, base_version_id, position, layer, text, photo, render, counts, created_at
      FROM photo_model_corrections WHERE run_id = ${runId}
      ORDER BY created_at, round_id, position`;
    return rows.map((row) => ({
      id: row.id, runId: row.run_id, roundId: row.round_id, baseVersionId: row.base_version_id, position: row.position, layer: row.layer, text: row.text,
      photo: row.photo, render: row.render, counts: row.counts, createdAt: row.created_at,
    }));
  }

  /** The points of one round, in order: what the runner sends as the round's ground truth. */
  async correctionsOfRound(roundId: string): Promise<CorrectionRow[]> {
    const rows = await this.prisma.$queryRaw<{ run_id: string }[]>`SELECT run_id FROM photo_model_corrections WHERE round_id = ${roundId} LIMIT 1`;
    return rows[0] ? (await this.correctionsOfRun(rows[0].run_id)).filter((row) => row.roundId === roundId) : [];
  }

  /**
   * The questions of a run, by version and position. `status` narrows (OPEN for what the vendor is asked now). The
   * projection decides which a vendor sees: those of the newest rendered version, and the size question while the run waits.
   */
  async questionsOfRun(runId: string, status: QuestionStatus | null = null, db: PhotoModelDb = this.prisma): Promise<QuestionRow[]> {
    const rows = await db.$queryRaw<{
      id: string; run_id: string; version_id: string | null; position: number; source: QuestionSource; code: string; params: unknown; kind: QuestionKind;
      options: unknown; photo_index: number | null; text: string | null; status: QuestionStatus; answer: unknown; answered_at: Date | null;
      answer_round_id: string | null; created_at: Date;
    }[]>`
      SELECT id, run_id, version_id, position, source, code, params, kind, options, photo_index, text, status, answer, answered_at, answer_round_id, created_at
      FROM photo_model_questions
      WHERE run_id = ${runId} ${status === null ? Prisma.empty : Prisma.sql`AND status = ${status}`}
      ORDER BY created_at, version_id NULLS FIRST, position`;
    return rows.map((row) => ({
      id: row.id, runId: row.run_id, versionId: row.version_id, position: row.position, source: row.source, code: row.code, params: row.params,
      kind: row.kind, options: strings(row.options), photoIndex: row.photo_index, text: row.text, status: row.status, answer: row.answer,
      answeredAt: row.answered_at, answerRoundId: row.answer_round_id, createdAt: row.created_at,
    }));
  }

  /** The answers a round carries into its task as stated facts (D7): the questions answered for this round, with their answers. */
  async answersOfRound(runId: string, roundId: string): Promise<QuestionRow[]> {
    return (await this.questionsOfRun(runId, 'ANSWERED')).filter((row) => row.answerRoundId === roundId);
  }
}
