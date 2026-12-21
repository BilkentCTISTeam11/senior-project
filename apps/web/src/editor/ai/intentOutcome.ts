/**
 * S1.2: how a layout "intent outcome" (what the engine did for a requested move) is told to the user. Pure: the chat hook builds the
 * facts, the card and the notice turn them into text.
 */
import { effectiveProduct } from '@keyif/scene-engine';
import type { SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { RECOVERY_REASONS, type AiIntentOutcome, type AiProposal, type AiRecoveryReason } from './ai.types';

type Translate = (key: string, values?: Record<string, string | number>) => string;
export type MoveVerb = 'closer' | 'farther' | 'other';
/** One moved item: what moved, how far it got and how far it was asked to go (metres; `targetM` is the same quantity as `achievedM`). */
export interface MoveFact { name: string; verb: MoveVerb; achievedM: number; targetM?: number; /** FIX-01 Part 5: degrees the item turned (signed), when the request turned it. */ turnedDeg?: number }

/** Distances under 1 m are told in whole cm (never "0 cm" for a real move), larger ones in m with up to 2 decimals; decimals follow the locale. */
export function formatDistance(metres: number, locale: string): string {
  const m = Math.max(0, Number.isFinite(metres) ? metres : 0);
  const cm = Math.round(m * 100);
  if (cm < 100) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(m > 0 ? Math.max(1, cm) : 0)} cm`;
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(m)} m`;
}

export function verbOf(operation: string): MoveVerb {
  const op = operation.toLowerCase();
  if (/farther|further|away|apart|increase|widen/.test(op)) return 'farther';
  if (/closer|toward|near|approach|decrease|reduce/.test(op)) return 'closer';
  return 'other';
}

/** The facts to tell, in the order the engine reported them (at most 3; every reported item must be a real item of the scene). */
export function moveFacts(outcome: AiIntentOutcome | undefined, scene: SceneDocument | null | undefined, products: Record<string, EditorProduct>, fallbackName: string): MoveFact[] {
  if (!outcome) return [];
  return outcome.items.slice(0, 3).map((item) => {
    const placed = scene?.items.find((candidate) => candidate.id === item.itemId);
    const target = item.requestedM ?? item.preferredM;
    return { name: (placed && effectiveProduct(placed, products[placed.productId])?.name) || fallbackName, verb: verbOf(item.operation), achievedM: item.achievedM, ...(target !== undefined && target > 0 ? { targetM: target } : {}), ...(item.turnedDeg !== undefined ? { turnedDeg: item.turnedDeg } : {}) };
  });
}

const Cap = { closer: 'Closer', farther: 'Farther', other: 'Other' } as const;

/** Partial result: what could be done, what was missed, and the question (the card's text above Approve / Reject). */
export function describePartial(t: Translate, locale: string, facts: readonly MoveFact[]): string {
  if (facts.length === 0) return t('assistant.design.intent.partialGeneric');
  const moved = facts.map((f) => (onlyTurned(f) ? t('assistant.design.intent.partialTurned', { name: f.name, deg: turnedDegOf(f)! }) : t(`assistant.design.intent.partialMoved${Cap[f.verb]}`, { name: f.name, achieved: formatDistance(f.achievedM, locale) }))).join(', ');
  const missed = facts.find((f) => f.targetM !== undefined);
  const gap = missed ? `; ${t('assistant.design.intent.partialMissed', { target: formatDistance(missed.targetM!, locale) })}` : '';
  return `${moved}${gap}. ${t('assistant.design.intent.partialAsk')}`;
}

/** Reduced result (applied): why it went less far than asked. */
export function describeReduced(t: Translate, locale: string, facts: readonly MoveFact[]): string {
  if (facts.length === 0) return t('assistant.design.intent.reducedGeneric');
  const moved = facts.map((f) => (onlyTurned(f) ? t('assistant.design.intent.reducedTurned', { name: f.name, deg: turnedDegOf(f)! }) : t(`assistant.design.intent.reduced${Cap[f.verb]}`, { name: f.name, achieved: formatDistance(f.achievedM, locale) }))).join(', ');
  const target = facts.find((f) => f.targetM !== undefined);
  return `${t('assistant.design.intent.reducedLead')} ${moved}${target ? ` ${t('assistant.design.intent.reducedTarget', { target: formatDistance(target.targetM!, locale) })}` : ''}.`;
}

