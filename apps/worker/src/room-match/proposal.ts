import { type ApprovedThresholds, familyOf, isAutoByThreshold } from '@keyif/jobs';
import { pickProxyTemplate, type DetectedHint, type DetectedReason, type ProxyTemplate } from '@keyif/scene-engine';
import { isMatchOnlyCaptureKey, type CapturedObject } from '@keyif/scene-schema';
import type { Conflict, MatchObject } from './core/objects.js';
import type { OpeningProposal } from './core/openings.js';
import type { SurfaceProposal } from './core/surface.js';
import { dimsOf } from './core/objects.js';
import type { PlanGroup } from './core/plan.js';
import { memberSize, type AxisMask, type Candidate } from './core/score.js';
import { DETECTOR_MASKED_FITS_AUTO, maxAxisDeltaCm, passesSizeAuto, passesSizeAutoFits, sizeAutoAmbiguous } from './core/size-auto.js';

/**
 * The proposal JSON of a run (spec 3.7), version 1. Ids, scores and room-local numbers only: no photo bytes, no world coordinates, no product
 * name, no URL, no storage key. It never writes a design; the editor (P1c) reads it through `GET /rooms/:id/match`.
 *
 * Tiers: `AUTO` only when the owner's approved per-family table is live for this run (P1d-2: `input.auto`, owner accounts only) and the top candidate clears it under
 * the shared population predicate (photo basis with its own appearance score, fits at scale 1, not approximate, not match-only); otherwise never (spec 3.6). `CHOOSE`: a catalogue product at or above the
 * threshold that fits at the scanned size, or (`approximate: true`, owner answer Q2a) the best product below it, shown as "yaklasik". `GENERIC`: no
 * product, but a proxy template fits. `KEEP`: the box stays (`reasonCode` says why).
 */
export const PROPOSAL_VERSION = 1;

export type ProposalTier = 'AUTO' | 'CHOOSE' | 'GENERIC' | 'KEEP';
export type ProposalKind = 'replace' | 'question' | 'kitchen-config';

export interface ProposalCandidate {
  productId: string;
  score: number;
  /** Components that exist (null = not scored for this entry). `size` is the score at the scanned size (scale 1). */
  components: { category: number; appearance: number | null; colour: number | null; size: number; material: number | null };
  /** Product minus scanned box, in cm, in the orientation the score chose (a rotated product is already swapped). */
  sizeDeltaCm: { w: number; d: number; h: number };
  fits: boolean;
  /** Catalogue image that looked most like the scan (PHOTO runs). */
  imageId: string | null;
  colourDE: number | null;
}

