import { act, render, waitFor } from '@testing-library/react-native';
import { requireOptionalNativeModule } from 'expo';
import { Platform } from 'react-native';
import { queryClient } from '../api/queryClient';
import { useSession } from '../auth/session';
import { useCaptureStore } from '../capture/store';
import { deleteRoomScans, stripRoomScansDetector } from '../capture/rawScans';
import { useDetectorSweepSettled } from '../capture/detectorConsentPurge';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn() }));
jest.mock('../capture/detectorState', () => ({ clearDetectorModel: jest.fn(), isScanRunning: () => false, isWithdrawalInFlight: () => false }));

const T = (iso: string, uuid: string) => `${Date.parse(iso)}-${uuid}`;
const OLD_A = T('2026-11-10T10:00:00Z', 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE');
const OLD_B = T('2026-11-10T11:00:00Z', 'BBBBBBBB-BBBB-CCCC-DDDD-EEEEEEEEEEEE');
const NEW_C = T('2026-11-13T11:00:00Z', 'CCCCCCCC-BBBB-CCCC-DDDD-EEEEEEEEEEEE');
const cutoff = Date.parse('2026-11-12T00:00:00Z');
const entry = (id: string) => ({ id, createdAt: new Date(Number(id.split('-')[0])).toISOString(), bytes: 10, version: 2 });

const bodies: Record<string, unknown> = {};
let native: Record<string, jest.Mock>;
beforeEach(() => {
  jest.clearAllMocks();
  jest.replaceProperty(Platform, 'OS', 'ios');
  useSession.setState({ status: 'authenticated', principal: { id: 'owner', role: 'END_USER', email: 'o@test.local' } });
  native = {
    listRoomScans: jest.fn(async () => [OLD_A, OLD_B, NEW_C].map(entry)),
    roomScanFileURL: jest.fn(async (_o: string, id: string) => `file:///scans/${id}.json`),
    deleteRoomScan: jest.fn(async () => {}),
    stripRoomScanDetector: jest.fn(async () => {}),
  };
  (requireOptionalNativeModule as jest.Mock).mockReturnValue(native);
  Object.assign(bodies, { [OLD_A]: { walls: [], detector: { votes: [] } }, [OLD_B]: { walls: [] }, [NEW_C]: { walls: [], detector: {} } });
  (globalThis as { fetch: unknown }).fetch = jest.fn(async (url: string) => {
    const id = /\/([^/]+)\.json$/.exec(url)![1]!;
    return { json: async () => { if (id in bodies) return bodies[id]; throw new Error('unreadable'); } };
  });
});

it('never runs two strips or a strip and a delete of one owner at the same time (withdrawal purge, sweep and CAPTURE purge can coincide)', async () => {
  let running = 0;
  let peak = 0;
  const slow = async () => { running++; peak = Math.max(peak, running); await new Promise((resolve) => setTimeout(resolve, 5)); running--; };
  native.stripRoomScanDetector!.mockImplementation(slow);
  native.deleteRoomScans = jest.fn(slow);
  await Promise.all([stripRoomScansDetector('owner', cutoff), stripRoomScansDetector('owner', cutoff), deleteRoomScans('owner', cutoff)]);
  expect(native.stripRoomScanDetector).toHaveBeenCalledTimes(4);
  expect(native.deleteRoomScans).toHaveBeenCalledTimes(1);
  expect(peak).toBe(1);
});

describe('stripRoomScansDetector', () => {
  it('with the native strip: strips every scan made before the cutoff and deletes none', async () => {
    await stripRoomScansDetector('owner', cutoff);
    expect(native.stripRoomScanDetector!.mock.calls.map((c) => c[1])).toEqual([OLD_A, OLD_B]);
    expect(native.deleteRoomScan).not.toHaveBeenCalled();
  });
  it('without the native strip (older build): deletes only the scans that carry detector data, keeps the rest', async () => {
    delete native.stripRoomScanDetector;
    await stripRoomScansDetector('owner', cutoff);
    expect(native.deleteRoomScan!.mock.calls.map((c) => c[1])).toEqual([OLD_A]); // OLD_B has none, NEW_C is after the cutoff
  });
  it('without the native strip, an unparseable scan is deleted (unusable, may hold anything)', async () => {
    delete native.stripRoomScanDetector;
    bodies[OLD_B] = undefined;
    (globalThis.fetch as jest.Mock).mockImplementation(async (url: string) => {
      const id = /\/([^/]+)\.json$/.exec(url)![1]!;
      return { json: async () => { if (id === OLD_B) throw new SyntaxError('bad json'); return bodies[id]; } };
    });
    await stripRoomScansDetector('owner', cutoff);
    expect(native.deleteRoomScan!.mock.calls.map((c) => c[1])).toEqual([OLD_A, OLD_B]);
  });
  it('without the native strip, a failed read (locked device) deletes nothing and rejects so the sweep retries', async () => {
    delete native.stripRoomScanDetector;
    (globalThis.fetch as jest.Mock).mockRejectedValue(new TypeError('Network request failed'));
    await expect(stripRoomScansDetector('owner', cutoff)).rejects.toThrow('Network request failed');
    expect(native.deleteRoomScan).not.toHaveBeenCalled();
  });
  it('a deleted scan that a pending review points at is forgotten, like deleteRoomScan', async () => {
    delete native.stripRoomScanDetector;
    useCaptureStore.setState({ rawScanId: OLD_A });
    await stripRoomScansDetector('owner', cutoff);
    expect(useCaptureStore.getState().rawScanId).toBeNull();
  });
  it('keeps going after a failure, then rejects so the caller retries', async () => {
    native.stripRoomScanDetector!.mockRejectedValueOnce(new Error('disk'));
    await expect(stripRoomScansDetector('owner', cutoff)).rejects.toThrow('disk');
    expect(native.stripRoomScanDetector).toHaveBeenCalledTimes(2);
  });
  it('lists nothing and does nothing on a phone without the native module', async () => {
    (requireOptionalNativeModule as jest.Mock).mockReturnValue(null);
    await expect(stripRoomScansDetector('owner', cutoff)).resolves.toBeUndefined();
  });
});

describe('useDetectorSweepSettled (the raw-scans screen waits for it)', () => {
  const me = (consents: unknown[]) => ({ id: 'owner', features: ['ROOM_DETECTOR'], entitlements: { captureEnabled: true }, consents, consentRequirements: { CAPTURE: 4, DETECTOR: 1, OBJECT_PHOTOS: 1, OBJECT_PHOTOS_GEN: 1, TRAINING: 1 } }) as never;
  const Probe = ({ value, seen }: { value: unknown; seen: boolean[] }) => { seen.push(useDetectorSweepSettled(value as never)); return null; };
  beforeEach(() => {
    queryClient.clear();
    useSession.setState({ status: 'authenticated', principal: { id: 'x', role: 'END_USER', email: 'x@test.local' } });
    useSession.setState({ status: 'authenticated', principal: { id: 'owner', role: 'END_USER', email: 'o@test.local' } });
  });
  it('stays false until the strip of a withdrawn consent has finished, then true', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    native.stripRoomScanDetector!.mockImplementation(() => gate);
    const seen: boolean[] = [];
    await render(<Probe value={me([{ type: 'DETECTOR', grantedAt: '2026-11-10T10:00:00Z', withdrawnAt: '2026-11-14T10:00:00Z', textVersion: 1 }])} seen={seen} />);
    await waitFor(() => expect(native.stripRoomScanDetector).toHaveBeenCalled());
    expect(seen.at(-1)).toBe(false);
    await act(async () => { release(); await new Promise((r) => setTimeout(r, 0)); });
    await waitFor(() => expect(seen.at(-1)).toBe(true));
  });
  it('is false without /me and settles at once when there is nothing to strip', async () => {
    const none: boolean[] = [];
    await render(<Probe value={undefined} seen={none} />);
    expect(none.at(-1)).toBe(false);
    const seen: boolean[] = [];
    await render(<Probe value={me([])} seen={seen} />);
    await waitFor(() => expect(seen.at(-1)).toBe(true));
  });
});
