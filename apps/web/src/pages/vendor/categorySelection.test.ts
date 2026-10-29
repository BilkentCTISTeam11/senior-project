import { describe, expect, it } from 'vitest';
import type { CategoryNode } from '../../catalog/categories.api';
import { categoryLevels, categoryTreeForKind, nodeAtPath, SURFACE_ROOT_SLUG } from './categorySelection';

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

describe('kind-aware category picker (CV2-03r)', () => {
  const tree = [node('mobilya', [node('kanepe')]), node(SURFACE_ROOT_SLUG, [node('parke'), node('boya')])];

  it('offers a surface finish only the Yüzey Malzemeleri subtree, so a published finish never meets SURFACE_CATEGORY_INVALID', () => {
    const surface = categoryTreeForKind(tree, 'SURFACE');
    expect(surface.map((n) => n.slug)).toEqual([SURFACE_ROOT_SLUG]);
    expect(categoryLevels(surface, [SURFACE_ROOT_SLUG])[1]!.map((n) => n.id)).toEqual(['parke', 'boya']);
  });

  it('keeps the whole tree for an object and tolerates a tree without the surface root', () => {
    expect(categoryTreeForKind(tree, 'OBJECT')).toBe(tree);
    expect(categoryTreeForKind([node('mobilya')], 'SURFACE')).toEqual([]);
  });
});
