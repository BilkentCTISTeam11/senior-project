import type { Placement } from '../../src/ai/chat/chat.events';
import type { PlanItem } from './renoda-plan-cases';

// Independent expected actions for the frozen paid cohort. Refusals and approval are never exact matches.
export function scoreS32(item: PlanItem, card: Placement | undefined) {
  const plan = card?.kind === 'rearrange' ? card.planProposal : undefined;
  const moves = card?.kind === 'rearrange' ? plan?.actions ?? (card.moveItemIds ?? []).map(targetId =>
    ({ targetId, mode: 'move', destination: (card.canonicalDestination ?? []) as NonNullable<typeof plan>['actions'][number]['destination'] })) : [];
  const match = (targetId: string, predicate: (d: NonNullable<typeof plan>['actions'][number]['destination'][number]) => boolean) =>
    moves.some(a => a.targetId === targetId && a.mode === 'move' && a.destination.length === 1 && predicate(a.destination[0]!));
  const displacement = (target: string, direction: string, distanceM: number) => match(target, d =>
    d.kind === 'displacement' && d.direction === direction && (d.frame === undefined || d.frame === 'world') && d.distanceM === distanceM);
  const swap = item.case.id === 'C04';
  const paint = item.case.id === 'C14';
  const count = paint ? 1 : 2;
  const paintResidual = [...plan?.unsupported ?? [], ...plan?.deferred ?? []].some(s => {
    const l = s.toLowerCase();
    return (l.includes('blue') && l.includes('paint') && l.includes('wall')) || (l.includes('mavi') && l.includes('boya') && l.includes('duvar'));
  });
  const kept = (id: string) => Boolean(plan?.keepItemIds?.includes(id) || (card?.kind === 'rearrange' && card.keepItemIds?.includes(id)));
  const flags = item.case.id === 'N03' ? [displacement('lamp-1', 'west', 0.25), displacement('chair-1', 'east', 0.4), kept('sofa-1')] : swap ? [
    match('table-1', d => d.kind === 'original_pose_of' && d.referenceId === 'chair-1'),
    match('chair-1', d => d.kind === 'original_pose_of' && d.referenceId === 'table-1'),
  ] : paint ? [displacement('table-1', 'north', 0.3), paintResidual]
    : [displacement('table-1', 'north', 0.3), displacement('tv-1', 'south', 0.5)];
  const expectedTargets = new Set(item.case.expect.actions.map(a => a.target));
  return { exact: flags.every(Boolean) && moves.length === count && moves.every(m => expectedTargets.has(m.targetId))
    && (paint || !((plan?.unsupported?.length ?? 0) + (plan?.deferred?.length ?? 0))) && (plan?.keepItemIds ?? []).every(id => item.case.expect.keep.includes(id)),
    coverage: flags.filter(Boolean).length, requirements: flags.length, paintResidual, unauthorized: moves.some(m => !expectedTargets.has(m.targetId)) };
}
