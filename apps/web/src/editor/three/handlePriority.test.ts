import { describe, expect, it, vi } from 'vitest';
import { Group, Mesh } from 'three';
import { editorPointerEvents, handleHitsFirst } from './handlePriority';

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

/** ClickUp z8tj1j0w3r: leaving the page before R3F's async `onCreated` calls `events.connect(null)`. */
describe('editorPointerEvents.connect', () => {
  type Store = Parameters<typeof editorPointerEvents>[0];
  type FakeState = { events: Record<string, unknown>; set: (fn: (s: FakeState) => Partial<FakeState>) => void; internal: object };
  const fakeStore = (): Store => {
    const state: FakeState = { events: {}, set: (fn) => void Object.assign(state, fn(state)), internal: {} };
    return { getState: () => state } as unknown as Store;
  };

  it('does nothing and does not throw for a missing target', () => {
    const store = fakeStore();
    const events = editorPointerEvents(store);
    (store.getState() as unknown as FakeState).events = { ...events, handlers: { onClick: () => {} } };
    expect(() => events.connect?.(null as unknown as HTMLElement)).not.toThrow();
  });

  it('still connects a real element', () => {
    const store = fakeStore();
    const state = store.getState() as unknown as FakeState;
    const events = editorPointerEvents(store);
    state.events = { ...events, handlers: { onClick: () => {} } };
    const add = vi.fn();
    events.connect?.({ addEventListener: add } as unknown as HTMLElement);
    expect(add).toHaveBeenCalledWith('click', expect.any(Function), expect.anything());
  });
});
