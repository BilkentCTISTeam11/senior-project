import { describe, expect, it } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { categoryLevels, nodeAtPath } from './categorySelection';

const node = (id: string, children: CategoryNode[] = [], productCount = 0): CategoryNode => ({
  id, slug: id, name: id, nameEn: null, depth: 0, productCount, children,
});

describe('vendor category selection', () => {
  it('starts with roots and keeps empty categories available to vendors', () => {
    const tree = [node('empty'), node('root', [node('leaf')])];
    expect(categoryLevels(tree, [])).toEqual([tree]);
    expect(categoryLevels(tree, ['root'])).toEqual([tree, tree[1]!.children]);
  });

  it('stops at an actual depth-one leaf rather than rendering a third picker', () => {
    const tree = [node('root', [node('leaf')])];
    expect(categoryLevels(tree, ['root', 'leaf'])).toHaveLength(2);
    expect(nodeAtPath(tree, ['root', 'leaf'], 1)?.id).toBe('leaf');
  });

  it('supports a depth-two category and drops stale deeper path entries', () => {
    const tree = [node('root', [node('group', [node('leaf')])]), node('other')];
    expect(categoryLevels(tree, ['root', 'group', 'leaf'])).toHaveLength(3);
    expect(categoryLevels(tree, ['other', 'group', 'leaf'])).toEqual([tree]);
  });
});
