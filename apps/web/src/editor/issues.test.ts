import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { PlacementIssue } from '@keyif/scene-engine';
import { groupIssues, issueText } from './issues';

/** A tiny translator: the key, or the default value when the key is the generic issue key. */
const t = ((key: string, options?: { defaultValue?: string }) => `${key}|${options?.defaultValue ?? ''}`) as unknown as TFunction;

const overlap = (a: string, b: string): PlacementIssue => ({
  code: 'ANCHOR_SURFACE',
  severity: 'BLOCK',
  itemIds: [a, b],
  message: 'Two recessed items overlap.',
  details: { reason: 'recess-overlap' },
});

describe('issueText', () => {
  it('uses the recess copy for recess reasons and for shared reasons of a recessed guest only', () => {
    const base: PlacementIssue = {
      code: 'ANCHOR_SURFACE',
      severity: 'BLOCK',
      itemIds: ['g', 'h'],
      message: 'This item needs a valid supporting surface.',
      details: { reason: 'base-height' },
    };
    expect(issueText(t, base)).toBe('editor.issues.ANCHOR_SURFACE|This item needs a valid supporting surface.');
    expect(issueText(t, base, new Set(['x']))).toBe('editor.issues.ANCHOR_SURFACE|This item needs a valid supporting surface.');
    expect(issueText(t, base, new Set(['g']))).toContain('editor.recess.reasons.height|');
    expect(issueText(t, overlap('a', 'b'))).toContain('editor.recess.reasons.overlap|');
  });

  it('keeps the existing chair-under-table and capability keys', () => {
    expect(
      issueText(t, { code: 'ITEM_OVERLAP', severity: 'WARNING', itemIds: ['a'], message: 'm', details: { kind: 'chair-under-table' } }),
    ).toContain('editor.issues.CHAIR_UNDER_TABLE|');
    expect(
      issueText(t, { code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: ['a'], message: 'm', details: { kind: 'recess' } }, new Set(['a'])),
    ).toContain('editor.issues.SURFACE_HOST_NO_LONGER_ALLOWED|');
  });
});

describe('groupIssues', () => {
  const hostOf = (id: string) => (id.startsWith('x') ? 'host-x' : 'host-y');

  it('merges the stacked recess-overlap BLOCKs of one host into a single entry', () => {
    const issues = [overlap('y1', 'y2'), overlap('y1', 'y3'), overlap('y2', 'y3')];
    const grouped = groupIssues(issues, hostOf);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.itemIds).toEqual(['y1', 'y2', 'y3']);
    expect(grouped[0]!.details).toMatchObject({ reason: 'recess-overlap', pairs: 3 });
    expect(issues[0]!.itemIds).toEqual(['y1', 'y2']); // the input is not mutated
    expect(issues[0]!.details).toEqual({ reason: 'recess-overlap' });
  });

  it('keeps one entry per host and leaves every other issue, in order', () => {
    const other: PlacementIssue = { code: 'ROOM_BOUNDARY', severity: 'BLOCK', itemIds: ['y1'], message: 'out' };
    const grouped = groupIssues([overlap('x1', 'x2'), other, overlap('y1', 'y2'), overlap('x1', 'x3')], hostOf);
    expect(grouped.map((i) => i.code)).toEqual(['ANCHOR_SURFACE', 'ROOM_BOUNDARY', 'ANCHOR_SURFACE']);
    expect(grouped[0]!.itemIds).toEqual(['x1', 'x2', 'x3']);
    expect(grouped[2]!.itemIds).toEqual(['y1', 'y2']);
    expect(groupIssues([], hostOf)).toEqual([]);
  });

  it('expects several BLOCKs per guest and does not merge other surface reasons', () => {
    const margin: PlacementIssue = { ...overlap('y1', 'h'), details: { reason: 'recess-margin' } };
    const hostDisabled: PlacementIssue = { ...overlap('y1', 'h'), details: { reason: 'recess-host-disabled' } };
    expect(groupIssues([margin, hostDisabled, overlap('y1', 'y2')], hostOf)).toHaveLength(3);
  });
});