export interface ProposalEntry {
  capturedId: string;
  groupId: string | null;
  kind: ProposalKind;
  tier: ProposalTier;
  /** True: the best product is below the threshold or does not fit (owner Q2a); one tap to change, no coloured box. */
  approximate?: true;
  basis: 'photo' | 'size';
  /** Only on `tier: 'AUTO'`: what earned it. 'photo': the owner's approved per-family table (P1d-2). 'size': the exact-size rule (ROOM_MATCH_SIZE_AUTO, owner decision 2026-11-15). */
  autoBasis?: 'photo' | 'size';
  /** Only with `autoBasis: 'size'`: other products of the same size exist (rank 2 within the margin); placed anyway (ROOM_MATCH_SIZE_AUTO_AMBIGUOUS). The UI says so. */
  autoAmbiguous?: true;
  /** Only with `autoBasis: 'size'` in mode `fits`: an axis is more than 3 cm / 5 % off the scanned box (the nearest-size product was placed). */
  autoLoose?: true;
  candidates: ProposalCandidate[];
  generic?: { templateId: string };
  /** R1 (hood or air conditioner) and R2 (chandelier or fan). `decision: 'decided'` (R1): the evidence clearly favoured `chosen`, no question is asked; `question`: the user chooses (`default` is null for R1: never a silent default). */
  conflict?: { rule: 'R1' | 'R2'; decision: 'decided' | 'question'; chosen: string | null; default: string | null; alternatives: string[]; members: string[]; evidence?: { term: string; value: number }[]; score?: number };
  question?: { key: string; options: string[] };
  /** A curtain box merged into another box of the same window: it takes the leader's choice. */
  mergedInto?: string;
  /** A merged curtain run: the leader's place along the wall (room-local x/z, metres). M9-7b: also a single curtain bound to a room opening (`members: [id]`); the box centre of a run centred on the opening. */
  place?: { x: number; z: number; width: number; members: string[] };
  /** M9-7b: a FLOOR detector box that stands on a raised level (`levelId` null = the room floor): the level the editor must place the product on instead of the box's saved y = 0. */
  level?: { levelId: string | null; y: number };
  /** M9-7b (R5, owner Q8 (a)): the second boxes of the same item; hidden with this entry when its product replaces it. */
  absorbs?: string[];
  /**
   * M9-7b: the measured axes of the scanned box, `[w, h, d]`, only when some axis was NOT measured (a detector box's default depth, a clamped size). The
   * matcher left an unmeasured axis out of `fits`, the size error and the w/d orientation choice; the editor must too (M9-7a front direction).
   * Absent: every axis was measured (RoomPlan and manual boxes, a corrected box).
   */
  axisMask?: [boolean, boolean, boolean];
  /** M9-7b: on a LOW-quality entry (`reasonCode: 'LOW_QUALITY'`), the first hint reason: the editor words it in the user's language (`reasonTr` stays the Turkish line). */
  lowReason?: DetectedReason;
  /** Why the box stays or why the tier is what it is (machine-readable). */
  reasonCode: string;
  reasonTr: string;
}

export interface MatchProposal {
  version: typeof PROPOSAL_VERSION;
  roomId: string;
  docHash: string;
  pass: 'SIZE' | 'PHOTO';
  entries: ProposalEntry[];
  /** M9-4 P2 (additive, version stays 1): one item per door or window of the room, with its finish suggestion, fitting products and glass question. Absent when the room has none or the matcher is older. */
  openings?: OpeningProposal[];
  /** M9-4 P3 (additive, version stays 1): one item per table or shelf item of a candidate class from the capture's detection summary, with size-only `approximate` candidates. Absent when the room has no summary or the matcher is older. */
  surface?: SurfaceProposal[];
}

/** M9-7b S1c: the curtain question of the review sheet (`question.key`) and its answers; the API validates an answer against the entry's options. */
export const CURTAIN_QUESTION_KEY = 'curtain-behind';
export const CURTAIN_QUESTION_OPTIONS = ['window', 'balcony-door', 'none'] as const;

export interface DemotedObject { id: string; reasonCode: 'R3' | 'R4' | 'R5' | 'R1_AC_DUPLICATE'; reasonTr: string }

/** The Turkish word for the first hint reason of a LOW entry (shown after "Yaklaşık: kutu eksik görüldü"). */
export const LOW_REASON_TR: Readonly<Record<DetectedReason, string>> = {
  FRAGMENT: 'parça', CLAMPED_W: 'ölçü sınırda', CLAMPED_H: 'ölçü sınırda', CLAMPED_D: 'ölçü sınırda', NO_OPENING: 'pencere yok', INSIDE_ROOMPLAN: 'başka eşyanın içinde',
  STRADDLES_LEVEL: 'seki kenarında', LIFTED_TO_LEVEL: 'sekide', PAST_WALL_END: 'duvardan taşıyor', LOW_SCORE: 'az görüldü', FEW_OBS: 'az görüldü', DUPLICATE: 'ikinci kutu',
};

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const maxAbsDelta = (d: { w: number; d: number; h: number }, mask?: AxisMask) =>
  Math.max(mask && !mask[0] ? 0 : Math.abs(d.w), mask && !mask[2] ? 0 : Math.abs(d.d), mask && !mask[1] ? 0 : Math.abs(d.h));

