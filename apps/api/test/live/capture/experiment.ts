/**
 * OC-01c step B, spike only: the parts of the experiment mode that need no network and no key, so that they can be
 * tested in the ordinary unit run (`src/ai/capture-spike-experiment.spec.ts`). The experiment takes the first answer
 * of a stored cell through several arms (as stored, an unrestricted review with close looks, a detail-only step, and
 * optionally a cheaper model's own first answer), scores every arm with the second referee and lists, by layer, every
 * field in which an arm's draft differs from the stored one.
 *
 * OC-10a part 1a: the diff itself (`draftDiff`, `DRAFT_FIELD_LAYERS`) and `armDraftOf` moved to
 * `src/photo-model/draft-diff.ts`, which the job uses too; what is left here is the spike's own bookkeeping.
 */
import { createHash } from 'node:crypto';
import { DRAFT_LAYERS, type DraftDifference, type DraftLayer } from '../../../src/photo-model/draft-diff';
import type { RefereeV2Score } from './spike-prompts';
import { hashInputs, type SourceCell, type Spread } from './rescore';
import type { LedgerEntry } from './spend';

export const EXPERIMENT_ARMS = ['stored', 'review', 'detail', 'cheap'] as const;
export type ExperimentArm = (typeof EXPERIMENT_ARMS)[number];
/** The arms that cost one builder call each. */
export type BuilderArm = Exclude<ExperimentArm, 'stored'>;

/** The arms of one cell, in the order they are reported: `cheap` only when a cheaper model was named. */
export const experimentArms = (cheap: boolean): ExperimentArm[] => EXPERIMENT_ARMS.filter((arm) => arm !== 'cheap' || cheap);

/** The ledger's cell name of one arm of one experiment cell: its spend is counted apart from every other cell's. */
export const experimentCellName = (cell: Pick<SourceCell, 'sourceRun' | 'model'>, arm: ExperimentArm): string => `experiment/${cell.sourceRun}/${cell.model}/${arm}`;

/**
 * A hash of everything that decides what a stored builder answer of an arm means. `looks` and `draft` are null for
 * the `cheap` arm, which sees only the photos. Renders are left out, as in the referee's hash: they are not bit-stable.
 */
export function builderInputsHash(parts: {
  arm: BuilderArm;
  model: string;
  effort: string;
  maxTokens: number;
  task: string;
  looks: string | null;
  draft: string | null;
  surface: string;
  photos: readonly Buffer[];
}): string {
  const { photos, ...rest } = parts;
  return hashInputs(rest, photos);
}

/** A short hash of a text: the system prompt, stored with a run so that answers of another prompt are not continued. */
export const textHash = (value: string): string => createHash('sha256').update(value).digest('hex').slice(0, 16);

type Json = Record<string, unknown>;

export interface ArmOutcome {
  /**
   * `stored`: the draft as stored. `built`: the answer's draft was built and is this arm's model. `no-draft`: the
   * answer carried no draft (a review that accepts, a refusal, a cut-off answer). `not-built`: its draft could not be
   * built. `identical`: its draft differs from the stored one in nothing.
   */
  outcome: 'stored' | 'built' | 'no-draft' | 'not-built' | 'identical';
  /** Whether the arm has a model of its own that differs from the stored one. */
  changed: boolean;
  /** The arm whose build is scored for this arm: its own, or `stored` when it changed nothing. Null: nothing to score. */
  scoredBuild: ExperimentArm | null;
}

/**
 * What became of an arm. A review or a detail step that changes nothing usable leaves the stored model standing, so
 * the stored build's scores are the arm's. A cheaper model's failed first answer has no model at all: it is not
 * given the stored model's scores.
 */
export function armOutcome(arm: ExperimentArm, facts: { hasDraft: boolean; built: boolean; differences: number }): ArmOutcome {
  if (arm === 'stored') return { outcome: 'stored', changed: false, scoredBuild: 'stored' };
  const fallback = arm === 'cheap' ? null : 'stored';
  if (!facts.hasDraft) return { outcome: 'no-draft', changed: false, scoredBuild: fallback };
  if (arm !== 'cheap' && facts.differences === 0) return { outcome: 'identical', changed: false, scoredBuild: 'stored' };
  if (!facts.built) return { outcome: 'not-built', changed: false, scoredBuild: fallback };
  return { outcome: 'built', changed: true, scoredBuild: arm };
}

/** What one builder call used and cost, kept beside its answer: a resumed cell reports it without asking again. */
export interface BuilderCall {
  model: string;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number | null;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costUsd: number;
  seconds: number;
  stop: string | null;
  refusal: string | null;
}

export const builderCallOf = (entry: LedgerEntry): BuilderCall => ({
  model: entry.model,
  inputTokens: entry.inputTokens,
  outputTokens: entry.outputTokens,
  thinkingTokens: entry.thinkingTokens,
  cacheWriteTokens: entry.cacheWriteTokens,
  cacheReadTokens: entry.cacheReadTokens,
  costUsd: entry.costMicroUsd / 1e6,
  seconds: Math.round(entry.ms / 1000),
  stop: entry.stop,
  refusal: entry.refusal,
});

/**
 * Why a run cannot be continued with these settings, or null when every one of them is what the run was made with.
 * Only the keys of `wanted` are compared, so a setting that a later version adds does not void an older run by itself.
 */
export function runSettingsMismatch(stored: Readonly<Json>, wanted: Readonly<Json>): string | null {
  const differing = Object.keys(wanted).filter((key) => JSON.stringify(stored[key] ?? null) !== JSON.stringify(wanted[key] ?? null));
  if (differing.length === 0) return null;
  return `was made with ${differing.map((key) => `${key}=${JSON.stringify(stored[key] ?? null)}`).join(', ')} and is now asked for ${differing.map((key) => `${key}=${JSON.stringify(wanted[key] ?? null)}`).join(', ')}`;
}

/** The median of each score minus the stored arm's median: the paired difference inside one cell. Null without both. */
export function medianDeltas(scores: Readonly<Record<RefereeV2Score, Spread>> | null, stored: Readonly<Record<RefereeV2Score, Spread>> | null): Record<RefereeV2Score, number | null> {
  const delta = (name: RefereeV2Score) => {
    const mine = scores?.[name].median ?? null;
    const base = stored?.[name].median ?? null;
    return mine === null || base === null ? null : mine - base;
  };
  return { score: delta('score'), layout: delta('layout'), detail: delta('detail'), materials: delta('materials') };
}

/** How many differences each layer has; every layer is present, also with none. */
export function layerCounts(differences: readonly Pick<DraftDifference, 'layer'>[]): Record<DraftLayer, number> {
  const counts: Record<DraftLayer, number> = { structure: 0, detail: 0, materials: 0, other: 0 };
  for (const difference of differences) counts[difference.layer] += 1;
  return counts;
}

/** The counts as one table cell: `0/7/0/1` for structure, detail, materials, other. */
export const layerCell = (counts: Readonly<Record<DraftLayer, number>> | null): string | null => (counts === null ? null : DRAFT_LAYERS.map((layer) => counts[layer]).join('/'));
