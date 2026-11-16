/**
 * M9-4 P1c (spec 2.2-2.4): the review state of a scan-to-editor proposal, one row per design (`room_match_design_state`). Pure functions:
 * defensive reading of the stored JSON, validation of a PATCH against the run's proposal, the merge, and the freshness test of the claim.
 * Only enum states, ids and an answer taken from the proposal are stored: no free text.
 */
export const DECISION_STATES = ['accepted', 'swapped', 'kept', 'answered', 'reverted'] as const;
export type DecisionState = (typeof DECISION_STATES)[number];

/** At most this many reviewed objects per design (the table also CHECKs 64 KB). */
export const MAX_DECISION_ENTRIES = 256;
export const PRODUCT_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export interface DecisionEntry {
  state: DecisionState;
  productId?: string;
  answer?: string;
  at: string;
}
export interface Claim {
  runId: string;
  applyId: string;
  at: string;
  designVersion: number;
}
export interface DesignState {
  applied?: Claim;
  entries: Record<string, DecisionEntry>;
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function readEntries(raw: unknown): Record<string, DecisionEntry> {
  const entries: Record<string, DecisionEntry> = {};
  if (!isRecord(raw)) return entries;
  for (const [capturedId, e] of Object.entries(raw)) {
    if (!isRecord(e) || !(DECISION_STATES as readonly unknown[]).includes(e.state) || typeof e.at !== 'string') continue;
    entries[capturedId] = {
      state: e.state as DecisionState,
      ...(typeof e.productId === 'string' ? { productId: e.productId } : {}),
      ...(typeof e.answer === 'string' ? { answer: e.answer } : {}),
      at: e.at,
    };
  }
  return entries;
}

export function readClaim(raw: unknown): Claim | undefined {
  return isRecord(raw) && typeof raw.runId === 'string' && typeof raw.applyId === 'string' && typeof raw.at === 'string' && typeof raw.designVersion === 'number'
    ? { runId: raw.runId, applyId: raw.applyId, at: raw.at, designVersion: raw.designVersion }
    : undefined;
}

export function readState(row: { applied: unknown; entries: unknown } | null | undefined): DesignState {
  const applied = readClaim(row?.applied);
  return { ...(applied ? { applied } : {}), entries: readEntries(row?.entries) };
}

export interface PatchEntry {
  capturedId: string;
  state: DecisionState;
  productId?: string | undefined;
  answer?: string | undefined;
}

interface Decidable { answers: Set<string>; candidates: Set<string> }

/** The objects (and, from P2, the doors and windows; from P3, the surface items) a proposal can be decided about: each question's accepted answers and each entry's candidate products. */
export function decidableObjects(proposal: unknown): Map<string, Decidable> {
  const out = new Map<string, Decidable>();
  const entries = isRecord(proposal) && Array.isArray(proposal.entries) ? proposal.entries : [];
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((o): o is string => typeof o === 'string') : []);
  for (const e of entries) {
    if (!isRecord(e) || typeof e.capturedId !== 'string') continue;
    const answers = new Set<string>([...(isRecord(e.question) ? strings(e.question.options) : []), ...(isRecord(e.conflict) ? strings(e.conflict.alternatives) : [])]);
    const candidates = new Set<string>(Array.isArray(e.candidates) ? e.candidates.flatMap((c) => (isRecord(c) && typeof c.productId === 'string' ? [c.productId] : [])) : []);
    if (isRecord(e.conflict)) for (const m of strings(e.conflict.members)) if (!out.has(m)) out.set(m, { answers: new Set(), candidates: new Set() });
    out.set(e.capturedId, { answers, candidates });
  }
  // M9-4 P2: the proposal's doors and windows are decided by their `key` (`o-<openingId>`): candidate products (an opening has no question until the glass type has a home).
  // A key that collides with an object id never overrides the object (the matcher skips such openings; this keeps a stored proposal safe too).
  const openings = isRecord(proposal) && Array.isArray(proposal.openings) ? proposal.openings : [];
  for (const o of openings) {
    if (!isRecord(o) || typeof o.key !== 'string' || out.has(o.key)) continue;
    out.set(o.key, {
      answers: new Set(),
      candidates: new Set(Array.isArray(o.candidates) ? o.candidates.flatMap((c) => (isRecord(c) && typeof c.productId === 'string' ? [c.productId] : [])) : []),
    });
  }
  // M9-4 P3: the proposal's surface items are decided by their `key` (`s-<itemId>`, 38 characters): candidate products only. States: `accepted` (placed with a
  // candidate or chipped-then-placed, no productId), `swapped` + one of that item's candidates, `kept` ("Gerek yok"), `reverted`; `answered` is refused (no question).
  // The same collision rule as the openings: a key already taken by an object or an opening is never overridden.
  const surface = isRecord(proposal) && Array.isArray(proposal.surface) ? proposal.surface : [];
  for (const i of surface) {
    if (!isRecord(i) || typeof i.key !== 'string' || out.has(i.key)) continue;
    out.set(i.key, {
      answers: new Set(),
      candidates: new Set(Array.isArray(i.candidates) ? i.candidates.flatMap((c) => (isRecord(c) && typeof c.productId === 'string' ? [c.productId] : [])) : []),
    });
  }
  return out;
}