function candidateOf(c: Candidate, dims: readonly [number, number, number], mask?: AxisMask): ProposalCandidate {
  const ms = memberSize(dims, c.ev, mask);
  return {
    productId: c.productId,
    score: c.score,
    components: { category: c.components.category, appearance: c.components.appearance, colour: c.components.colour, size: r3(ms.rawScore), material: c.components.material },
    sizeDeltaCm: ms.deltaCm,
    // A box with no measured axis says nothing about its size, so nothing "fits" it (the scorer's vacuous `true` is not a claim): false.
    fits: mask?.every((measured) => !measured) ? false : c.components.fitsRaw,
    imageId: c.imageId,
    colourDE: c.components.colourDE,
  };
}

function reasonFor(tier: ProposalTier, g: PlanGroup, top: ProposalCandidate | undefined, approximate: boolean, mask?: AxisMask): { code: string; tr: string } {
  // The difference named in the text is over the measured axes: an AC's default depth is not "42 cm off".
  const delta = top ? maxAbsDelta(top.sizeDeltaCm, mask) : 0;
  const sizeNote = top && delta >= 2 ? `; ölçü ${Math.round(delta)} cm farklı` : '';
  const basis = g.scoredWithPhoto ? 'fotoğraf, ölçü ve renk karşılaştırıldı' : 'fotoğraf yok: sadece ölçü ve renk';
  if (tier === 'CHOOSE' && approximate && g.low?.length) return { code: 'LOW_QUALITY', tr: `Yaklaşık: kutu eksik görüldü · ${LOW_REASON_TR[g.low[0]!]}` };
  if (tier === 'CHOOSE' && approximate) return { code: g.reason.startsWith('best score') ? 'BELOW_THRESHOLD' : 'DOES_NOT_FIT', tr: `Yaklaşık: en yakın ürün (${basis})${sizeNote}` };
  if (tier === 'CHOOSE') return { code: 'MATCH', tr: `${basis[0]!.toUpperCase()}${basis.slice(1)}${sizeNote}` };
  if (tier === 'GENERIC') return { code: 'GENERIC_TEMPLATE', tr: 'Uygun ürün yok: genel model' };
  if (g.reason.startsWith('no photo and no photographed curtain')) return { code: 'CURTAIN_NO_PHOTO', tr: 'Perde için fotoğraf yok: kutu kalsın' };
  if (g.reason.startsWith('no compatible')) return { code: 'NO_PRODUCT', tr: 'Katalogda uygun ürün yok: kutu kalsın' };
  return { code: 'KEEP_BOX', tr: 'Kutu kalsın' };
}

export interface ProposalInput {
  roomId: string;
  docHash: string;
  pass: 'SIZE' | 'PHOTO';
  /** The objects that went through the plan (R3/R4 demotions are not in it). */
  objects: readonly MatchObject[];
  captured: ReadonlyMap<string, CapturedObject>;
  plan: readonly PlanGroup[];
  conflicts: readonly Conflict[];
  kitchen: ReadonlyMap<string, { reason: string; adjacentTo: string[] }>;
  demoted: readonly DemotedObject[];
  templates: readonly ProxyTemplate[];
  /** P1d-2: the owner's approved thresholds, already checked for this version, embedder and account by the plumbing. Absent: no AUTO. */
  auto?: { thresholds: ApprovedThresholds; userId: string; matcherVersion: string };
  /** ROOM_MATCH_SIZE_AUTO: an entry of the size basis that passes `passesSizeAuto` becomes AUTO with `autoBasis: 'size'` (never in a family that has an approved PHOTO table for this account). */
  sizeAuto?: boolean;
  /** ROOM_MATCH_SIZE_AUTO_AMBIGUOUS (with `sizeAuto`): the rank-2 margin is not required; the entry is marked `autoAmbiguous` when it was within it. */
  sizeAutoAmbiguous?: boolean;
  /** ROOM_MATCH_SIZE_AUTO_MODE=fits: AUTO for every non-approximate entry whose best candidate fits (`passesSizeAutoFits`); marks `autoLoose` beyond the exact bars. */
  sizeAutoFits?: boolean;
  /** M9-7b: the detector hints (levels of FLOOR boxes). Absent: no `level` on any entry. */
  hints?: ReadonlyMap<string, DetectedHint>;
  /** M9-7b: leader id -> the OTHER members of its opening-bound curtain run (they are not in the plan; each gets an entry `mergedInto` the leader). */
  runMembers?: ReadonlyMap<string, readonly string[]>;
  /** M9-7b (R5): kept id -> the twin boxes that were demoted because of it. */
  absorbs?: ReadonlyMap<string, readonly string[]>;
  /** M9-7b S1c: leader ids of the curtain questions ("is there a window or a balcony door behind it?"); a leader with no candidate is no question (the entry stays a box). */
  curtainQuestions?: ReadonlySet<string>;
  /** M9-7b: `DETECTOR_MASKED_FITS_AUTO` unless a test says otherwise. */
  maskedFitsAuto?: boolean;
}

