import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as sceneSchema from '@keyif/scene-schema';
import * as markDefaults from '../capture/markDefaults';
import { DETECTOR_CLASSES } from '../capture/detectorClasses';

// apps/mobile (this package's root), independent of the test runner's cwd.
const here = resolve(__dirname, '../..');
const swift = readFileSync(resolve(here, 'modules/capabilities/ios/RoomDetectorMath.swift'), 'utf8');

describe('M9-7b detected size tables: one copy (scene-schema), re-exported here', () => {
  it('markDefaults re-exports the scene-schema functions and keys, not copies', () => {
    expect(markDefaults.detectedMarkSize).toBe(sceneSchema.detectedMarkSize);
    expect(markDefaults.markSize).toBe(sceneSchema.markSize);
    expect(markDefaults.FLAT_DETECTED_KEYS).toBe(sceneSchema.FLAT_DETECTED_KEYS);
  });

  it('the flat keys equal the native detectorFlatKeys', () => {
    const line = swift.match(/let detectorFlatKeys: Set<String> = \[([^\]]*)\]/)?.[1];
    expect(line).toBeDefined();
    const native = [...line!.matchAll(/"([a-z_.]+)"/g)].map((m) => m[1]);
    expect([...native].sort()).toEqual([...sceneSchema.FLAT_DETECTED_KEYS].sort());
  });

  it('the ground-merge caps, default, gap and fuse radii equal the native constants', () => {
    const caps = swift.match(/let detectorGroundCaps: \[String: Float\] = \[([^\]]*)\]/)?.[1];
    expect(caps).toBeDefined();
    const native = Object.fromEntries([...caps!.matchAll(/"([a-z_.]+)": ([0-9.]+)/g)].map((m) => [m[1]!, Number(m[2])]));
    expect(native).toEqual(sceneSchema.DETECTOR_GROUND_CAPS);
    expect(Number(swift.match(/let detectorGroundCapDefault: Float = ([0-9.]+)/)?.[1])).toBe(sceneSchema.DETECTOR_GROUND_CAP_DEFAULT);
    expect(Number(swift.match(/let detectorGroundGap: Float = ([0-9.]+)/)?.[1])).toBe(sceneSchema.DETECTOR_GROUND_GAP);
    const radius = swift.match(/func detectorClusterRadius\(_ surface: String\) -> Float \{ surface == "ceiling" \? ([0-9.]+) : surface == "wall" \? ([0-9.]+) : ([0-9.]+) \}/);
    expect(radius).not.toBeNull();
    expect([Number(radius![1]), Number(radius![2]), Number(radius![3])]).toEqual([
      sceneSchema.detectorClusterRadius('CEILING'), sceneSchema.detectorClusterRadius('WALL'), sceneSchema.detectorClusterRadius('FLOOR'),
    ]);
  });
});

describe('M9-7b rule 6 looks bounds up by the resolved capture key', () => {
  it('every key the size table lists, every flat key and every detector class key is canonical: toCaptureKey is the identity', () => {
    const listed = ['decor.plant', 'decor.mirror', 'decor.wall_art', 'appliances.range_hood', 'textiles.curtain', 'climate.air_conditioner', 'climate.radiator', 'lighting.chandelier'];
    const keys = [...listed, ...sceneSchema.FLAT_DETECTED_KEYS, ...Object.values(DETECTOR_CLASSES).filter((key): key is string => key !== null)];
    for (const key of keys) expect([key, sceneSchema.toCaptureKey(key)]).toEqual([key, key]);
  });
});
