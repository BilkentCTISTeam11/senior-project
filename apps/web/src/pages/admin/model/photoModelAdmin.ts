import {
  answerValueOf, checkIsTeam, checkReasonOf, checkSourcesOf, PHOTO_MODEL_ACCEPT_WIRE, PHOTO_MODEL_CHECK_ACTIONS, PHOTO_MODEL_CHECK_LEVELS, PHOTO_MODEL_VIEWS,
  type PhotoModelAnswerValue, type PhotoModelCheckLevel, type PhotoModelCheckSource, type PhotoModelFrameReason, type PhotoModelRanAs, type PhotoModelRound, photoModelRoundsOf,
  type PhotoModelView, plainModelText,
} from '../../../vendor/photoModel.api';

/**
 * OC-10a part 10: the `photoModel` block of `GET admin/assets/:id` (`apps/api/src/photo-model/admin-projection.ts`),
 * rebuilt from the fields this card shows. Unlike the vendor's view it carries the check table's detail and the
 * vendor's acceptance; like it, every word of a person or of the model is plain text, every code a word, and every file
 * link a route of this API under this asset (anything else is never requested). No number that reads as a score is kept:
 * a detail key that names a score, a cost or tokens is dropped (OC-00 rules 11 and 21), and the version band is not read.
 */

const record = (value: unknown): Record<string, unknown> | null =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
const WORD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const word = (value: unknown): string | null => (typeof value === 'string' && WORD.test(value) ? value : null);
const id = (value: unknown): string | null => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(value) ? value : null);
const date = (value: unknown): string | null => (typeof value === 'string' && Number.isFinite(Date.parse(value)) ? value : null);
const count = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null);
const words = (value: unknown): string[] => [...new Set((Array.isArray(value) ? value : []).flatMap((entry) => word(entry) ?? []))];
/** Keys of a check's detail that could read as a verdict or a price: never shown. */
const NOT_SHOWN = /score|cost|usd|token|price|rating/i;

export interface AdminDetailEntry {
  key: string;
  /** Plain text of the value: a number, true/false, a capped string, or a short list of them. */
  value: string;
}
export interface AdminPhotoModelCheck {
  code: string;
  layer: string;
  level: PhotoModelCheckLevel;
  question: boolean;
  reshoot: boolean;
  independent: string | null;
  calibrated: boolean | null;
  detail: AdminDetailEntry[];
  /**
   * A FAIL that is a fault of ours, which the vendor could only accept as it is (the vendor's TEAM action): the row's own
   * action when the API sends one (`PHOTO_MODEL_ACCEPT_WIRE.checkAction`), else derived as the API derives it (`checkIsTeam`).
   */
  team: boolean;
  /** Part 8 review: the row's frame reason, as the vendor read it (`checkReasonOf`; derived from the detail when not sent). */
  reason?: PhotoModelFrameReason;
  /** Part 8 review: the row's sources, as the vendor read them (`checkSourcesOf`; derived from the detail when not sent). */
  sources?: PhotoModelCheckSource[];
}
export interface AdminPhotoModelVersion {
  id: string;
  n: number;
  parentVersionId: string | null;
  origin: string | null;
  layer: string | null;
  status: string | null;
  createdAt: string | null;
  acceptedAt: string | null;
  assetId: string | null;
  /**
   * Part 8 review: on a version of layer FRAME, how it ran, when the API sends it (the admin projection's `versionView` sends
   * `versionRanAsOf` since 7f612a16; its rounds carry theirs through `vendorRoundsOf`).
   */
  ranAs?: PhotoModelRanAs;
  /**
   * OC-17 part A5 review (3): a forced DETAILED revision in which more than one part changed without being named
   * (`buildReport.revision.unnamedDrift`); admin only, never shown to a vendor.
   */
  unnamedDrift?: true;
}
/**
 * What a CONFIRMED row's stored statement says, allow-listed (`PHOTO_MODEL_ACCEPT_WIRE.statement`): "the product is like
 * this", "accepted as it is" (a fault of ours), any other value (`OTHER`), or none stored (null).
 */
