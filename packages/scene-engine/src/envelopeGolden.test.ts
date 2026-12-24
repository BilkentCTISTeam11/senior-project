import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HomeExterior } from '@keyif/scene-schema';
import { balconies } from './envelopeBalconies';
import { buildEnvelope } from './envelopeFacade';
import { envelopeMeshes } from './envelopeMeshes';
import { buildRoofs, resolveRoofSettings } from './envelopeRoof';
import { homeLevelGrounds, homeShellMeshes } from './homeShell';
import { surroundingsGroundOf, surroundingsInputFor, surroundingsKey, surroundingsLayout } from './surroundings';
import { corpusHomes } from './__fixtures__/homeCorpus';
import { canonicalHash, canonicalText } from './testing/canonicalHash';

/**
 * P3-8e S0 (docs/tasks/mobile/P3-8e-building-exterior.md, Rev 2 item 10): golden hashes of the exterior engine over every home of the acceptance corpus,
 * recorded from the code BEFORE the building-exterior work (S1). Every later slice keeps them byte-identical: `buildEnvelope`, `balconies`, `buildRoofs`,
 * `envelopeMeshes`, `surroundingsGroundOf` and the home shell (`homeShellMeshes` + `homeLevelGrounds`), each for a few option sets.
 *
 * A hash is of a canonical JSON stream: object keys sorted, `undefined` members left out, typed arrays and Maps / Sets turned into arrays, every number
 * rounded to 1e-6 (the first recording rounded to 1e-9, which can flip between Node 22 and 24 on a last-bit difference of `Math.sin`; 1e-6 is far above that noise and far below any real change: a 0.01 change of any value still fails; the circle fixtures of `homeFootprint.test.ts` showed that `Math.sin` / `Math.cos` differ in the last bit between Node versions and
 * platforms; the corpus rooms are turned by small angles too). A hash cannot be tolerant: a value within 1e-15 of a rounding boundary could flip on another
 * platform (not seen so far; recorded on macOS arm64, Node as in the repo). If CI disagrees on one entry, compare that entry with the readable
 * `canonical` text of the same function before touching the golden.
 *
 * Recorded on base commit 728c1fdd (feature/p3-next) before any S1 engine edit, and RE-RECORDED at 1e-6 (the review of 44166ed7): the new hashes were produced by the sources of 728c1fdd in a scratch copy AND by the current sources, and are identical. To record again (only for an intended, reviewed change of an existing output): `ENVELOPE_GOLDEN_RECORD=1 pnpm --filter ./packages/scene-engine exec vitest run src/envelopeGolden.test.ts`.
 *
 * 2026-12-24: `a-evim/shell` and `b-evim-merged/shell` recorded again when polygon operations became robust against nearly equal edges (`polygonClip.ts`):
 * the same 336 vertices, 190 faces, 453 edges and rings with the same indices, no coordinate moved by more than 1.5 micrometres. `f-villa/shell` and
 * `h-stress17/shell` as well: the same vertices (one to one, distance 0) and mesh areas in another order, and one quad
 * of each split along its other diagonal.
 */

const GOLDEN_URL = new URL('./__golden__/envelopeGolden.hashes.json', import.meta.url);
const RECORD = process.env.ENVELOPE_GOLDEN_RECORD === '1';

const gable = (scope: 'TOP' | 'ALL'): HomeExterior => ({ v: 1, roof: { type: 'GABLE', scope, pitchDeg: 30, overhang: 0.4 } });
const hip = (scope: 'TOP' | 'ALL'): HomeExterior => ({ v: 1, roof: { type: 'HIP', scope, pitchDeg: 25, overhang: 0.5 } });