export function buildProposal(input: ProposalInput): MatchProposal {
  const byId = new Map(input.objects.map((o) => [o.id, o]));
  const conflictOf = new Map<string, Conflict>();
  for (const c of input.conflicts) for (const m of c.members) if (!conflictOf.has(m)) conflictOf.set(m, c);
  const entries: ProposalEntry[] = [];

  const genericFor = (id: string): { templateId: string } | undefined => {
    const captured = input.captured.get(id);
    const t = captured ? pickProxyTemplate(captured, input.templates) : undefined;
    return t ? { templateId: t.id } : undefined;
  };

  for (const g of input.plan) {
    for (const id of g.memberIds) {
      const o = byId.get(id)!;
      const runLeader = g.merged.get(id);
      const place = g.places.get(id);
      // A merged curtain run was scored on the run's width: its leader's size deltas are against that width, not the single box's.
      const cands = g.candidates.map((c) => candidateOf(c, place ? [place.width, o.h, o.d] : dimsOf(o), o.axisMask));
      const generic = genericFor(id);
      let tier: ProposalTier;
      let approximate = false;
      if (g.decision === 'benzer') tier = 'CHOOSE';
      else if (g.approximate && g.candidates.length) { tier = 'CHOOSE'; approximate = true; }
      else if (generic) tier = 'GENERIC';
      else tier = 'KEEP';
      const reason = reasonFor(tier, g, cands[0], approximate, o.axisMask);
      const entry: ProposalEntry = {
        capturedId: id, groupId: g.id, kind: 'replace', tier, basis: g.scoredWithPhoto ? 'photo' : 'size',
        candidates: tier === 'GENERIC' || tier === 'KEEP' ? [] : cands, reasonCode: reason.code, reasonTr: reason.tr,
      };
      if (approximate) entry.approximate = true;
      if (o.axisMask?.some((measured) => !measured)) entry.axisMask = [...o.axisMask];
      if (reason.code === 'LOW_QUALITY' && g.low?.[0]) entry.lowReason = g.low[0];
      if (generic) entry.generic = generic;
      if (runLeader) entry.mergedInto = runLeader;
      if (place) entry.place = place;
      const hint = input.hints?.get(id);
      if (hint?.level) entry.level = { ...hint.level };
      const twins = input.absorbs?.get(id);
      if (twins?.length) entry.absorbs = [...twins];

      // S1c (owner Q1 (c)): the unbound curtains of a wall are one question. Unlike R1 the entry KEEPS its candidates: after a "yes" the editor offers them (approximate: the
      // width is the boxes' own), and they back the placed item server-side. Never AUTO (it is no `replace` entry). Without a candidate there is nothing to ask for.
      if (input.curtainQuestions?.has(id) && cands.length > 0) {
        entry.kind = 'question'; entry.tier = 'KEEP'; entry.approximate = true; entry.candidates = cands;
        entry.question = { key: CURTAIN_QUESTION_KEY, options: [...CURTAIN_QUESTION_OPTIONS] };
        entry.reasonCode = 'CURTAIN_BEHIND'; entry.reasonTr = 'Bu perdenin arkasında pencere ya da balkon kapısı var mı?';
        delete entry.generic; delete entry.lowReason;
      }
      const kit = input.kitchen.get(id);
      if (kit) {
        entry.kind = 'kitchen-config'; entry.tier = 'KEEP'; entry.candidates = [];
        delete entry.approximate;
        entry.question = { key: 'kitchen-modules', options: ['yes', 'no'] };
        entry.reasonCode = 'KITCHEN_RUN'; entry.reasonTr = 'Mutfak dolabı: taranan kutu olduğu gibi duruyor';
      }
      const conflict = conflictOf.get(id);
      if (conflict) {
        entry.conflict = conflict;
        if (conflict.rule === 'R1' && conflict.decision === 'decided' && id === conflict.members[0]) {
          if (entry.candidates.length) {
            entry.reasonCode = conflict.chosen === 'climate.air_conditioner' ? 'R1_AC' : 'R1_HOOD';
            entry.reasonTr = conflict.chosen === 'climate.air_conditioner' ? 'Ocak görünmediği için klima olarak eşleştirildi' : 'Davlumbaz olarak eşleştirildi';
          }
        }
        // R1 undecided: the hood-or-AC box is the doubtful one; R2: the fan (the default is the chandelier). Both become a question.
        const doubtful = conflict.decision === 'question' && (conflict.rule === 'R1' ? id === conflict.members[0] : id === conflict.members[1]);
        if (doubtful && !kit) {
          entry.kind = 'question'; entry.tier = 'KEEP';
          entry.question = { key: 'which-one', options: conflict.alternatives };
          entry.reasonCode = conflict.rule;
          entry.reasonTr = conflict.rule === 'R1' ? 'Hangisi olduğunu siz söyleyin: davlumbaz mı, klima mı?' : 'Avize ve tavan vantilatörü aynı yerde: hangisi olduğunu siz söyleyin';
          // An R1 question preselects nothing, so it carries no product, no approximate flag and no generic model of either kind (those would be
          // an implicit hood choice); the user picks first and the editor then asks for candidates of that class.
          if (conflict.rule === 'R1') { entry.candidates = []; delete entry.approximate; delete entry.generic; }
        }
      }
      // AUTO: the same predicate and threshold rule the owner calibrated with (@keyif/jobs). Never a merged curtain run (leader or member), an entry in a plausibility conflict (R1/R2: its answer is heuristic or pending), or anything but a plain replace (the labels include those entries, so the population is only wider than what AUTO acts on).
      const top = entry.candidates[0];
      // Audit 2026-11-15 (LOW): the family is read from the NORMALISED capture key (`toCaptureKey`, as `objectsFromRoom` made it), not the raw stored category: the
      // API's calibration page derives the family from the normalised key, and the two must agree on the owner's tAuto table.
      const captureKey = o.category;
      if (input.auto && top && captureKey && entry.kind === 'replace' && entry.tier === 'CHOOSE' && !entry.approximate && !entry.mergedInto && !entry.place && !entry.conflict &&
        isAutoByThreshold(input.auto.thresholds, input.auto.userId, familyOf(captureKey),
          { basis: entry.basis, appearanceScored: top.components.appearance !== null, fits: top.fits, approximate: false, tier: entry.tier, matchOnly: isMatchOnlyCaptureKey(captureKey), score: top.score }, input.auto.matcherVersion)) {
        entry.tier = 'AUTO';
        entry.autoBasis = 'photo';
        entry.reasonCode = 'AUTO';
        entry.reasonTr = 'Kendiliğinden yerleştirildi';
      } else if (input.sizeAuto && top && captureKey && entry.kind === 'replace' && entry.tier === 'CHOOSE' && entry.basis === 'size' && !entry.approximate && !entry.mergedInto && !entry.place && !entry.conflict &&
        !isMatchOnlyCaptureKey(captureKey) && !(input.auto && input.auto.thresholds.tAuto[familyOf(captureKey)] !== undefined && input.auto.thresholds.sourceUserIds.includes(input.auto.userId)) &&
        // M9-7b: a box with an unmeasured axis is AUTO only in mode `fits`, as `autoLoose`, and only while DETECTOR_MASKED_FITS_AUTO is on.
        (!o.axisMask?.some((measured) => !measured) || (input.sizeAutoFits === true && (input.maskedFitsAuto ?? DETECTOR_MASKED_FITS_AUTO))) &&
        (input.sizeAutoFits ? passesSizeAutoFits(top, g.candidates[0]?.dimsFromGlb === true) : passesSizeAuto(dimsOf(o), top, entry.candidates[1], g.candidates[0]?.dimsFromGlb === true, input.sizeAutoAmbiguous === true, o.axisMask))) {
        // An approved PHOTO table for the family takes precedence (the branch above decided it); this is the rule for families nobody calibrated yet.
        entry.tier = 'AUTO';
        entry.autoBasis = 'size';
        entry.reasonCode = 'AUTO_SIZE';
        entry.reasonTr = 'Ölçüye göre yerleştirildi';
        if ((input.sizeAutoAmbiguous || input.sizeAutoFits) && sizeAutoAmbiguous(top, entry.candidates[1])) {
          entry.autoAmbiguous = true;
          entry.reasonTr = 'Ölçüye göre yerleştirildi · aynı ölçüde başka ürünler de var';
        }
        if (input.sizeAutoFits && !passesSizeAuto(dimsOf(o), top, undefined, false, true, o.axisMask)) {
          entry.autoLoose = true;
          entry.reasonTr = `Ölçüsü yakın bir ürün yerleştirildi (fark: ${Math.round(maxAxisDeltaCm(top, o.axisMask))} cm)`;
        }
      }
      entries.push(entry);
      // The other members of an opening-bound curtain run take the leader's choice, like the members of an unbound run (`mergedInto`; no `place`: the leader's carries them).
      for (const member of input.runMembers?.get(id) ?? []) {
        const { place: _place, absorbs: _absorbs, ...rest } = entry;
        entries.push({ ...rest, capturedId: member, mergedInto: id, candidates: entry.candidates.map((c) => ({ ...c })) });
      }
    }
  }
  for (const d of input.demoted) {
    const conflict = conflictOf.get(d.id);
    entries.push({ capturedId: d.id, groupId: null, kind: 'replace', tier: 'KEEP', basis: 'size', candidates: [], ...(conflict ? { conflict } : {}), reasonCode: d.reasonCode, reasonTr: d.reasonTr });
  }
  entries.sort((a, b) => ((a.groupId ?? '~') < (b.groupId ?? '~') ? -1 : (a.groupId ?? '~') > (b.groupId ?? '~') ? 1 : a.capturedId < b.capturedId ? -1 : a.capturedId > b.capturedId ? 1 : 0));
  return { version: PROPOSAL_VERSION, roomId: input.roomId, docHash: input.docHash, pass: input.pass, entries };
}

export function proposalCounts(p: MatchProposal, extra: Record<string, number> = {}): Record<string, number> {
  const c: Record<string, number> = { entries: p.entries.length, choose: 0, approximate: 0, generic: 0, keep: 0, auto: 0, autoSize: 0, autoSizeAmbiguous: 0, autoSizeLoose: 0, questions: 0, kitchen: 0, withCandidates: 0 };
  for (const e of p.entries) {
    if (e.tier === 'CHOOSE') c.choose!++;
    else if (e.tier === 'GENERIC') c.generic!++;
    else if (e.tier === 'AUTO') { c.auto!++; if (e.autoBasis === 'size') { c.autoSize!++; if (e.autoAmbiguous) c.autoSizeAmbiguous!++; if (e.autoLoose) c.autoSizeLoose!++; } }
    else c.keep!++;
    if (e.approximate) c.approximate!++;
    if (e.kind === 'question') c.questions!++;
    if (e.kind === 'kitchen-config') c.kitchen!++;
    if (e.candidates.length) c.withCandidates!++;
  }
  return { ...c, ...extra };
}
