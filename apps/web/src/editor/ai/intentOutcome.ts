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
  const moved = facts.map((f) => t(`assistant.design.intent.partialMoved${Cap[f.verb]}`, { name: f.name, achieved: formatDistance(f.achievedM, locale) })).join(', ');
  const missed = facts.find((f) => f.targetM !== undefined);
  const gap = missed ? `; ${t('assistant.design.intent.partialMissed', { target: formatDistance(missed.targetM!, locale) })}` : '';
  return `${moved}${gap}. ${t('assistant.design.intent.partialAsk')}`;
}

/** Reduced result (applied): why it went less far than asked. */
export function describeReduced(t: Translate, locale: string, facts: readonly MoveFact[]): string {
  if (facts.length === 0) return t('assistant.design.intent.reducedGeneric');
  const moved = facts.map((f) => t(`assistant.design.intent.reduced${Cap[f.verb]}`, { name: f.name, achieved: formatDistance(f.achievedM, locale) })).join(', ');
  const target = facts.find((f) => f.targetM !== undefined);
  return `${t('assistant.design.intent.reducedLead')} ${moved}${target ? ` ${t('assistant.design.intent.reducedTarget', { target: formatDistance(target.targetM!, locale) })}` : ''}.`;
}

/** Satisfied result (applied): a short "20 cm closer". */
export function describeDone(t: Translate, locale: string, facts: readonly MoveFact[]): string {
  return facts.map((f) => t(`assistant.design.intent.done${Cap[f.verb]}`, { achieved: formatDistance(f.achievedM, locale) })).join(', ');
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