/** Every (home, function, option set) of the golden: name -> thunk that builds the value to hash. */
function entriesOf(): Record<string, () => unknown> {
  const out: Record<string, () => unknown> = {};
  for (const home of corpusHomes()) {
    const id = home.id;
    const input = home.input;
    const memo = <T>(fn: () => T): (() => T) => { let v: T | undefined; return () => (v ??= fn()); };
    const env = memo(() => buildEnvelope(input, { wallThickness: 0.3 }));
    const bal = memo(() => balconies(input, env()));
    const roofsFlat = memo(() => buildRoofs(env(), null));
    const roofsGable = memo(() => buildRoofs(env(), gable('TOP')));
    const roofsHipAll = memo(() => buildRoofs(env(), hip('ALL')));
    out[`${id}/envelope@0.3`] = env;
    out[`${id}/envelope@default+raised`] = () => buildEnvelope(input, { floorAboveGround: 0.6 });
    out[`${id}/balconies`] = bal;
    out[`${id}/roofs:null`] = roofsFlat;
    out[`${id}/roofs:gable-top`] = roofsGable;
    out[`${id}/roofs:hip-all`] = roofsHipAll;
    out[`${id}/meshes:high-null`] = () => envelopeMeshes(env(), bal(), roofsFlat(), null, 'HIGH');
    out[`${id}/meshes:low-gable`] = () => envelopeMeshes(env(), bal(), roofsGable(), null, 'LOW');
    out[`${id}/meshes:high-hip-all`] = () => envelopeMeshes(env(), bal(), roofsHipAll(), null, 'HIGH');
    out[`${id}/surroundingsGround@0.3`] = () => surroundingsGroundOf(input, { wallThickness: 0.3 });
    out[`${id}/surroundingsGround@0.2+raised`] = () => surroundingsGroundOf(input, { wallThickness: 0.2, floorAboveGround: 0.5 });
    // every door that asks a question answered BALCONY: the answers path of the facade, the French guards and the entrance rule
    const allBalcony = memo(() => ({ wallThickness: 0.3, floorAboveGround: 0.4, doorAnswers: Object.fromEntries(env().undecidedDoors.map((d) => [d.openingId, 'BALCONY' as const])) }));
    out[`${id}/envelope@answers`] = () => buildEnvelope(input, allBalcony());
    out[`${id}/balconies@answers`] = () => balconies(input, buildEnvelope(input, allBalcony()), { floorAboveGround: 0.4 });
    out[`${id}/surroundingsGround@answers`] = () => surroundingsGroundOf(input, allBalcony());
    // the layout and its memo key: `entrance` NONE must not touch them for a home (no road is drawn, `path` stays null without an entrance)
    const layoutInput = (style: 'SUBURB' | 'CITY', seed: number, lod: 'HIGH' | 'LOW') => {
      const ground = surroundingsGroundOf(input, { wallThickness: 0.3 });
      return ground ? surroundingsInputFor(ground, { homeId: id, plot: { style, seed }, lod }) : null;
    };
    out[`${id}/surroundingsLayout:suburb-3-high`] = () => { const i = layoutInput('SUBURB', 3, 'HIGH'); return i && surroundingsLayout(i); };
    out[`${id}/surroundingsLayout:city-11-low`] = () => { const i = layoutInput('CITY', 11, 'LOW'); return i && surroundingsLayout(i); };
    out[`${id}/surroundingsKey`] = () => { const i = layoutInput('SUBURB', 3, 'HIGH'); return i && surroundingsKey(i); };
    out[`${id}/shell`] = () => {
      const shell = homeShellMeshes(input);
      return { shell, grounds: homeLevelGrounds(input, shell) };
    };
  }
  return out;
}

const entries = entriesOf();
const names = Object.keys(entries);

describe('P3-8e S0: golden hashes of the exterior engine over the acceptance corpus', () => {
  const recorded: Record<string, string> = existsSync(GOLDEN_URL) && !RECORD ? JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) : {};

  if (RECORD) {
    it('records the golden hashes', () => {
      const now: Record<string, string> = {};
      for (const n of names) now[n] = canonicalHash(entries[n]!());
      writeFileSync(GOLDEN_URL, `${JSON.stringify(now, null, 1)}\n`);
      expect(Object.keys(now).length).toBe(names.length);
    });
    return;
  }

  it('covers every entry once (the corpus did not shrink or grow unnoticed)', () => {
    expect(Object.keys(recorded).filter((k) => !k.startsWith('resolveRoofSettings/'))).toEqual(names);
    expect(names.length).toBe(14 * 18);
  });

  it('the hash is a function of the canonical value only (rounding, key order, typed arrays)', () => {
    expect(canonicalHash({ a: 1.0000000001, b: [1, 2] })).toBe(canonicalHash({ b: [1, 2], a: 1.0000000004 }));
    expect(canonicalHash({ a: 1 })).not.toBe(canonicalHash({ a: 1.000001 }));
    expect(canonicalHash({ a: 1.0000001 })).toBe(canonicalHash({ a: 1.0000002 }));
    expect(canonicalHash({ a: [0.5, 2] })).not.toBe(canonicalHash({ a: [0.5, 2.01] }));
    expect(canonicalHash({ p: new Float32Array([1, 2]) })).toBe(canonicalHash({ p: [1, 2] }));
    expect(canonicalHash({ a: 1, u: undefined })).toBe(canonicalHash({ a: 1 }));
    expect(canonicalHash(-0)).toBe(canonicalHash(0));
    expect(canonicalText({ k: new Map([['b', 1], ['a', 2]]) })).toBe('{"k":{"a":2,"b":1}}');
  });

  it('mutation sensitivity: a 0.01 change of the wall thickness or of the ground height fails the recorded entries', () => {
    const home = corpusHomes()[0]!;
    const changed = [
      canonicalHash(buildEnvelope(home.input, { wallThickness: 0.31 })),
      canonicalHash(buildEnvelope(home.input, { floorAboveGround: 0.61 })),
    ];
    expect(changed[0]).not.toBe(recorded[`${home.id}/envelope@0.3`]);
    expect(changed[1]).not.toBe(recorded[`${home.id}/envelope@default+raised`]);
  });

  it.each(names)('%s is byte-identical to the recorded output', (name) => {
    expect(canonicalHash(entries[name]!()), `${name} changed: see the file header before re-recording`).toBe(recorded[name]);
  });
});