export type AdminAcceptStatement = 'PRODUCT_IS_LIKE_THIS' | 'ACCEPTED_AS_IS' | 'OTHER' | null;
export interface AdminAcceptedFail {
  code: string;
  by: 'ANSWERED' | 'CONFIRMED' | null;
  questionId: string | null;
  statement: AdminAcceptStatement;
}
export interface AdminPhotoModelQuestion {
  id: string;
  versionId: string | null;
  source: 'CHECK' | 'MODEL' | null;
  code: string | null;
  /** A MODEL question's sentence, untrusted plain text. */
  text: string | null;
  status: string | null;
  answer: PhotoModelAnswerValue | null;
  answeredAt: string | null;
}
export interface AdminPhotoModel {
  run: {
    status: string | null;
    failureCode: string | null;
    createdAt: string | null;
    finishedAt: string | null;
    roundsUsed: number | null;
    filesDeleteAt: string | null;
    purgeGraceSeconds: number | null;
    filesPurged: boolean;
  };
  accepted: AdminPhotoModelVersion & {
    checks: AdminPhotoModelCheck[];
    uncheckedLayers: string[];
    flags: AdminPhotoModelCheck[];
    acceptance: { acceptedById: string | null; at: string | null; fails: AdminAcceptedFail[]; comparedLayers: string[] } | null;
    acceptedById: string | null;
    /**
     * False when the version was accepted again since and names a newer asset (`admin-projection.ts`): this asset can then
     * be neither approved (409 PHOTO_MODEL_NOT_LINKED) nor retried. True when the API says so or does not say.
     */
    linked: boolean;
    renders: { view: PhotoModelView; apiPath: string }[];
    glbApiPath: string | null;
  };
  versions: AdminPhotoModelVersion[];
  rounds: PhotoModelRound[];
  questions: AdminPhotoModelQuestion[];
  aiNote: { state: string | null; reason: string | null };
  canViewFiles: boolean;
}

/** A file route of this asset's photo model, as a path for `apiBlob`; null for anything else (another asset, a host, a storage link). */
export function adminPhotoModelFilePath(value: unknown, assetId: string, kind: 'glb' | PhotoModelView): string | null {
  if (typeof value !== 'string' || !/^[0-9a-fA-F-]{8,64}$/.test(assetId)) return null;
  const expected = kind === 'glb' ? `/api/v1/admin/assets/${assetId}/photo-model/glb` : `/api/v1/admin/assets/${assetId}/photo-model/renders/${kind}`;
  return value === expected ? expected.slice('/api/v1'.length) : null;
}

function plainValue(value: unknown): string | null {
  if (typeof value === 'number' && Number.isFinite(value)) return String(Math.round(value * 1000) / 1000);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return plainModelText(value, 120);
  if (Array.isArray(value)) {
    const items = value.slice(0, 12).flatMap((item) => (typeof item === 'object' && item !== null ? [] : plainValue(item) ?? []));
    return items.length > 0 ? items.join(', ') + (value.length > 12 ? ', …' : '') : null;
  }
  return null;
}

/**
 * The stored frame layer's word as the vendor's reason (the API's `vendorFrameReasonOf`, `FRAME_REASON`): the admin projection
 * sends the row's raw detail, not the vendor's reading, so the card reads it the same way (`serverParsers.test.ts` holds the
 * two together). An unknown word is NOT_MEASURED, as there.
 */
const FRAME_REASON: Readonly<Record<string, PhotoModelFrameReason>> = {
  // Plan rule 32(f): the stored scan reasons read NOT_MEASURED, as in the API.
  NO_SCAN: 'NOT_MEASURED', LANDMARKS_BLOCKED: 'NOT_MEASURED', FEW_FEET: 'NOT_MEASURED', NO_FRAME: 'NOT_THIN_FRAME', BAR_TOO_THICK: 'NOT_THIN_FRAME',
  CALL_FAILED: 'FRAME_LAYER_FAILED', ANSWER_UNUSABLE: 'FRAME_LAYER_FAILED', NO_BARS: 'FRAME_LAYER_FAILED', DID_NOT_BUILD: 'FRAME_LAYER_FAILED',
  INPUT_TOO_LARGE: 'FRAME_LAYER_FAILED', MAP_FAILED: 'FRAME_LAYER_FAILED', RETRIES_USED: 'FRAME_LAYER_FAILED',
  BUDGET: 'BUDGET', PRODUCT_CAPPED: 'PRODUCT_LIMIT', FEET_UNMATCHED: 'FEET_UNMATCHED', NOT_RUN: 'NOT_MEASURED',
  // OC-10a part 8b (the frame against the photos), as in the API.
  ONE_VIEW: 'FRAME_LAYER_FAILED', BARS_REFUSED: 'NOT_MEASURED',
};
export function adminFrameReasonOf(detail: unknown): PhotoModelFrameReason {
  const found = record(detail);
  const value = found ? (typeof found.frameLayer === 'string' ? found.frameLayer : found.reason) : null;
  return (typeof value === 'string' && Object.hasOwn(FRAME_REASON, value) ? FRAME_REASON[value] : undefined) ?? 'NOT_MEASURED';
}
/** The causes of a COUNT_DIFFERS or PARTS_REMOVED row from its raw detail (the API's `vendorCheckSourcesOf`). */
export function adminCheckSourcesOf(code: string, detail: unknown): PhotoModelCheckSource[] {
  const found = record(detail);
  if (!found) return [];
  if (code === 'COUNT_DIFFERS') {
    const sources: PhotoModelCheckSource[] = [];
    const counted: unknown[] = Array.isArray(found.counted) ? found.counted : [];
    for (const entry of counted.flatMap((item): Record<string, unknown>[] => { const counts = record(item); return counts ? [counts] : []; })) {
      if (entry.source === 'VENDOR' && typeof entry.stated === 'number' && entry.built !== entry.stated) sources.push('STATED');
      if (entry.source === 'SCAN' && typeof entry.scanFeet === 'number' && typeof entry.built === 'number' && entry.built < entry.scanFeet) sources.push('SCAN');
    }
    return (['STATED', 'SCAN'] as const).filter((source) => sources.includes(source));
  }
  if (code === 'PARTS_REMOVED') {
    const bars = record(found.frameBars);
    return [
      ...(typeof found.count === 'number' && found.count > 0 ? ['PARTS' as const] : []),
      ...(bars && bars.drafted !== true ? ['FRAME_BARS' as const] : []),
      ...(bars && bars.drafted === true ? ['FRAME_BARS_DRAFTED' as const] : []),
    ];
  }
  return [];
}

