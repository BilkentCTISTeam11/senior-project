/**
 * OC-33 (`sc-5g`): the run control for Claude 5.6. The first paid smoke on 5.6 spent 3.6 to 4.3 times batch 1's output tokens, nearly all of
 * it in zoom turns before the first `measure`; its three reviews ended without a verdict because the money ran out between their
 * calls; and one round used four builds as a calculator. The rules here are the numbers and decisions; `agent-loop.ts` asks them and
 * `agent-prompts.ts` holds the words (`SC5G_TEXT`).
 *
 * Pure: no storage, no clock, no model call.
 */
import { AI_CONVERSE_LIMITS } from '../ai/ai.types';

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown, max: number): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= max ? value : 0);

/** What a `sc-5g` round remembers of its run control (`work.control`). Counts and flags only. */
export interface RunControl {
  /** Turns with an answered zoom before the first `measure`. */
  zoomTurns: number;
  /** A `measure` was sent (accepted or not). */
  measured?: true;
  /** The round's zooms at its last milestone (the first `measure`, a build, a review): the allowance after it counts from here. */
  mark: number;
  /** The round's one calculator build was used. */
  calculated?: true;
  /** Calculator builds refused since one last ran (`CALCULATOR_REFUSALS_MAX`). */
  calculatorRefused?: number;
  /** The "build something that passes" line was given. */
  passAsked?: true;
  /** The round's review: the turns it was planned with (0: not started) and, once it ended, whether it gave a verdict. */
  review?: { turns: 0 | 1 | 2; verdict?: boolean };
  /** OC-39: the "check it now" line was given. */
  reviewAsked?: true;
  /** A review listed differences and no build has answered it yet: the "budget nearly used" line waits for that build. */
  applying?: true;
  /** Turns in a row in which every zoom was refused and nothing else was asked. */
  stuck?: number;
  /** A monthly ceiling refused a call once in this round: it is looked at again before the round is ended for it. */
  ceilingSeen?: true;
}
export const newRunControl = (): RunControl => ({ zoomTurns: 0, mark: 0 });
/** A stored control read back; anything that does not read starts over (every rule is bounded). */
export function runControlOf(value: unknown): RunControl {
  if (!isRecord(value)) return newRunControl();
  const { review } = value;
  const refused = count(value.calculatorRefused, 1000), stuck = count(value.stuck, 1000);
  return {
    zoomTurns: count(value.zoomTurns, 1000), mark: count(value.mark, 100_000), ...(value.measured === true ? { measured: true as const } : {}),
    ...(value.calculated === true ? { calculated: true as const } : {}), ...(value.passAsked === true ? { passAsked: true as const } : {}), ...(value.reviewAsked === true ? { reviewAsked: true as const } : {}),
    ...(refused > 0 ? { calculatorRefused: refused } : {}), ...(stuck > 0 ? { stuck } : {}), ...(value.applying === true ? { applying: true as const } : {}), ...(value.ceilingSeen === true ? { ceilingSeen: true as const } : {}),
    ...(isRecord(review) && (review.turns === 0 || review.turns === 1 || review.turns === 2) ? { review: { turns: review.turns, ...(typeof review.verdict === 'boolean' ? { verdict: review.verdict } : {}) } } : {}),
  };
}

// ------------------------------------------------------------------------------------------------------------- zooms

/**
 * Before the first `measure`: batch 1's came after 3 to 15 zooms and its first accepted table after 4 to 17, so 18 covers all 17
 * runs; 3 turns covers 16 of them.
 */
export const ZOOMS_BEFORE_MEASURE = 18;
export const ZOOM_TURNS_BEFORE_MEASURE = 3;
/** After the first `measure` sent (accepted or not: every recorded one was refused at first), each real build, a review and a refused `finish`. */
export const ZOOMS_AFTER_MILESTONE = 8;
/** Without a passing build no zoom brings a request over this many images: the rest is for two builds' previews and the outline. */
export const ZOOM_IMAGES_NO_PASS = AI_CONVERSE_LIMITS.maxImages - 24;

/** OC-36: the same with a passing build: the rest is for two builds' previews and outlines. */
export const ZOOM_IMAGES_PASSING = AI_CONVERSE_LIMITS.maxImages - 8;

