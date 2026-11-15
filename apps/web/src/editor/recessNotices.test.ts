import { describe, expect, it } from 'vitest';
import type { PlacementIssue } from '@keyif/scene-engine';
import { RECESS_ISSUE_REASONS } from '@keyif/scene-engine';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { recessIssueKey, recessNoticeKey } from './recessNotices';

const lookup = (tree: unknown, key: string): unknown =>
  key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], tree);

describe('recess notice mapper (09a2 §3 key table)', () => {
  const table: Record<string, string> = {
    'recess-depth': 'editor.recess.reasons.depth',
    'recess-shape': 'editor.recess.reasons.shape',
    'recess-margin': 'editor.recess.reasons.margin',
    'recess-clearance': 'editor.recess.reasons.clearance',
    'recess-host-disabled': 'editor.recess.reasons.hostDisabled',
    'recess-wall-host': 'editor.recess.reasons.wallHost',
    'recess-overlap': 'editor.recess.reasons.overlap',
    'recess-slab': 'editor.recess.reasons.slab',
    'cutout-size': 'editor.recess.reasons.size',
    'cutout-limit': 'editor.recess.reasons.limit',
    'base-height': 'editor.recess.reasons.height',
    geometry: 'editor.recess.reasons.support',
    footprint: 'editor.recess.reasons.support',
    'no-support': 'editor.recess.reasons.support',
    hole: 'editor.recess.reasons.support',
    uneven: 'editor.recess.reasons.support',
    'invalid-host': 'editor.surface.nested',
    'missing-host': 'editor.recess.reasons.host',
    'unknown-host': 'editor.recess.reasons.host',
    'ambiguous-host': 'editor.recess.reasons.host',
    'ambiguous-guest': 'editor.recess.reasons.host',
    'self-host': 'editor.recess.reasons.host',
    'unknown-product': 'editor.recess.reasons.host',
  };

  it.each(Object.entries(table))('maps %s to %s', (reason, key) => {
    expect(recessNoticeKey(reason)).toBe(key);
  });

  it('maps every reason the engine can produce for a recessed guest', () => {
    for (const reason of RECESS_ISSUE_REASONS) expect(recessNoticeKey(reason)).not.toBeNull();
  });

  it('has no copy for an ordinary guest, an ordinary-only reason or an unknown string', () => {
    for (const reason of ['not-recessed', 'host-disabled', 'something-new', '', null, undefined])
      expect(recessNoticeKey(reason)).toBeNull();
  });

  it('every mapped key exists in TR and EN and never shows a raw reason, task id or shader jargon', () => {
    for (const key of new Set(Object.values(table))) {
      for (const tree of [tr, en]) {
        const text = lookup(tree, key);
        expect(typeof text, key).toBe('string');
        expect(text as string).not.toMatch(/recess-|cutout-|09[a-d]|CV2|shader|discard|baseY/i);
        expect((text as string).length).toBeGreaterThan(10);
      }
    }
    expect(lookup(tr, 'editor.recess.noHost')).toEqual(expect.any(String));
    expect(lookup(en, 'editor.recess.noHost')).toEqual(expect.any(String));
    expect(lookup(tr, 'editor.recess.reasons.margin')).toContain('3 cm');
  });

  it('keeps the saved-overflow limitation text distinct from the generic no-host notice', () => {
    expect(lookup(en, 'editor.recess.reasons.limit')).not.toBe(lookup(en, 'editor.recess.noHost'));
    expect(lookup(en, 'editor.surface.noHost')).not.toBe(lookup(en, 'editor.recess.noHost'));
    // "Add a worktop" is wrong when the worktops exist and are full: a separate text says there is no free spot.
    for (const tree of [en, tr]) {
      expect(lookup(tree, 'editor.recess.noSpot')).toEqual(expect.any(String));
      expect(lookup(tree, 'editor.recess.noSpot')).not.toBe(lookup(tree, 'editor.recess.noHost'));
    }
    // A customer cannot fix vendor metadata: the depth text never sends them to the vendor.
    expect(lookup(en, 'editor.recess.reasons.depth')).not.toMatch(/vendor/i);
    expect(lookup(tr, 'editor.recess.reasons.depth')).not.toMatch(/satıcı/i);
    expect(lookup(en, 'editor.recess.reasons.size')).toMatch(/Choose another product/);
  });
});

