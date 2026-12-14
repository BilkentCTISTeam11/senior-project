import { ACCEPT_STATEMENTS, type AcceptStatement } from './accept-rules';
import type { CorrectionRow, QuestionRow } from './round-store';
import type { PhotoModelRunRow, PhotoModelVersionRow } from './run-store';
import { PHOTO_MODEL_PURGE_GRACE_SECONDS } from './run-store';
import { parseRenders, PHOTO_MODEL_VIEWS, type PhotoModelView } from './storage-keys';
import type { VendorBand } from '@keyif/photo-model';
import {
  PHOTO_MODEL_ROUTE_PREFIX, vendorBandOf, vendorChecksOf, vendorRoundsOf, versionRanAsOf, type VendorCheckView, type VendorRoundView, type VendorVersionView,
} from './vendor-projection';

/**
 * OC-10a part 10 (owner answer 3; D3 "an admin sees a run's renders, flags and texts, not its photos"): the photo-model
 * block of the admin's asset detail, for an asset made by accepting a version. Built only from the run behind THAT asset
 * (`runOfAcceptedAsset`): an admin never reaches a run nobody accepted. Unlike the vendor's projection it carries the check
 * table's machine detail (numbers, part ids, kinds) and the vendor's acceptance record; like it, never a draft, a build
 * report, a prompt, a storage key or a photo. No score exists to carry (rule 21).
 */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const LEVELS = ['FAIL', 'FLAG', 'OK', 'NOT_CHECKED'] as const;

/**
 * One check row as the admin sees it: what the vendor sees plus whether it is independent, calibrated, and its detail.
 * `reason` and `sources` are the vendor's closed words for the same row (`vendorChecksOf`: `vendorFrameReasonOf`,
 * `vendorCheckSourcesOf`), present on exactly the rows where the vendor's row has them, so a client reads one meaning for both.
 */
export interface AdminCheckView extends Pick<VendorCheckView, 'reason' | 'sources'> {
  code: string;
  layer: string;
  level: (typeof LEVELS)[number];
  question: boolean;
  reshoot: boolean;
  independent: string | null;
  calibrated: boolean | null;
  /** The check's own figures and part ids (`CheckRow.detail`), as stored. Untrusted for display: part ids are the model's words. */
  detail: Record<string, unknown> | null;
}

export function adminChecksOf(checks: unknown): AdminCheckView[] {
  const shown = vendorChecksOf(checks);
  const rows: AdminCheckView[] = [];
  let index = 0;
  for (const row of Array.isArray(checks) ? checks : []) {
    if (!isObject(row) || typeof row.code !== 'string' || !WORD.test(row.code) || typeof row.layer !== 'string' || !WORD.test(row.layer)) continue;
    if (!LEVELS.some((level) => level === row.level)) continue;
    // The vendor's reading of the same row (a rendered version's build-time "not validated yet" row reads OK).
    const vendor = shown[index++]!;
    rows.push({
      code: vendor.code, layer: vendor.layer, level: vendor.level, question: vendor.question, reshoot: vendor.reshoot,
      independent: typeof row.independent === 'string' ? row.independent : null,
      calibrated: typeof row.calibrated === 'boolean' ? row.calibrated : null,
      detail: isObject(row.detail) ? row.detail : null,
      ...('reason' in vendor ? { reason: vendor.reason } : {}),
      ...('sources' in vendor ? { sources: vendor.sources } : {}),
    });
  }
  return rows;
}

export interface AdminPhotoModelFileView {
  view: PhotoModelView;
  /** The admin route (from /api/v1) that answers the PNG, to the roles that may decide on models; never a storage link. */
  path: string;
}

export interface AdminPhotoModelVersionView {
  id: string;
  n: number;
  parentVersionId: string | null;
  origin: string;
  layer: string | null;
  status: string;
  failureCode: string | null;
  createdAt: string;
  renderedAt: string | null;
  acceptedAt: string | null;
  /** The asset this version became (null: never accepted, or its asset was deleted). */
  assetId: string | null;
  band: VendorBand | null;
  /** Only on a version of layer FRAME, of any status: the vendor's `ranAs` (`versionRanAsOf`). */
  ranAs?: VendorVersionView['ranAs'];
  /** OC-17 part A5 review (3): a forced revision whose unnamed parts differ from its base (`PhotoModelVersionRow.unnamedDrift`). */
  unnamedDrift?: true;
}

