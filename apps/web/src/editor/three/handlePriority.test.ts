import { describe, expect, it } from 'vitest';
import { Group, Mesh } from 'three';
import { handleHitsFirst } from './handlePriority';

/** Task 61 review (N5): the always-on-top orange handle wins the raycast over nearer objects. */
describe('handleHitsFirst', () => {
  const wardrobe = new Mesh();
  const ceiling = new Mesh();
  const handleGroup = new Group();
  handleGroup.userData = { editorInteraction: 'handle', heightHandle: 'c', dropHandle: true };
  const handle = new Mesh();
  const proxy = new Mesh();
  handleGroup.add(handle, proxy);

  it('moves hits on a height handle (or its touch proxy) in front of nearer objects, keeping distance order', () => {
    const hits = [
      { object: wardrobe, distance: 1 },
      { object: ceiling, distance: 2 },
      { object: proxy, distance: 3 },
      { object: handle, distance: 3.1 },
    ];
    expect(handleHitsFirst(hits).map((h) => h.object)).toEqual([proxy, handle, wardrobe, ceiling]);
  });

  it('returns the same array when no (or only) handles were hit', () => {
    const plain = [{ object: wardrobe }, { object: ceiling }];
    expect(handleHitsFirst(plain)).toBe(plain);
    const only = [{ object: handle }];
    expect(handleHitsFirst(only)).toBe(only);
  });

  it('ignores other handles (the sun handle is tagged editorInteraction only)', () => {
    const sun = new Group();
    sun.userData = { editorInteraction: 'handle' };
    const sunMesh = new Mesh();
    sun.add(sunMesh);
    const hits = [{ object: wardrobe }, { object: sunMesh }];
    expect(handleHitsFirst(hits)).toBe(hits);
  });
});