/** The first problem with a PATCH body against the run's proposal, or null. */
export function patchProblem(proposal: unknown, entries: readonly PatchEntry[]): string | null {
  const decidable = decidableObjects(proposal);
  for (const e of entries) {
    const d = decidable.get(e.capturedId);
    if (!d) return 'capturedId is not in the proposal';
    if ((e.state === 'swapped') !== (e.productId !== undefined)) return 'productId goes with swapped only';
    if (e.productId !== undefined && (!PRODUCT_ID_RE.test(e.productId) || !d.candidates.has(e.productId))) return 'productId is not a candidate of this object';
    // `answered` always carries its answer; `accepted` / `swapped` may keep it (a curtain placed after "Evet" remembers which opening it brought, so an undo does not lose the answer).
    if (e.state === 'answered' && e.answer === undefined) return 'answer goes with answered only';
    if (e.answer !== undefined && e.state !== 'answered' && e.state !== 'accepted' && e.state !== 'swapped') return 'answer goes with answered only';
    if (e.answer !== undefined && !d.answers.has(e.answer)) return 'answer is not an option of the question';
  }
  return null;
}

/** `entries` with the PATCH merged in (later entries of one body win), or null when the per-design cap would be broken. */
export function mergeEntries(current: Record<string, DecisionEntry>, patch: readonly PatchEntry[], at: string): Record<string, DecisionEntry> | null {
  const next = { ...current };
  for (const e of patch) {
    next[e.capturedId] = { state: e.state, ...(e.productId !== undefined ? { productId: e.productId } : {}), ...(e.answer !== undefined ? { answer: e.answer } : {}), at };
  }
  return Object.keys(next).length > MAX_DECISION_ENTRIES ? null : next;
}

/** Fresh = the design holds nothing but the default ceiling spots of a new room and no replaced scan (the editor's `isFreshDesign`). */
export function isFreshScene(scene: unknown): boolean {
  if (!isRecord(scene)) return false;
  const items = Array.isArray(scene.items) ? scene.items : [];
  const lighting = isRecord(scene.lighting) ? scene.lighting : {};
  const defaults = new Set(Array.isArray(lighting.defaultSpotIds) ? lighting.defaultSpotIds : []);
  if (!items.every((i) => isRecord(i) && defaults.has(i.id))) return false;
  const edits = Array.isArray(scene.capturedEdits) ? scene.capturedEdits : [];
  return !edits.some((e) => isRecord(e) && e.replacedByItemId);
}
