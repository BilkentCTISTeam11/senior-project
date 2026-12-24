/**
 * CV2-16g1b-3: the editor store's window rails are unchanged by the door generalisation, also with a door beside the window (the owner
 * rule: live scenes stay identical). Both goldens were generated on base commit 5e2ec158 (web and scene-engine sources at the base):
 * `window-rails-store.json` (addCurtainRail, curtains snapping onto the rail, validation, `fitOpeningScene` widening and refit) and
 * `window-door-rails-store.json` (the same, plus `setRoom` edits of the window, the door and the room length, with a door 0.1 / 0.4 m away).
 * z8tj1jaqrq (task 71) changed one value on purpose: the 2.25 m wall rail is raised to the 2.5 m curtain hung on it. Nothing else moved.
 * One `it` per case group (window width / gap / side / mount), each compared key by key.
 */
import { describe, expect, it } from 'vitest';
import plain from './__golden__/window-rails-store.json';
import neighbour from './__golden__/window-door-rails-store.json';
import { windowDoorStoreSnapshot, windowRailStoreSnapshot } from './windowRailStoreScenario';

const groupsOf = (golden: Record<string, unknown>, depth: number) => {
  const groups = new Map<string, string[]>();
  for (const key of Object.keys(golden)) {
    const group = key.split('/').slice(0, depth).join('/');
    groups.set(group, [...(groups.get(group) ?? []), key]);
  }
  return groups;
};
const compare = (golden: Record<string, unknown>, now: Record<string, unknown>, keys: string[]) => {
  for (const key of keys) expect(JSON.parse(JSON.stringify(now[key])), key).toEqual(golden[key]);
};

describe('window rails in the editor store are unchanged (golden from 5e2ec158)', () => {
  const now = windowRailStoreSnapshot() as Record<string, unknown>;
  it('covers the same 36 cases', () => {
    expect(Object.keys(now)).toEqual(Object.keys(plain));
    expect(Object.keys(plain)).toHaveLength(36);
  });
  for (const [group, keys] of groupsOf(plain, 2)) it(`window ${group}`, () => compare(plain, now, keys));
});

describe('window rails beside a door in the editor store are unchanged (golden from 5e2ec158)', () => {
  const now = windowDoorStoreSnapshot() as Record<string, unknown>;
  it('covers the same 72 cases', () => {
    expect(Object.keys(now)).toEqual(Object.keys(neighbour));
    expect(Object.keys(neighbour)).toHaveLength(72);
  });
  for (const [group, keys] of groupsOf(neighbour, 4)) it(`window/gap/side/mount ${group}`, () => compare(neighbour, now, keys));
});
