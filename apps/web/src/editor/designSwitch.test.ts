import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyScene, rectangularRoomPolygon } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { flushBeforeSwitch } from './designSwitch';

vi.mock('../i18n', () => ({ default: { t: (key: string) => key } }));

const room = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
} as never;
const load = (designId: string, version = 1) =>
  useEditorStore.getState().load({ designId, roomId: 'r', name: designId, version, products: [], room, scene: emptyScene('r') });

describe('flushBeforeSwitch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    load('A');
    useEditorStore.setState({ flushDesignSave: undefined });
  });
  afterEach(() => vi.useRealTimers());

  it('is ok for a clean store of the expected design, without a request', async () => {
    const flush = vi.fn();
    useEditorStore.setState({ flushDesignSave: flush });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: true });
    expect(flush).not.toHaveBeenCalled();
  });

  it('fails when the store holds another design than expected, even when clean', async () => {
    expect(await flushBeforeSwitch('B')).toEqual({ ok: false, message: 'editor.switch.notReady' });
  });

  it('saves a dirty store and is ok once the flush marked it saved', async () => {
    useEditorStore.setState({ dirty: true, flushDesignSave: vi.fn(async () => (useEditorStore.setState({ dirty: false }), null)) });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: true });
  });

  it('fails with the flush text', async () => {
    useEditorStore.setState({ dirty: true, flushDesignSave: vi.fn(async () => 'editor.conflict') });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: false, message: 'editor.conflict' });
  });

  it('fails with "unsaved" when the flush returned null but the store is still dirty (reads dirty after the flush)', async () => {
    useEditorStore.setState({ dirty: true, flushDesignSave: vi.fn(async () => null) });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: false, message: 'editor.switch.unsaved' });
  });

  it('fails while an AI proposal is pending', async () => {
    useEditorStore.setState({ aiPhase: 'pending', dirty: false });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: false, message: 'editor.switch.unsaved' });
  });

  it('fails when the page is not mounted (no flush) with a dirty store', async () => {
    useEditorStore.setState({ dirty: true });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: false, message: 'editor.switch.unsaved' });
  });

  it('retries only the busy answer (150 ms x 3^n), at most 3 retries', async () => {
    const busy = 'editor.roomHeight.designSaveBusy';
    const flush = vi.fn<() => Promise<string | null>>(async () => busy);
    useEditorStore.setState({ dirty: true, flushDesignSave: flush });
    const result = flushBeforeSwitch('A');
    await vi.advanceTimersByTimeAsync(150);
    expect(flush).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(450);
    expect(flush).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1350);
    expect(flush).toHaveBeenCalledTimes(4);
    expect(await result).toEqual({ ok: false, message: busy });
  });

  it('a busy answer followed by success is ok; any other text is not retried', async () => {
    const flush = vi
      .fn<() => Promise<string | null>>()
      .mockResolvedValueOnce('editor.roomHeight.designSaveBusy')
      .mockImplementationOnce(async () => (useEditorStore.setState({ dirty: false }), null));
    useEditorStore.setState({ dirty: true, flushDesignSave: flush });
    const result = flushBeforeSwitch('A');
    await vi.advanceTimersByTimeAsync(150);
    expect(await result).toEqual({ ok: true });
    const other = vi.fn(async () => 'x');
    useEditorStore.setState({ dirty: true, flushDesignSave: other });
    expect(await flushBeforeSwitch('A')).toEqual({ ok: false, message: 'x' });
    expect(other).toHaveBeenCalledTimes(1);
  });
});

describe('design switch in the store (task 68 G2, G4)', () => {
  beforeEach(() => load('A', 1));

  it('load() of a different design closes the open sheet and keeps the camera mode', () => {
    useEditorStore.setState({ sheet: 'room', cameraMode: 'TOP_DOWN' });
    load('B');
    expect(useEditorStore.getState().sheet).toBeNull();
    expect(useEditorStore.getState().cameraMode).toBe('TOP_DOWN');
  });

  it('load() of the same design (a refresh) keeps the sheet', () => {
    useEditorStore.setState({ sheet: 'room' });
    load('A', 2);
    expect(useEditorStore.getState().sheet).toBe('room');
  });

  it('markSaved for another design is a no-op; for the held one (or without an id) it applies', () => {
    useEditorStore.setState({ dirty: true });
    const before = useEditorStore.getState();
    before.markSaved(9, emptyScene('r'), undefined, 'OTHER');
    expect(useEditorStore.getState()).toBe(before);
    before.markSaved(9, emptyScene('r'), undefined, 'A');
    expect(useEditorStore.getState().version).toBe(9);
    expect(useEditorStore.getState().dirty).toBe(false);
    useEditorStore.getState().markSaved(10);
    expect(useEditorStore.getState().version).toBe(10);
  });
});