describe('validation issue copy', () => {
  const issue = (reason: string, code: PlacementIssue['code'] = 'ANCHOR_SURFACE'): PlacementIssue => ({
    code,
    severity: 'BLOCK',
    itemIds: ['g', 'h'],
    message: 'engine text',
    details: { reason },
  });

  it('recess-only reasons are always mapped; shared reasons only in a recess context', () => {
    expect(recessIssueKey(issue('recess-margin'), false)).toBe('editor.recess.reasons.margin');
    expect(recessIssueKey(issue('cutout-limit'), false)).toBe('editor.recess.reasons.limit');
    expect(recessIssueKey(issue('base-height'), false)).toBeNull();
    expect(recessIssueKey(issue('base-height'), true)).toBe('editor.recess.reasons.height');
    expect(recessIssueKey(issue('uneven'), true)).toBe('editor.recess.reasons.support');
    expect(recessIssueKey(issue('missing-host'), true)).toBe('editor.recess.reasons.host');
  });

  it('capability downgrade and item overlap keep their existing issue keys', () => {
    expect(recessIssueKey({ ...issue('x'), code: 'SURFACE_HOST_NO_LONGER_ALLOWED', details: { kind: 'recess' } }, true)).toBeNull();
    expect(recessIssueKey({ ...issue('x'), code: 'ITEM_OVERLAP', details: { kind: 'surface-guests' } }, true)).toBeNull();
    expect(recessIssueKey({ code: 'ANCHOR_SURFACE', severity: 'BLOCK', itemIds: [], message: 'm' }, true)).toBeNull();
  });
});

describe('ceiling-host issues say ceiling, worktop issues are unchanged (CV2-04g)', () => {
  const issue = (reason: string, host?: string): PlacementIssue => ({
    code: 'ANCHOR_SURFACE',
    severity: 'BLOCK',
    itemIds: ['g'],
    message: 'engine text',
    details: { reason, ...(host ? { host } : {}) },
  });
  const ceiling: Record<string, string> = {
    'recess-depth': 'editor.recess.ceiling.depth',
    'recess-shape': 'editor.recess.ceiling.shape',
    'recess-margin': 'editor.recess.ceiling.margin',
    'recess-clearance': 'editor.recess.ceiling.clearance',
    'recess-overlap': 'editor.recess.ceiling.overlap',
    'recess-slab': 'editor.recess.ceiling.slab',
    'cutout-limit': 'editor.recess.ceiling.limit',
    'cutout-size': 'editor.recess.ceiling.size',
  };

  it.each(Object.entries(ceiling))('%s on the ceiling uses %s (and the copy exists in TR and EN)', (reason, key) => {
    expect(recessIssueKey(issue(reason, 'ceiling'), false)).toBe(key);
    expect(lookup(en, key), key).toEqual(expect.any(String));
    expect(lookup(tr, key), key).toEqual(expect.any(String));
  });

  it('the same reasons without the ceiling tag keep the worktop text', () => {
    expect(recessIssueKey(issue('recess-clearance'), false)).toBe('editor.recess.reasons.clearance');
    expect(recessIssueKey(issue('cutout-limit'), false)).toBe('editor.recess.reasons.limit');
    expect(recessIssueKey(issue('recess-depth'), false)).toBe('editor.recess.reasons.depth');
    expect(recessIssueKey(issue('recess-shape'), false)).toBe('editor.recess.reasons.shape');
    expect(recessIssueKey(issue('cutout-size'), false)).toBe('editor.recess.reasons.size');
  });
});