describe('P3-8e S0: resolveRoofSettings of the home settings is unchanged', () => {
  const settings: [string, HomeExterior | null | undefined][] = [
    ['null', null],
    ['undefined', undefined],
    ['empty', { v: 1 }],
    ['gable default', { v: 1, roof: { type: 'GABLE', scope: 'TOP' } }],
    ['gable all', { v: 1, roof: { type: 'GABLE', scope: 'ALL', pitchDeg: 45, overhang: 0.9, ridge: 'SHORT' } }],
    ['hip', { v: 1, roof: { type: 'HIP', scope: 'TOP', pitchDeg: 22, overhang: 0.3 } }],
    ['shed fall', { v: 1, roof: { type: 'SHED', scope: 'TOP', fall: 725 } }],
    ['shed pitch', { v: 1, roof: { type: 'SHED', scope: 'ALL', pitchDeg: 8, fall: 90 } }],
    ['flat', { v: 1, roof: { type: 'FLAT', scope: 'TOP', overhang: 0.7 } }],
    ['flat accessible', { v: 1, roof: { type: 'FLAT', scope: 'TOP', accessible: true } }],
    ['flat parapet', { v: 1, roof: { type: 'FLAT', scope: 'ALL', parapet: 0.9 } }],
    ['clamped', { v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: 80, overhang: 3, parapet: 9 } as never }],
    ['clamped low', { v: 1, roof: { type: 'HIP', scope: 'TOP', pitchDeg: 1, overhang: -1 } as never }],
    ['not finite', { v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: Number.NaN } as never }],
  ];

  it('the default is the owner\'s gable at 30 degrees with a 0.5 m eave, scope TOP', () => {
    expect(resolveRoofSettings(null)).toEqual({ type: 'GABLE', pitchDeg: 30, overhang: 0.5, ridge: 'LONG', fall: null, parapet: 0.5, accessible: false, scope: 'TOP', clamped: [] });
  });
  it('maps any scope but ALL to TOP and clamps like before', () => {
    expect(resolveRoofSettings({ v: 1, roof: { type: 'GABLE', scope: 'ALL' } }).scope).toBe('ALL');
    expect(resolveRoofSettings({ v: 1, roof: { type: 'GABLE', scope: 'WINGS' } as never }).scope).toBe('TOP');
    expect(resolveRoofSettings({ v: 1, roof: { type: 'GABLE', scope: 'TOP', pitchDeg: 80, overhang: 3 } as never }).clamped).toEqual(['pitchDeg', 'overhang']);
  });

  const outputs = settings.map(([name, s]) => [name, resolveRoofSettings(s)] as const);
  const recorded: Record<string, string> = existsSync(GOLDEN_URL) && !RECORD ? JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) : {};
  if (RECORD) {
    it('records the settings hash', () => {
      const now = JSON.parse(readFileSync(GOLDEN_URL, 'utf8')) as Record<string, string>;
      for (const [name, o] of outputs) now[`resolveRoofSettings/${name}`] = canonicalHash(o);
      writeFileSync(GOLDEN_URL, `${JSON.stringify(now, null, 1)}\n`);
    });
    return;
  }
  it.each(outputs.map(([n]) => n))('resolveRoofSettings(%s) is identical to the recorded output', (name) => {
    const o = outputs.find(([n]) => n === name)![1];
    expect(canonicalHash(o)).toBe(recorded[`resolveRoofSettings/${name}`]);
  });
});