export interface AdminQuestionView {
  id: string;
  versionId: string | null;
  source: string;
  code: string;
  kind: string;
  options: string[];
  /** A model's own sentence (untrusted text; show it as plain text). Null for a check's question (its text is the client's, by code). */
  text: string | null;
  params: Record<string, number | boolean>;
  status: string;
  /** The vendor's answer as stored: `{ count }` | `{ choice }` | `{ yes }` | `{ text }` (untrusted text). */
  answer: unknown;
  answeredAt: string | null;
}

export interface AdminPhotoModelView {
  run: {
    id: string;
    status: string;
    failureCode: string | null;
    createdAt: string;
    finishedAt: string | null;
    roundsUsed: number;
    /** When the run's renders and model file are deleted at the latest (its own date or its set's expiry, whichever is first). */
    filesDeleteAt: string | null;
    /** Seconds the purge waits after the run has ended before it deletes (the files may stay that much longer). */
    purgeGraceSeconds: number;
    /** The renders and the run's model file are gone; the asset's own copy of the model stays. */
    filesPurged: boolean;
  };
  acceptedVersion: AdminPhotoModelVersionView & {
    checks: AdminCheckView[];
    uncheckedLayers: string[];
    /** The rows that are a FAIL or a FLAG: what travels to the admin (owner answer 4: an accepted FAIL stays visible). */
    flags: AdminCheckView[];
    /** The vendor's acceptance as stored: who, when, each FAIL code with ANSWERED / CONFIRMED, and the layers ticked. */
    acceptance: unknown;
    /**
     * Coordinator's item after the review of 82ad7418: each accepted FAIL code read from `acceptance`, with how it was cleared
     * and, for a confirmation, the statement recorded: PRODUCT_IS_LIKE_THIS (the vendor says the product looks like that) or
     * ACCEPTED_AS_IS (a fault of ours the vendor accepted as it is; not a statement about the product). `statement` is null
     * for an answered code, and for a stored entry without a known statement. Empty when the record holds no such list.
     */
    acceptedFails: AdminAcceptedFailView[];
    acceptedById: string | null;
    /**
     * Review of part 10: false when the version was accepted again since (it names a newer asset now). The block still shows
     * THIS asset's acceptance; such an asset can be neither approved (409 PHOTO_MODEL_NOT_LINKED) nor retried.
     */
    linked: boolean;
    renders: AdminPhotoModelFileView[];
    /** The admin route that answers the version's normalised GLB (the run's own file, not the asset's copy); null once purged. */
    glbPath: string | null;
  };
  versions: AdminPhotoModelVersionView[];
  rounds: VendorRoundView[];
  questions: AdminQuestionView[];
  /** Orchestrator's choice for this slice (owner decision 5 promised a note on every model): there is none; see `reason`. */
  aiNote: { state: 'NONE'; reason: 'NOT_IN_THIS_SLICE' };
  /** Whether the calling admin's role may open the renders and the GLB (the roles that may decide on models). */
  canViewFiles: boolean;
}

export interface AdminAcceptedFailView {
  code: string;
  by: 'CONFIRMED' | 'ANSWERED';
  statement: AcceptStatement | null;
  questionId: string | null;
}

/** The `fails` of a stored acceptance record, each entry checked; anything else in the record is not read here. */
export function acceptedFailsOf(acceptance: unknown): AdminAcceptedFailView[] {
  const fails = isObject(acceptance) && Array.isArray(acceptance.fails) ? acceptance.fails : [];
  const rows: AdminAcceptedFailView[] = [];
  for (const entry of fails) {
    if (!isObject(entry) || typeof entry.code !== 'string' || !WORD.test(entry.code) || (entry.by !== 'CONFIRMED' && entry.by !== 'ANSWERED')) continue;
    const statement = entry.by === 'CONFIRMED' ? ACCEPT_STATEMENTS.find((word) => word === entry.statement) ?? null : null;
    rows.push({ code: entry.code, by: entry.by, statement, questionId: typeof entry.questionId === 'string' ? entry.questionId : null });
  }
  return rows;
}

const adminBase = (assetId: string): string => `${PHOTO_MODEL_ROUTE_PREFIX}/admin/assets/${assetId}/photo-model`;