function checkOf(value: unknown): AdminPhotoModelCheck | null {
  const row = record(value);
  const code = word(row?.code);
  const layer = word(row?.layer);
  const level = PHOTO_MODEL_CHECK_LEVELS.find((known) => known === row?.level) ?? null;
  if (!row || !code || !layer || !level) return null;
  const detail: AdminDetailEntry[] = [];
  for (const [key, entry] of Object.entries(record(row.detail) ?? {}).slice(0, 16)) {
    if (!WORD.test(key) || NOT_SHOWN.test(key)) continue;
    const shown = plainValue(entry);
    if (shown !== null) detail.push({ key, value: shown });
  }
  const reshoot = row.reshoot === true;
  const action = PHOTO_MODEL_CHECK_ACTIONS.find((known) => known === row[PHOTO_MODEL_ACCEPT_WIRE.checkAction]) ?? null;
  // Part 8 review: the vendor's reason and sources, as sent when the API sends them, else read from the raw detail as the
  // vendor projection reads it, so the sentence beside the code is the one the vendor saw (OC-00 rule 23 (b)).
  // Review of bee8df2b: `admin-projection.ts` (`adminChecksOf`) sends the vendor's `reason` and `sources` on its rows (since
  // 7f612a16): the sent closed words win; the derivation is only the fallback
  // for a server that does not send them.
  const reason = checkReasonOf({ code, level }, row.reason ?? (code === 'FRAME_UNMEASURED' && level === 'NOT_CHECKED' ? adminFrameReasonOf(row.detail) : undefined));
  const sources = checkSourcesOf({ code, level }, row.sources ?? adminCheckSourcesOf(code, row.detail));
  return {
    code, layer, level, question: row.question === true, reshoot, independent: word(row.independent),
    calibrated: typeof row.calibrated === 'boolean' ? row.calibrated : null, detail,
    team: level === 'FAIL' && checkIsTeam({ code, layer, level, reshoot, action }),
    ...(reason ? { reason } : {}), ...(sources ? { sources } : {}),
  };
}

/** A stored statement, allow-listed (`AdminAcceptStatement`). */
function statementOf(value: unknown): AdminAcceptStatement {
  if (value === undefined || value === null) return null;
  const { productIsLikeThis, acceptedAsIs } = PHOTO_MODEL_ACCEPT_WIRE.statement;
  return value === productIsLikeThis ? 'PRODUCT_IS_LIKE_THIS' : value === acceptedAsIs ? 'ACCEPTED_AS_IS' : 'OTHER';
}

function versionOf(value: unknown): AdminPhotoModelVersion | null {
  const version = record(value);
  const versionId = id(version?.id);
  const n = count(version?.n);
  if (!version || n === null) return null;
  return {
    id: versionId ?? `n${n}`, n, parentVersionId: id(version.parentVersionId), origin: word(version.origin), layer: word(version.layer), status: word(version.status),
    createdAt: date(version.createdAt), acceptedAt: date(version.acceptedAt), assetId: id(version.assetId),
    ...(version.layer === 'FRAME' && (version.ranAs === 'FRAME' || version.ranAs === 'PARTS') ? { ranAs: version.ranAs } : {}),
    ...(version.unnamedDrift === true ? { unnamedDrift: true as const } : {}),
  };
}

