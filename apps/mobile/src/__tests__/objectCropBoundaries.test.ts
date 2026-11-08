import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { catalogCategoryForCaptureKey, toCaptureKey } from '@keyif/scene-schema';
import { useSession } from '../auth/session';
import { normalizeCapture } from '../capture/normalizeCapture';
import { deleteObjectCrops, objectCropStats } from '../capture/objectCrops';
import { sampleScanV2 } from '../capture/sample';
import type { CaptureResult } from '../capture/types';

// M9-1b1 boundaries: object crops never reach the raw-scan share or upload; sign-out clears the owner's sidecars.
jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));

const ios = resolve(__dirname, '../../modules/capabilities/ios');
const src = resolve(__dirname, '..');

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === '__tests__' ? [] : files(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

const native = {
  objectCropStats: jest.fn(async () => ({ objects: 1, crops: 3, bytes: 150_000, manifest: null })),
  deleteObjectCrops: jest.fn(async () => {}),
};

beforeEach(() => {
  jest.clearAllMocks();
  Platform.OS = 'ios';
  jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
});

it('builds the raw-scan upload payload without any crop key, path or byte', () => {
  const scan = sampleScanV2() as unknown as Record<string, unknown>;
  const objects = (scan.objects as Record<string, unknown>[]).map((object) => ({
    ...object,
    crops: ['file:///Application Support/object-crops/owner/scan/obj/0.jpg'],
    cropBytes: [255, 216, 255],
  }));
  const tainted = { ...scan, objects, objectCrops: { path: 'object-crops-tmp/session' } } as unknown as CaptureResult;
  const { input, meta } = normalizeCapture(tainted);
  for (const value of [input, meta]) {
    const json = JSON.stringify(value);
    expect(json).not.toMatch(/crop/i);
    expect(json).not.toMatch(/\.jpg/);
  }
  expect(input.capturedObjects.length).toBeGreaterThan(0);
});

it('keeps crop access in one module that the share and upload paths never import', () => {
  const users = files(src).filter((path) => /objectCropStats|deleteObjectCrops|object-crops/.test(readFileSync(path, 'utf8')));
  // M9-1b3: the flagged upload is its own module (objectCropUpload.ts); it is the only other user of the crop store.
  expect(users.map((path) => path.slice(src.length + 1)).sort()).toEqual(['capture/objectCropUpload.ts', 'capture/objectCrops.ts']);
  for (const path of ['capture/capture.api.ts', 'app/settings/raw-scans.tsx']) {
    expect(readFileSync(join(src, path), 'utf8')).not.toMatch(/objectCrops|crop/i);
  }
  // The save flow only hands ids to the upload function; it knows nothing else about crops.
  const flow = readFileSync(join(src, 'capture/flow.ts'), 'utf8');
  expect(flow.match(/objectCropUpload|uploadObjectCrops/g)).toHaveLength(3); // the import and one call
  expect(flow.replace(/objectCropUpload|uploadObjectCrops/g, '')).not.toMatch(/objectCrops|crop/i);
  // Nothing in the raw-scan, share or normalisation paths imports the upload module.
  for (const path of files(src)) {
    if (/objectCropUpload'/.test(readFileSync(path, 'utf8'))) expect(path.slice(src.length + 1)).toBe('capture/flow.ts');
  }
  // The share handler shares exactly the raw-scan JSON URL.
  const rawScans = readFileSync(join(src, 'app/settings/raw-scans.tsx'), 'utf8');
  expect(rawScans.match(/Share\.share\([^)]*\)/g)).toEqual(['Share.share({ url })']);
  expect(rawScans).toContain('const url = await roomScanFileURL(ownerKey, id);');
});

it('matches the Swift crop categories to the catalogue slug map', () => {
  const serializer = readFileSync(join(ios, 'RoomCaptureSerializer.swift'), 'utf8');
  const body = serializer.slice(serializer.indexOf('static func category('));
  const categories = [...body.slice(0, body.indexOf('\n  }\n')).matchAll(/return "([a-z]+)"/g)].map((m) => m[1]!);
  expect(categories.length).toBeGreaterThan(10);
  const selection = readFileSync(join(ios, 'RoomCropSelection.swift'), 'utf8');
  const set = selection.slice(selection.indexOf('let roomCropEligibleCategories'));
  const swift = [...set.slice(0, set.indexOf(']')).matchAll(/"([a-z]+)"/g)].map((m) => m[1]!).sort();
  const expected = categories.filter((c) => catalogCategoryForCaptureKey(toCaptureKey(c)) !== undefined).sort();
  expect(swift).toEqual(expected);
  expect(swift).not.toContain('sink');
  expect(swift).not.toContain('fireplace');
});

it('clears the previous owner sidecars on sign-out and account switch, not on token refresh', async () => {
  const principal = (id: string) => ({ id, role: 'END_USER', email: `${id}@test.local` }) as const;
  useSession.setState({ principal: principal('alice') } as never);
  useSession.setState({ principal: principal('alice'), accessToken: 'refreshed' } as never);
  expect(native.deleteObjectCrops).not.toHaveBeenCalled();
  useSession.setState({ principal: principal('bob') } as never);
  expect(native.deleteObjectCrops).toHaveBeenCalledWith('alice');
  useSession.setState({ principal: null } as never);
  expect(native.deleteObjectCrops).toHaveBeenLastCalledWith('bob');
  await expect(objectCropStats('bob', 'scan')).resolves.toMatchObject({ crops: 3 });
  Platform.OS = 'android';
  await expect(objectCropStats('bob', 'scan')).resolves.toBeNull();
  await expect(deleteObjectCrops('bob')).resolves.toBeUndefined();
});