function versionView(version: PhotoModelVersionRow, openQuestions: number): AdminPhotoModelVersionView {
  return {
    id: version.id, n: version.n, parentVersionId: version.parentVersionId, origin: version.origin, layer: version.layer, status: version.status,
    failureCode: version.failureCode, createdAt: version.createdAt.toISOString(), renderedAt: version.renderedAt?.toISOString() ?? null,
    acceptedAt: version.acceptedAt?.toISOString() ?? null, assetId: version.assetId,
    band: version.status === 'READY' ? vendorBandOf(vendorChecksOf(version.checks), openQuestions) : null,
    ...(version.layer === 'FRAME' ? { ranAs: versionRanAsOf(version) } : {}),
    ...(version.unnamedDrift ? { unnamedDrift: true as const } : {}),
  };
}

function questionView(question: QuestionRow): AdminQuestionView {
  const params: Record<string, number | boolean> = {};
  if (isObject(question.params)) for (const [key, value] of Object.entries(question.params)) if (typeof value === 'number' || typeof value === 'boolean') params[key] = value;
  return {
    id: question.id, versionId: question.versionId, source: question.source, code: question.code, kind: question.kind, options: question.options,
    text: question.source === 'MODEL' ? question.text : null, params, status: question.status, answer: question.answer ?? null,
    answeredAt: question.answeredAt?.toISOString() ?? null,
  };
}

export function adminPhotoModelOf(input: {
  assetId: string; run: PhotoModelRunRow; acceptedVersionId: string; versions: readonly PhotoModelVersionRow[]; corrections: readonly CorrectionRow[];
  questions: readonly QuestionRow[]; filesDueAt: Date | null; canViewFiles: boolean;
  /** Review minor 1: THIS asset's accept (its own record), and whether the version still names this asset. */
  accept?: { linked: boolean; acceptance: unknown; acceptedById: string | null };
}): AdminPhotoModelView | null {
  const accepted = input.versions.find((version) => version.id === input.acceptedVersionId);
  if (!accepted) return null;
  const open = (versionId: string) => input.questions.filter((question) => question.versionId === versionId && question.status === 'OPEN').length;
  const checks = adminChecksOf(accepted.checks);
  const filesThere = !accepted.filesPurged && input.run.purgedAt === null;
  const renders = filesThere ? (parseRenders(accepted.renders, accepted) ?? []) : [];
  return {
    run: {
      id: input.run.id, status: input.run.status, failureCode: input.run.failureCode, createdAt: input.run.createdAt.toISOString(),
      finishedAt: input.run.finishedAt?.toISOString() ?? null, roundsUsed: input.run.roundsUsed, filesDeleteAt: input.filesDueAt?.toISOString() ?? null,
      purgeGraceSeconds: PHOTO_MODEL_PURGE_GRACE_SECONDS, filesPurged: !filesThere,
    },
    acceptedVersion: {
      ...versionView(accepted, open(accepted.id)),
      checks,
      uncheckedLayers: [...new Set(checks.filter((row) => row.level === 'NOT_CHECKED').map((row) => row.layer))],
      flags: checks.filter((row) => row.level === 'FAIL' || row.level === 'FLAG'),
      acceptance: (input.accept ? input.accept.acceptance : accepted.acceptance) ?? null,
      acceptedFails: acceptedFailsOf(input.accept ? input.accept.acceptance : accepted.acceptance),
      acceptedById: (input.accept ? input.accept.acceptedById : accepted.acceptedById) ?? null,
      linked: input.accept?.linked ?? true,
      renders: PHOTO_MODEL_VIEWS.filter((view) => renders.some((render) => render.view === view)).map((view) => ({ view, path: `${adminBase(input.assetId)}/renders/${view}` })),
      glbPath: filesThere && accepted.glbKey ? `${adminBase(input.assetId)}/glb` : null,
    },
    versions: [...input.versions].sort((a, b) => b.n - a.n).map((version) => versionView(version, open(version.id))),
    rounds: vendorRoundsOf(input.run, input.versions, input.corrections, input.questions.filter((question) => question.status === 'ANSWERED')),
    questions: input.questions.map(questionView),
    aiNote: { state: 'NONE', reason: 'NOT_IN_THIS_SLICE' },
    canViewFiles: input.canViewFiles,
  };
}