/**
 * The acceptance record. Its fails come from the block's own checked list (`PHOTO_MODEL_ACCEPT_WIRE.acceptedFails`) when the
 * API sends one, else from the record's `fails`.
 */
function acceptanceOf(value: unknown, acceptedFails: unknown): AdminPhotoModel['accepted']['acceptance'] {
  const acceptance = record(value);
  if (!acceptance) return null;
  const source = Array.isArray(acceptedFails) ? acceptedFails : Array.isArray(acceptance.fails) ? acceptance.fails : [];
  const fails = source.flatMap((item): AdminAcceptedFail[] => {
    const entry = record(item);
    const code = word(entry?.code);
    if (!entry || !code) return [];
    return [{
      code, by: entry.by === 'ANSWERED' || entry.by === 'CONFIRMED' ? entry.by : null, questionId: id(entry.questionId),
      statement: statementOf(entry[PHOTO_MODEL_ACCEPT_WIRE.statementField]),
    }];
  });
  return { acceptedById: id(acceptance.acceptedById), at: date(acceptance.at), fails, comparedLayers: words(acceptance.comparedLayers) };
}

function questionOf(value: unknown): AdminPhotoModelQuestion | null {
  const question = record(value);
  const questionId = id(question?.id);
  if (!question || !questionId) return null;
  const source = question.source === 'CHECK' || question.source === 'MODEL' ? question.source : null;
  return {
    id: questionId, versionId: id(question.versionId), source, code: word(question.code), text: source === 'MODEL' ? plainModelText(question.text) : null,
    status: word(question.status), answer: answerValueOf(question.answer), answeredAt: date(question.answeredAt),
  };
}

/** The block as it came over the wire for asset `assetId`; null when it is not one (the card then says it cannot be read). */
export function adminPhotoModelOf(value: unknown, assetId: string): AdminPhotoModel | null {
  const block = record(value);
  const run = record(block?.run);
  const accepted = record(block?.acceptedVersion);
  const version = versionOf(accepted);
  if (!block || !run || !accepted || !version) return null;
  const renders: AdminPhotoModel['accepted']['renders'] = [];
  for (const item of Array.isArray(accepted.renders) ? accepted.renders : []) {
    const render = record(item);
    const view = PHOTO_MODEL_VIEWS.find((known) => known === render?.view) ?? null;
    const apiPath = view ? adminPhotoModelFilePath(render?.path, assetId, view) : null;
    if (view && apiPath && !renders.some((known) => known.view === view)) renders.push({ view, apiPath });
  }
  const checks = (Array.isArray(accepted.checks) ? accepted.checks : []).flatMap((row) => checkOf(row) ?? []);
  return {
    run: {
      status: word(run.status), failureCode: word(run.failureCode), createdAt: date(run.createdAt), finishedAt: date(run.finishedAt), roundsUsed: count(run.roundsUsed),
      filesDeleteAt: date(run.filesDeleteAt), purgeGraceSeconds: count(run.purgeGraceSeconds), filesPurged: run.filesPurged === true,
    },
    accepted: {
      ...version,
      checks,
      uncheckedLayers: words(accepted.uncheckedLayers),
      flags: (Array.isArray(accepted.flags) ? accepted.flags : []).flatMap((row) => checkOf(row) ?? []),
      acceptance: acceptanceOf(accepted.acceptance, accepted[PHOTO_MODEL_ACCEPT_WIRE.acceptedFails]),
      acceptedById: id(accepted.acceptedById),
      linked: accepted.linked !== false,
      renders: PHOTO_MODEL_VIEWS.flatMap((view) => renders.find((render) => render.view === view) ?? []),
      glbApiPath: adminPhotoModelFilePath(accepted.glbPath, assetId, 'glb'),
    },
    versions: (Array.isArray(block.versions) ? block.versions : []).flatMap((entry) => versionOf(entry) ?? []),
    rounds: photoModelRoundsOf(block.rounds),
    questions: (Array.isArray(block.questions) ? block.questions : []).flatMap((entry) => questionOf(entry) ?? []),
    aiNote: { state: word(record(block.aiNote)?.state), reason: word(record(block.aiNote)?.reason) },
    canViewFiles: block.canViewFiles === true,
  };
}
