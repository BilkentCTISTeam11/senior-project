import type { Vec2 } from '@keyif/scene-schema';
import type { DollhouseInput } from '../homeDollhouse';
import { box, corpusHomes, LEVELS4, makeSpace } from './homeCorpus';

/** Test-only: homes with an opening under a tall room, in the shapes the corpus does not have (an L, a U, a mezzanine, a ring). */
const twoLevels = (spaces: DollhouseInput['spaces']): DollhouseInput => ({ levels: LEVELS4.slice(0, 2), connections: [], spaces }) as DollhouseInput;
const tall = (poly: Vec2[]) => makeSpace({ id: 'R', level: 'L0', poly, height: 5.6, rot: 0.1 });
const upper = (id: string, poly: Vec2[], rot: number, elevation = 0) => makeSpace({ id, level: 'L1', poly, rot, elevation });
const L_ROOM: Vec2[] = [[0, 0], [8, 0], [8, 3], [4, 3], [4, 6], [0, 6]];

const shapes = (): (readonly [string, DollhouseInput])[] => [
  // The inner edge of the L (x = 4) continues along the edge the two upper rooms share.
  ['an L-shaped tall room, upper rooms side by side', twoLevels([tall(L_ROOM), upper('U1', box(-1, -1, 5, 8), -0.05), upper('U2', box(4, -1, 5, 8), 0.05)])],
  // The same for its other inner edge (z = 3).
  ['an L-shaped tall room, upper rooms one behind the other', twoLevels([tall(L_ROOM), upper('U1', box(-2, 3, 10, 5), -0.05), upper('U2', box(-2, -2, 11, 5), 0.05)])],
  ['a U-shaped upper room', twoLevels([
    tall(box(0, 0, 8, 5)), upper('U1', [[-1, -1], [9, -1], [9, 7], [6, 7], [6, 2], [2, 2], [2, 7], [-1, 7]], -0.05), upper('U2', box(2, 5, 4, 2), 0.05),
  ])],
  // The mezzanine's floor is 0.1 m under the tall ceiling, so it is not cut; the floor beside it is open.
  ['a mezzanine with open floor beside it', twoLevels([
    tall(box(0, 0, 8, 5)), upper('M', box(0, 0, 4, 5), -0.05, 2.7), upper('U2', box(0, 5, 12, 3), 0.05), upper('U3', box(8, 0, 4, 5), 0.15), upper('U4', box(-1, -3, 13, 3), -0.1),
  ])],
  ['a ring of upper rooms', twoLevels([
    tall(box(0, 0, 10, 8)), upper('U1', box(-1, -1, 12, 3), -0.05), upper('U2', box(-1, 6, 12, 3), 0.05), upper('U3', box(-1, 2, 3, 4), 0.15), upper('U4', box(8, 2, 3, 4), -0.1),
  ])],
];

/** The gallery homes of the corpus and the shapes above, by name. */
export const galleryHomes = (): (readonly [string, DollhouseInput])[] => [
  ...corpusHomes().filter((h) => h.expect.galleryVoids > 0).map((h) => [h.id, h.input] as const),
  ...shapes(),
];