export interface ZoomRoomInput {
  control: RunControl;
  /** The round's answered zooms so far (`gates.zooms.n`). */
  zooms: number;
  /** The first build's least number of zooms (the coverage gate, `tier.minZooms`): always reachable. */
  minZooms: number;
  /** The different photos zoomed, and how many the coverage gate needs. */
  photos: number;
  needPhotos: number;
  /** Images already in the conversation. */
  images: number;
  hasPassing: boolean;
  /** OC-36: images the round may hold above the usual limits (`roundImageLimits`), for its opening photos. */
  extraImages?: number;
}
export interface ZoomRoom {
  /** Regions that may still be shown now. */
  left: number;
  /** Zoom turns left before the first `measure`; null after it. */
  turns: number | null;
  /** Why no more: the next step is `measure`, or a build. */
  next: 'measure' | 'build';
}
export function zoomRoom({ control, zooms, minZooms, photos, needPhotos, images, hasPassing, extraImages = 0 }: ZoomRoomInput): ZoomRoom {
  const missing = Math.max(0, minZooms - zooms, needPhotos - photos);
  // OC-36: with a passing build too, zooms leave room for two builds, so a review's differences can still be built.
  const room = Math.max(0, (hasPassing ? ZOOM_IMAGES_PASSING : ZOOM_IMAGES_NO_PASS) + extraImages - images);
  if (control.measured) return { left: Math.max(0, Math.min(room, Math.max(missing, ZOOMS_AFTER_MILESTONE - (zooms - control.mark)))), turns: null, next: 'build' };
  const turns = Math.max(0, ZOOM_TURNS_BEFORE_MEASURE - control.zoomTurns);
  // A turn does not count while the first build could not have its zooms.
  const left = turns === 0 ? missing : Math.max(missing, ZOOMS_BEFORE_MEASURE - zooms);
  return { left: Math.max(0, Math.min(room, left)), turns: turns === 0 && missing > 0 ? 1 : turns, next: 'measure' };
}

// ------------------------------------------------------------------------------------------------------------- the review

/** Measured on Opus 5.6 (M49, M60, M19): two turns 0.207, 0.215 and 0.262 USD; the first alone 0.074 to 0.086, its answer not counted. */
export const REVIEW_TWO_TURNS_MICRO_USD = 270_000n;
export const REVIEW_ONE_TURN_MICRO_USD = 150_000n;
/** A planned call of a started review may pass the round's budget by this much (a repair after a cut-off call costs up to about 0.40). */
export const REVIEW_OVER_BUDGET_MICRO_USD = 500_000n;
/** OC-39: how far a first round's only review may take it over its budget. */
export const REVIEW_OWED_OVER_MICRO_USD = 250_000n;
/** Share of the budget from which a passing build no reviewer has seen is asked to be checked before it is refined. */
export const REVIEW_ASKED_SHARE = 45n;
export const reviewDue = (spent: bigint, budget: bigint): boolean => spent * 100n >= budget * REVIEW_ASKED_SHARE;
/** What the look-ahead of a review call prices: its prompts were 9 000 to 21 000 tokens. */
export const REVIEW_LOOK_AHEAD_TOKENS = 40_000;

/**
 * How many turns a review gets: 2 (all zooms together, then the verdict), 1 (the verdict, no zoom) or 0 (not started). Decided once, at
 * its start; its last turn is always made, without tools. The money kept back is the finish reserve and half of it again for the one
 * rebuild a verdict asks for: a verdict that comes with nothing left to act on it is not worth its price (architect review). `calls`: the calls the round can give it. `spent` null: the ledger could
 * not be read; as the other budget rules, that alone stops nothing.
 * OC-39 `owed`: a first round's only review, which the first live round went without (2.38 of 3.00 USD were spent): the finish alone is
 * kept back, and the round may pass its budget by `REVIEW_OWED_OVER_MICRO_USD`, the agent's calls after the verdict too.
 */
export function reviewTurns(input: { calls: number; budgetMicroUsd: bigint; spentMicroUsd: bigint | null; reserveMicroUsd: bigint; owed?: boolean }): 0 | 1 | 2 {
  if (input.calls < 1) return 0;
  const kept = input.owed ? input.reserveMicroUsd - REVIEW_OWED_OVER_MICRO_USD : (input.reserveMicroUsd * 3n) / 2n;
  const free = input.spentMicroUsd === null ? REVIEW_TWO_TURNS_MICRO_USD : input.budgetMicroUsd - input.spentMicroUsd - kept;
  if (free >= REVIEW_TWO_TURNS_MICRO_USD && input.calls >= 2) return 2;
  return free >= REVIEW_ONE_TURN_MICRO_USD ? 1 : 0;
}

/** Whether a reviewer's answer is a verdict: a JSON object with the lists the round reads. */
export function isVerdict(answer: string): boolean {
  const start = answer.indexOf('{'), end = answer.lastIndexOf('}');
  if (start < 0 || end <= start) return false;
  try {
    const value: unknown = JSON.parse(answer.slice(start, end + 1));
    return isRecord(value) && Array.isArray(value.differences);
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------------------------------- calculator builds

/** Every program that prints a model sets its unit; one that never writes `units(` cannot print one. */
const UNITS = /\bunits\s*\(/;
export const isCalculation = (language: string, code: string): boolean => language === 'python' && !UNITS.test(code);
/** A false alarm must not hold a round: after this many refusals the next such program runs again. */
export const CALCULATOR_REFUSALS_MAX = 2;

// ------------------------------------------------------------------------------------------------------------- budget

/** Without a passing build at this share of the round's budget, the agent is told once to make one that passes. */
export const PASS_ASKED_SHARE = 50n;
/** Turns of refused zooms and nothing else after which the round ends with what it has. */
export const STUCK_TURNS_MAX = 3;
/** Images from which a round without a passing build is asked for one (each build that fails its checks adds three). */
export const PASS_ASKED_IMAGES = AI_CONVERSE_LIMITS.maxImages - 16;
export const passDue = (spent: bigint, budget: bigint): boolean => spent * 100n >= budget * PASS_ASKED_SHARE;
