/**
 * OC-37 §3: a vendor's models across all products, one row per product, as pure functions of the rows. The status, the
 * reason and the step are `vendorRunOf`'s own (the product page and this list can never disagree); this file only names the
 * one state a list shows and picks the few fields it needs. No sentence of the model, no hint, no cost, no person.
 */
import type { PhotoModelRunRow, PhotoModelVersionRow } from './run-store';
import type { QuestionRow } from './round-store';
import type { TurnedDownCause } from './turned-down';
import { vendorRunOf, type VendorRunReason, type VendorRunStep, type VendorRunView } from './vendor-projection';
import type { PhotoModelEngine } from './run-state';

/**
 * What the vendor's next step hangs on: WORKING and PAUSED (nothing to do, it goes on by itself), QUESTION (the run waits for
 * an answer), READY (look, accept or correct), IN_REVIEW (our team), APPROVED (on the product), FAILED (start again), ENDED
 * (cancelled or expired).
 */
export const VENDOR_MODEL_STATES = ['WORKING', 'PAUSED', 'QUESTION', 'READY', 'IN_REVIEW', 'APPROVED', 'FAILED', 'ENDED'] as const;
export type VendorModelState = (typeof VENDOR_MODEL_STATES)[number];

export interface VendorModelRow {
  run: PhotoModelRunRow;
  productId: string;
  productName: string;
  /** When the round under way was sent; null when no row says it (added photos) or no round is under way. */
  roundStartedAt: Date | null;
  /** The newest rendered version, whatever happened after it. */
  version: PhotoModelVersionRow | null;
  /** The run's OPEN questions. */
  questions: readonly QuestionRow[];
  /** The asset of the run's newest accept, and the version it took. */
  accepted: { status: string; versionId: string | null; turnedDownBy: TurnedDownCause | null } | null;
  inReview: boolean;
}

export interface VendorModelListItem {
  productId: string;
  productName: string;
  runId: string;
  engine: PhotoModelEngine;
  state: VendorModelState;
  step: VendorRunStep | null;
  /** Why the run ended, or why its last round failed (or its accepted model was turned down) while a version stands. */
  reason: VendorRunReason | null;
  /** Open questions a READY model comes with; answering them is optional. */
  openQuestions: number;
  roundStartedAt: string | null;
  resumeAt: string | null;
  finishedAt: string | null;
  /** When the run's files are deleted at the latest; null once the run has ended. */
  expiresAt: string | null;
  versionN: number | null;
  /** The route of the newest version's front render; null without one, or once the run has ended. */
  renderPath: string | null;
}

export function vendorModelStateOf(view: Pick<VendorRunView, 'status' | 'inReview' | 'reason'>, acceptedStatus: string | null): VendorModelState {
  switch (view.status) {
    case 'WORKING': return 'WORKING';
    case 'WAITING_BUDGET': return 'PAUSED';
    case 'WAITING_ANSWER': return 'QUESTION';
    case 'READY': case 'ACCEPTED':
      if (view.inReview) return 'IN_REVIEW';
      // The approve ends the run in its transaction; this covers a run still live then. An ACCEPTED run whose asset is gone
      // has nothing in review: the vendor may go on with it.
      return acceptedStatus === 'VALIDATED' ? 'APPROVED' : 'READY';
    case 'FAILED': return 'FAILED';
    case 'CANCELLED': case 'EXPIRED': return view.reason === 'MODEL_APPROVED' ? 'APPROVED' : 'ENDED';
  }
}

export function vendorModelItemOf(row: VendorModelRow): VendorModelListItem {
  const { run, version } = row;
  const view = vendorRunOf(row.productId, run, version ? [version] : [], row.questions, {
    corrections: [], answered: [], inReview: row.inReview, acceptedModelStatus: row.accepted?.status ?? null,
    acceptedVersionId: row.accepted?.versionId ?? null, acceptedModelTurnedDownBy: row.accepted?.turnedDownBy ?? null,
  });
  const shown = view.versions[0] ?? null;
  const front = shown?.renders.find((render) => render.view === 'front') ?? shown?.renders[0];
  return {
    productId: row.productId, productName: row.productName, runId: run.id, engine: view.engine,
    state: vendorModelStateOf(view, row.accepted?.status ?? null), step: view.step, reason: view.reason,
    // A DETAILED run takes no answers (409 PHOTO_MODEL_ENGINE_NO_ANSWERS): an open row of one asks the vendor nothing.
    openQuestions: run.engine === 'DETAILED' ? 0 : view.questions.length,
    roundStartedAt: view.step !== null ? row.roundStartedAt?.toISOString() ?? null : null,
    resumeAt: view.resumeAt, finishedAt: view.finishedAt, expiresAt: run.finishedAt ? null : view.expiresAt,
    versionN: shown?.n ?? null, renderPath: front?.path ?? null,
  };
}