/** FIX-01 Part 6: the turn a fact reports, in whole degrees (the direction is not told: the item is where the user can see it), or undefined when it did not turn. */
export const turnedDegOf = (f: MoveFact): number | undefined => (f.turnedDeg !== undefined && Math.abs(f.turnedDeg) >= 1 ? Math.round(Math.abs(f.turnedDeg)) : undefined);
/** A fact that only turned: the item stayed where it was (under 5 mm), so no distance is told. */
const onlyTurned = (f: MoveFact): boolean => turnedDegOf(f) !== undefined && f.achievedM < 0.005;

/** Satisfied result (applied): a short "20 cm closer" or "90° turned". */
export function describeDone(t: Translate, locale: string, facts: readonly MoveFact[]): string {
  return facts.map((f) => {
    const deg = turnedDegOf(f);
    const turned = deg !== undefined ? t('assistant.design.intent.doneTurned', { deg }) : undefined;
    if (turned && onlyTurned(f)) return turned;
    const moved = t(`assistant.design.intent.done${Cap[f.verb]}`, { achieved: formatDistance(f.achievedM, locale) });
    return turned ? `${moved}, ${turned}` : moved;
  }).join(', ');
}

/** FIX-01 Part 6: one short line for a card clause of the new kinds (what pressing Apply will do); other kinds have none (their card text is the note). */
export function clauseLabel(t: Translate, clause: { kind: string; side?: string; wallIndex?: number; deg?: number; openingId?: string }): string | undefined {
  // FIX-01 Part 7: a door or window of the room is the reference (the card names no type: "the door or window you named").
  if (clause.openingId !== undefined) {
    switch (clause.kind) {
      case 'beside': return t(clause.side === 'both' ? 'assistant.design.clause.openingBesideBoth' : clause.side === 'left' ? 'assistant.design.clause.openingBesideLeft' : clause.side === 'right' ? 'assistant.design.clause.openingBesideRight' : 'assistant.design.clause.openingNear');
      case 'near': return t('assistant.design.clause.openingNear');
      case 'in_front_of': return t('assistant.design.clause.openingInFrontOf');
      case 'facing': return t('assistant.design.clause.openingFacing');
      case 'closer': return t('assistant.design.clause.openingCloser');
      case 'farther': return t('assistant.design.clause.openingFarther');
      case 'displacement': return t('assistant.design.clause.openingMove');
      default: return undefined;
    }
  }
  switch (clause.kind) {
    case 'in_front_of': return t('assistant.design.clause.inFrontOf');
    case 'corner': return t('assistant.design.clause.corner');
    case 'opposite': return t('assistant.design.clause.opposite');
    case 'away_from_wall': return t('assistant.design.clause.awayFromWall');
    case 'rotate': return clause.deg === undefined ? undefined : t('assistant.design.clause.rotate', { deg: Math.round(Math.abs(clause.deg)) });
    case 'facing': return t('assistant.design.clause.facing');
    case 'beside': return t(clause.side === 'both' ? 'assistant.design.clause.besideBoth' : clause.side === 'left' ? 'assistant.design.clause.besideLeft' : clause.side === 'right' ? 'assistant.design.clause.besideRight' : 'assistant.design.clause.beside');
    case 'against_wall': return clause.wallIndex === undefined ? t('assistant.design.clause.againstWallAny') : t('assistant.design.clause.againstWall', { wall: clause.wallIndex + 1 });
    default: return undefined;
  }
}

/** The engine could not use the camera direction for a view-relative command. */
export const isViewUnsupported = (proposal: Pick<AiProposal, 'intentOutcome'> | null | undefined): boolean =>
  Boolean(proposal?.intentOutcome?.items.some((item) => item.frame === 'view'));

/**
 * S1.2.1: the i18n key of the question a recovery-needed outcome asks (`assistant.design.intentRecovery.<REASON>`). An absent or unknown
 * reason (an older or newer server) falls back to the generic question, so a recovery never shows as a silent failure.
 */
export const recoveryKey = (reason: string | undefined): string =>
  `assistant.design.intentRecovery.${(RECOVERY_REASONS as readonly string[]).includes(reason ?? '') ? (reason as AiRecoveryReason) : 'GENERIC'}`;
