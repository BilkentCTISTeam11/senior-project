/**
 * M9-4 P1c: the proposal v1 shape the editor reads (the matcher's `proposal.ts`, spec 11.6) and its defensive parser.
 * Ids, scores and room-local numbers only. A proposal this build does not understand (another version, a shape that
 * does not parse) is `null`: the editor then shows no match UI and never crashes.
 */
export type MatchTier = 'AUTO' | 'CHOOSE' | 'GENERIC' | 'KEEP';
export type MatchKind = 'replace' | 'question' | 'kitchen-config';
export type MatchState = 'accepted' | 'swapped' | 'kept' | 'answered' | 'reverted';

export const MATCH_TIERS: readonly MatchTier[] = ['AUTO', 'CHOOSE', 'GENERIC', 'KEEP'];
export const MATCH_KINDS: readonly MatchKind[] = ['replace', 'question', 'kitchen-config'];
export const MATCH_STATES: readonly MatchState[] = ['accepted', 'swapped', 'kept', 'answered', 'reverted'];

export interface MatchCandidate {
  productId: string;
  score: number;
  sizeDeltaCm: { w: number; d: number; h: number };
  fits: boolean;
}

export interface MatchConflict {
  rule: 'R1' | 'R2';
  decision: 'decided' | 'question';
  chosen: string | null;
  default: string | null;
  alternatives: string[];
  members: string[];
}

export interface MatchEntry {
  capturedId: string;
  groupId: string | null;
  kind: MatchKind;
  tier: MatchTier;
  approximate: boolean;
  basis: 'photo' | 'size';
  candidates: MatchCandidate[];
  generic: { templateId: string } | null;
  conflict: MatchConflict | null;
  question: { key: string; options: string[] } | null;
  mergedInto: string | null;
  place: { x: number; z: number; width: number; members: string[] } | null;
  reasonCode: string;
  reasonTr: string;
}

/** M9-4 P2: the proposal for one door or window of the room (additive `openings[]` of proposal v1). */
export type OpeningStyleSuggestion = 'SINGLE' | 'DOUBLE' | 'GLAZED';
/** What picking the product changes on the room's opening; empty = nothing. */
export type OpeningRoomEdit = 'SIZE' | 'SILL' | 'OFFSET' | 'SWING';
export interface MatchOpeningCandidate {
  productId: string;
  fit: 'EXACT' | 'FIT';
  dWidthCm: number;
  dHeightCm: number;
  operation: string;
  edits: OpeningRoomEdit[];
}
export interface MatchOpening {
  /** The decision id: `o-` + the opening id. */
  key: string;
  openingId: string;
  type: 'DOOR' | 'WINDOW';
  kind: string;
  widthCm: number;
  heightCm: number;
  sillCm: number;
  finish: { style: OpeningStyleSuggestion; reasonCode: string; reasonTr: string } | null;
  candidates: MatchOpeningCandidate[];
  reasonCode: string;
  reasonTr: string;
}

export interface MatchProposal {
  version: 1;
  roomId: string;
  docHash: string;
  pass: 'SIZE' | 'PHOTO';
  entries: MatchEntry[];
  /** Doors and windows (P2); empty for a proposal of an older matcher. */
  openings: MatchOpening[];
}

export interface MatchDecisionEntry {
  state: MatchState;
  productId?: string;
  answer?: string;
  at: string;
}

/** The merged review state of one design (API 2.4). */
export interface MatchDesignDecisions {
  applied?: { runId: string; applyId: string; at: string; designVersion: number };
  entries: Record<string, MatchDecisionEntry>;
}

/** `GET /rooms/:id/match` `designs`: the review state by design id. */
export type MatchDecisions = Record<string, MatchDesignDecisions>;

export type MatchRunStatus = 'QUEUED' | 'RUNNING' | 'READY' | 'PARTIAL' | 'FAILED' | 'SUPERSEDED';

export interface MatchRun {
  id: string;
  pass: 'SIZE' | 'PHOTO';
  status: MatchRunStatus;
  matcherVersion: string;
  errorCode: string | null;
  proposal: unknown;
  createdAt: string;
  finishedAt: string | null;
}

