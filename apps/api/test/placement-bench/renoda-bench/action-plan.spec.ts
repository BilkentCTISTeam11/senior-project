import type { SpatialDestination } from '@keyif/scene-engine';
import { emptyScene, type PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { validateActionPlan } from '../../../src/ai/propose/action-plan';
import { authoritativeIntentOf, type AuthoritativeIntent } from '../../../src/ai/propose/authoritative-intent';

const designId = '00000000-0000-4000-8000-000000000002';
const baseVersion = 3;
const closerToCabinet = { kind: 'closer', referenceId: 'cabinet-1', amount: 'little' } as const;
const nearTable = { kind: 'near', referenceId: 'table-1' } as const;
const nearLamp = { kind: 'near', referenceId: 'lamp-1' } as const;
const east = { kind: 'displacement', direction: 'east', frame: 'world', distanceM: 0.3 } as const;

type AuthorityEntry = { id: string; intent: AuthoritativeIntent };

function motion(id: string, targetId: string, brief: string, ...canonicalDestination: SpatialDestination[]): AuthorityEntry {
  return { id, intent: authoritativeIntentOf({ brief, moveItemIds: [targetId], canonicalDestination }) };
}

function placed(id: string, productId: string, x: number, z: number): PlacedItem {
  return { id, productId, variantId: null, assetVersion: 2, position: { x, y: 0, z }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
}

function context(authority: readonly AuthorityEntry[]) {
  const baseline = emptyScene('00000000-0000-4000-8000-000000000001');
  baseline.items = [
    placed('table-1', 'table', 2, 2),
    placed('chair-1', 'chair', 2, 3),
    placed('chair-2', 'chair', 3, 2),
    placed('cabinet-1', 'cabinet', 4, 2),
    placed('lamp-1', 'lamp', 3, 1),
  ];
  return {
    designId, baseVersion, authority,
    arrange: { baseline, scopeIds: new Set(authority.flatMap(({ intent }) => intent.targets)), lockedIds: new Set<string>() },
  };
}

function move(id: string, targetId: string, intentId: string, requirementIds = ['destination:1']) {
  return { id, kind: 'move' as const, targetId, requirements: requirementIds.map(requirementId => ({ intentId, requirementId })) };
}

function plan(...actions: object[]) {
  return { designId, baseVersion, actions };
}

function expectIssue(result: ReturnType<typeof validateActionPlan>, code: string) {
  expect(result.ok, JSON.stringify(result)).toBe(false);
  if (!result.ok) expect(result.issues.map(issue => issue.code)).toContain(code);
}

const tableMove = move('move-table', 'table-1', 'table-intent');
const chairMove = move('move-chair', 'chair-1', 'chair-intent');

function tableAndChair() {
  return context([
    motion('table-intent', 'table-1', 'Masayı dolaba biraz yaklaştır.', closerToCabinet),
    motion('chair-intent', 'chair-1', 'Keep the chair near the table.', nearTable),
  ]);
}

describe('S2.1 action plan validation', () => {
  it('resolves independent moves and leaves the baseline scene unchanged', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Masayı dolaba biraz yaklaştır.', closerToCabinet),
      motion('chair-intent', 'chair-1', 'Move the chair 30 cm east.', east),
    ]);
    const baseline = structuredClone(ctx.arrange.baseline);
    const input = plan(tableMove, chairMove);

    const result = validateActionPlan(input, ctx);

    expect(result).toMatchObject({ ok: true, plan: input, authority: ctx.authority });
    if (result.ok) {
      expect(result.scopeIds).toEqual(['chair-1', 'table-1']);
      expect(result.protectedIds).toEqual(['cabinet-1', 'chair-2', 'lamp-1']);
      expect(result.moves).toHaveLength(2);
      expect(result.moves).toEqual(expect.arrayContaining([
        { actionId: 'move-table', targetId: 'table-1', destination: [closerToCabinet], referenceIds: ['cabinet-1'], mode: 'move' },
        { actionId: 'move-chair', targetId: 'chair-1', destination: [east], referenceIds: [], mode: 'move' },
      ]));
      expect(result.groups).toHaveLength(2);
      expect(result.groups).toEqual(expect.arrayContaining([
        { actionIds: ['move-table'], dependsOn: [] },
        { actionIds: ['move-chair'], dependsOn: [] },
      ]));
    }
    expect(ctx.arrange.baseline).toEqual(baseline);
  });

  it('orders the table move before the chair that must stay near it', () => {
    const result = validateActionPlan(plan({ ...chairMove, dependsOn: ['move-table'] }, tableMove), tableAndChair());

    expect(result).toMatchObject({
      ok: true,
      groups: [
        { actionIds: ['move-table'], dependsOn: [] },
        { actionIds: ['move-chair'], dependsOn: ['move-table'] },
      ],
      moves: expect.arrayContaining([
        { actionId: 'move-chair', targetId: 'chair-1', destination: [nearTable], referenceIds: ['table-1'], mode: 'move' },
      ]),
    });
  });

  it('puts joint table and chair actions in one group', () => {
    const result = validateActionPlan(plan(
      { ...tableMove, jointWith: ['move-chair'] },
      { ...chairMove, jointWith: ['move-table'] },
    ), tableAndChair());

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.groups).toHaveLength(1);
      expect(result.groups[0]?.dependsOn).toEqual([]);
      expect([...result.groups[0]!.actionIds].sort()).toEqual(['move-chair', 'move-table']);
    }
  });

  it('rejects a moving reference without a dependency or joint group', () => {
    expectIssue(validateActionPlan(plan(tableMove, chairMove), tableAndChair()), 'UNORDERED_REFERENCE');
  });

  it('preserves both numbered destination clauses and their references', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Masayı dolaba biraz yaklaştır ve lambanın yakınında tut.', closerToCabinet, nearLamp),
    ]);
    const input = plan(move('move-table', 'table-1', 'table-intent', ['destination:1', 'destination:2']));
    const result = validateActionPlan(input, ctx);

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.moves).toMatchObject([
        { actionId: 'move-table', targetId: 'table-1', destination: [closerToCabinet, nearLamp] },
      ]);
      expect([...result.moves[0]!.referenceIds].sort()).toEqual(['cabinet-1', 'lamp-1']);
    }
  });

  it('rejects a destination clause omitted from the move even when repeated as a preference', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table a little closer to the cabinet and keep it near the lamp.', closerToCabinet, nearLamp),
    ]);

    expectIssue(validateActionPlan({ ...plan(tableMove), preferences: ['Keep the table near the lamp.'] }, ctx), 'DROPPED_REQUIREMENT');
  });

  it('rejects a disappeared move even if the extractor supplied no clause for it', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table closer to the cabinet.', closerToCabinet),
      motion('chair-intent', 'chair-1', 'Align the chair.'),
    ]);
    expectIssue(validateActionPlan(plan(tableMove), ctx), 'UNRESOLVED_ACTION');
  });

  it('rejects theft of a valid requirement ID from a different target', () => {
    const input = plan(move('move-table', 'table-1', 'chair-intent'), chairMove);
    expectIssue(validateActionPlan(input, tableAndChair()), 'INVALID_REQUIREMENT_BINDING');
  });

  it('rejects moving a parent when a carried descendant must stay put', () => {
    const ctx = context([{
      id: 'table-intent',
      intent: authoritativeIntentOf({ brief: 'Move the table but leave the lamp unchanged.', moveItemIds: ['table-1'],
        canonicalDestination: [east], keepItemIds: ['lamp-1'] }),
    }]);
    ctx.arrange.baseline.items.find(item => item.id === 'lamp-1')!.parentItemId = 'table-1';
    ctx.arrange.scopeIds.add('lamp-1');
    expectIssue(validateActionPlan(plan(tableMove), ctx), 'PROTECTED_OBJECT');
  });

  it('detects a forbidden direction propagated to a carried descendant', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table 30 cm east.', east),
      { id: 'lamp-intent', intent: authoritativeIntentOf({ brief: 'Lambayı doğuya kaydırma.', moveItemIds: ['lamp-1'] },
        [{ kind: 'notDirection', direction: 'east' }]) },
    ]);
    ctx.arrange.baseline.items.find(item => item.id === 'lamp-1')!.parentItemId = 'table-1';
    expectIssue(validateActionPlan(plan(tableMove), ctx), 'CONTRADICTORY_ACTIONS');
  });

  it('requires coordination with a moving reference named only by a prohibition', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table closer to the cabinet.', closerToCabinet),
      { id: 'chair-intent', intent: authoritativeIntentOf({ brief: 'Move the chair east but do not move closer to the table.',
        moveItemIds: ['chair-1'], canonicalDestination: [east] }, [{ kind: 'notCloser', referenceId: 'table-1' }]) },
    ]);
    expectIssue(validateActionPlan(plan(tableMove, chairMove), ctx), 'UNORDERED_REFERENCE');
    expect(validateActionPlan(plan(tableMove, { ...chairMove, jointWith: ['move-table'] }), ctx)).toMatchObject({ ok: true });
  });

  it('keeps a prohibition scoped to its named reference', () => {
    const ctx = context([{
      id: 'table-intent',
      intent: authoritativeIntentOf({ brief: 'Move the table closer to the cabinet, but not toward the lamp.',
        moveItemIds: ['table-1'], canonicalDestination: [closerToCabinet] }, [{ kind: 'notCloser', referenceId: 'lamp-1' }]),
    }]);
    expect(validateActionPlan(plan(tableMove), ctx)).toMatchObject({ ok: true, authority: ctx.authority });
    ctx.authority[0]!.intent.requirements = [ctx.authority[0]!.intent.requirements[0]!,
      { id: 'prohibition:1', source: 'prohibition', rule: { kind: 'notCloser', referenceId: 'cabinet-1' } }];
    expectIssue(validateActionPlan(plan(tableMove), ctx), 'CONTRADICTORY_ACTIONS');
  });

  it('protects an explicit keep item even when a different intent authorizes it as a move target', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table a little closer to the cabinet.', closerToCabinet),
      {
        id: 'chair-intent',
        intent: authoritativeIntentOf({
          brief: 'Sandalyeyi 30 cm doğuya taşı, masaya dokunma.', moveItemIds: ['chair-1'],
          canonicalDestination: [east], keepItemIds: ['table-1'],
        }),
      },
    ]);
    const chairOnly = validateActionPlan(plan(chairMove), { ...ctx, authority: ctx.authority.slice(1) });

    expect(chairOnly).toMatchObject({ ok: true, protectedIds: expect.arrayContaining(['table-1']) });
    expectIssue(validateActionPlan(plan(tableMove, chairMove), ctx), 'PROTECTED_OBJECT');
  });

  it('rejects a move target outside the arrangement scope', () => {
    const ctx = tableAndChair();
    ctx.arrange.scopeIds.delete('chair-1');

    expectIssue(validateActionPlan(plan(tableMove, { ...chairMove, dependsOn: ['move-table'] }), ctx), 'OUT_OF_SCOPE');
  });

  it('rejects moving an arrangement-locked object within the move scope', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Masayı dolaba biraz yaklaştır.', closerToCabinet)]);
    ctx.arrange.lockedIds.add('table-1');

    expectIssue(validateActionPlan(plan(tableMove), ctx), 'PROTECTED_OBJECT');
  });

  it('rejects clauses asking for opposite changes in distance to the same reference', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Move the table closer to the cabinet and farther from the same cabinet.',
        closerToCabinet, { kind: 'farther', referenceId: 'cabinet-1' }),
    ]);
    const input = plan(move('move-table', 'table-1', 'table-intent', ['destination:1', 'destination:2']));

    expectIssue(validateActionPlan(input, ctx), 'CONTRADICTORY_ACTIONS');
  });

  it('rejects a missing second reference in a between clause', () => {
    const ctx = context([
      motion('table-intent', 'table-1', 'Masayı dolapla koltuğun arasına al.',
        { kind: 'between', referenceId: 'cabinet-1', otherReferenceId: 'sofa-1' }),
    ]);

    expectIssue(validateActionPlan(plan(tableMove), ctx), 'MISSING_REFERENCE');
  });

  it('rejects an explicit ambiguous reference with two existing candidates', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Masayı sandalyeye yaklaştır.')]);
    const input = plan({
      id: 'move-table', kind: 'unresolved', targetId: 'table-1',
      reason: 'Which chair should the table move toward?', candidateItemIds: ['chair-1', 'chair-2'],
    });

    expectIssue(validateActionPlan(input, ctx), 'AMBIGUOUS_REFERENCE');
  });

  it('rejects an unresolved action without candidate references', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Move the table.')]);
    const input = plan({ id: 'move-table', kind: 'unresolved', targetId: 'table-1', reason: 'Destination unspecified.' });

    expectIssue(validateActionPlan(input, ctx), 'UNRESOLVED_ACTION');
  });

  it('rejects a dependency on an action absent from the plan', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Masayı dolaba biraz yaklaştır.', closerToCabinet)]);

    expectIssue(validateActionPlan(plan({ ...tableMove, dependsOn: ['missing-action'] }), ctx), 'UNKNOWN_DEPENDENCY');
  });

  it('rejects a cycle between the table and chair moves', () => {
    const input = plan({ ...tableMove, dependsOn: ['move-chair'] }, { ...chairMove, dependsOn: ['move-table'] });

    expectIssue(validateActionPlan(input, tableAndChair()), 'DEPENDENCY_CYCLE');
  });

  it('rejects a plan based on a stale revision', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Move the table a little closer to the cabinet.', closerToCabinet)]);

    expectIssue(validateActionPlan({ ...plan(tableMove), baseVersion: baseVersion - 1 }, ctx), 'STALE_REVISION');
  });

  it('rejects an explicit unsupported operation', () => {
    const ctx = context([motion('table-intent', 'table-1', 'Masayı sil.')]);
    const input = plan({ id: 'remove-table', kind: 'unsupported', targetId: 'table-1', reason: 'Removing existing items is unsupported.' });

    expectIssue(validateActionPlan(input, ctx), 'UNSUPPORTED_OPERATION');
  });
});