export interface MatchResponse {
  stale: boolean;
  designs: unknown;
  run: MatchRun | null;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function parseCandidate(v: unknown): MatchCandidate | null {
  if (!isRecord(v) || !str(v.productId, 64) || !num(v.score) || typeof v.fits !== 'boolean') return null;
  const d = v.sizeDeltaCm;
  if (!isRecord(d) || !num(d.w) || !num(d.d) || !num(d.h)) return null;
  return { productId: v.productId, score: v.score, fits: v.fits, sizeDeltaCm: { w: d.w, d: d.d, h: d.h } };
}

const strings = (v: unknown, max = 16): string[] | null =>
  Array.isArray(v) && v.length <= max && v.every((s) => str(s, 64)) ? (v as string[]) : null;

function parseEntry(v: unknown): MatchEntry | null {
  if (!isRecord(v) || !str(v.capturedId, 64)) return null;
  if (!MATCH_TIERS.includes(v.tier as MatchTier) || !MATCH_KINDS.includes(v.kind as MatchKind)) return null;
  if (!Array.isArray(v.candidates) || v.candidates.length > 3) return null;
  const candidates: MatchCandidate[] = [];
  for (const c of v.candidates) {
    const parsed = parseCandidate(c);
    if (!parsed) return null;
    candidates.push(parsed);
  }
  let conflict: MatchConflict | null = null;
  if (v.conflict != null) {
    const c = v.conflict;
    const alternatives = isRecord(c) ? strings(c.alternatives) : null;
    const members = isRecord(c) ? strings(c.members) : null;
    if (!isRecord(c) || (c.rule !== 'R1' && c.rule !== 'R2') || (c.decision !== 'decided' && c.decision !== 'question') || !alternatives || !members) return null;
    conflict = {
      rule: c.rule,
      decision: c.decision,
      chosen: typeof c.chosen === 'string' ? c.chosen : null,
      default: typeof c.default === 'string' ? c.default : null,
      alternatives,
      members,
    };
  }
  let question: MatchEntry['question'] = null;
  if (v.question != null) {
    const options = isRecord(v.question) ? strings(v.question.options) : null;
    if (!isRecord(v.question) || !str(v.question.key, 64) || !options) return null;
    question = { key: v.question.key, options };
  }
  let place: MatchEntry['place'] = null;
  if (v.place != null) {
    const p = v.place;
    const members = isRecord(p) ? strings(p.members, 64) : null;
    if (!isRecord(p) || !num(p.x) || !num(p.z) || !num(p.width) || !members) return null;
    place = { x: p.x, z: p.z, width: p.width, members };
  }
  let generic: MatchEntry['generic'] = null;
  if (v.generic != null) {
    if (!isRecord(v.generic) || !str(v.generic.templateId, 64)) return null;
    generic = { templateId: v.generic.templateId };
  }
  return {
    capturedId: v.capturedId,
    groupId: typeof v.groupId === 'string' ? v.groupId : null,
    kind: v.kind as MatchKind,
    tier: v.tier as MatchTier,
    approximate: v.approximate === true,
    basis: v.basis === 'photo' ? 'photo' : 'size',
    candidates,
    generic,
    conflict,
    question,
    mergedInto: typeof v.mergedInto === 'string' ? v.mergedInto : null,
    place,
    reasonCode: typeof v.reasonCode === 'string' ? v.reasonCode : '',
    reasonTr: typeof v.reasonTr === 'string' ? v.reasonTr.slice(0, 200) : '',
  };
}

const STYLES: readonly string[] = ['SINGLE', 'DOUBLE', 'GLAZED'];
const EDITS: readonly string[] = ['SIZE', 'SILL', 'OFFSET', 'SWING'];

function parseOpening(v: unknown): MatchOpening | null {
  if (!isRecord(v) || !str(v.key, 64) || !str(v.openingId, 64) || (v.type !== 'DOOR' && v.type !== 'WINDOW')) return null;
  if (!num(v.widthCm) || !num(v.heightCm) || !num(v.sillCm) || !Array.isArray(v.candidates) || v.candidates.length > 3) return null;
  const candidates: MatchOpeningCandidate[] = [];
  for (const c of v.candidates) {
    if (!isRecord(c) || !str(c.productId, 64) || (c.fit !== 'EXACT' && c.fit !== 'FIT') || !num(c.dWidthCm) || !num(c.dHeightCm) || !Array.isArray(c.edits) || c.edits.length > 4 || !c.edits.every((e) => EDITS.includes(e as string))) return null;
    candidates.push({ productId: c.productId, fit: c.fit, dWidthCm: c.dWidthCm, dHeightCm: c.dHeightCm, operation: typeof c.operation === 'string' ? c.operation.slice(0, 32) : '', edits: c.edits as OpeningRoomEdit[] });
  }
  let finish: MatchOpening['finish'] = null;
  if (v.finish != null) {
    if (!isRecord(v.finish) || !STYLES.includes(v.finish.style as string)) return null;
    finish = { style: v.finish.style as OpeningStyleSuggestion, reasonCode: typeof v.finish.reasonCode === 'string' ? v.finish.reasonCode : '', reasonTr: typeof v.finish.reasonTr === 'string' ? v.finish.reasonTr.slice(0, 200) : '' };
  }
  return {
    key: v.key, openingId: v.openingId, type: v.type, kind: typeof v.kind === 'string' ? v.kind : '', widthCm: v.widthCm, heightCm: v.heightCm, sillCm: v.sillCm,
    finish, candidates, reasonCode: typeof v.reasonCode === 'string' ? v.reasonCode : '', reasonTr: typeof v.reasonTr === 'string' ? v.reasonTr.slice(0, 200) : '',
  };
}

/** The proposal of a run, or null when it is absent, another version, or malformed. */
export function parseProposal(raw: unknown): MatchProposal | null {
  if (!isRecord(raw) || raw.version !== 1 || !str(raw.roomId, 64) || !str(raw.docHash, 64) || !Array.isArray(raw.entries) || raw.entries.length > 512) return null;
  const entries: MatchEntry[] = [];
  for (const e of raw.entries) {
    const parsed = parseEntry(e);
    if (!parsed) return null;
    entries.push(parsed);
  }
  // P2: a malformed opening is dropped on its own (never the whole proposal: the object rows stay usable).
  const openings = (Array.isArray(raw.openings) ? raw.openings.slice(0, 64) : []).flatMap((o) => { const parsed = parseOpening(o); return parsed ? [parsed] : []; });
  return { version: 1, roomId: raw.roomId, docHash: raw.docHash, pass: raw.pass === 'PHOTO' ? 'PHOTO' : 'SIZE', entries, openings };
}

/** The merged decisions of the API (2.4); anything malformed is dropped (an empty map is always safe). */
export function parseDecisions(raw: unknown): MatchDecisions {
  const out: MatchDecisions = {};
  if (!isRecord(raw)) return out;
  for (const [designId, value] of Object.entries(raw)) {
    if (!isRecord(value)) continue;
    const entries: Record<string, MatchDecisionEntry> = {};
    if (isRecord(value.entries)) {
      for (const [capturedId, e] of Object.entries(value.entries)) {
        if (capturedId === '__proto__' || !isRecord(e) || !MATCH_STATES.includes(e.state as MatchState)) continue;
        entries[capturedId] = {
          state: e.state as MatchState,
          ...(typeof e.productId === 'string' ? { productId: e.productId } : {}),
          ...(typeof e.answer === 'string' ? { answer: e.answer } : {}),
          at: typeof e.at === 'string' ? e.at : '',
        };
      }
    }
    const a = value.applied;
    const applied = isRecord(a) && str(a.runId, 64) && str(a.applyId, 64) && typeof a.at === 'string' && num(a.designVersion)
      ? { runId: a.runId, applyId: a.applyId, at: a.at, designVersion: a.designVersion }
      : undefined;
    out[designId] = { ...(applied ? { applied } : {}), entries };
  }
  return out;
}
