// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type HeldBlob, useHeldBlob } from './heldBlob';

const mocks = vi.hoisted(() => ({ apiBlob: vi.fn() }));
vi.mock('../api/client', () => ({ apiBlob: mocks.apiBlob }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** OC-10a part 11: private files (a version's renders and GLB) are fetched once per identity and their object URLs revoked. */
describe('useHeldBlob', () => {
  let root: Root;
  let held: HeldBlob;
  let made: string[];
  let revoked: string[];
  let signals: AbortSignal[];
  let pending: { resolve: (blob: Blob) => void; reject: (error: unknown) => void }[];
  function Probe({ identity, path, enabled }: { identity: string; path: string | null; enabled?: boolean }) {
    held = useHeldBlob(identity, path, { enabled });
    return null;
  }
  const show = (identity: string, path: string | null, enabled?: boolean) => act(async () => root.render(<Probe identity={identity} path={path} enabled={enabled} />));
  const settle = (index: number, blob: Blob | Error = new Blob(['x'])) =>
    act(async () => {
      if (blob instanceof Error) pending[index]!.reject(blob);
      else pending[index]!.resolve(blob);
      await Promise.resolve();
    });

  beforeEach(() => {
    made = [];
    revoked = [];
    signals = [];
    pending = [];
    mocks.apiBlob.mockReset();
    mocks.apiBlob.mockImplementation((_path: string, options: { signal: AbortSignal }) => {
      signals.push(options.signal);
      return new Promise<Blob>((resolve, reject) => pending.push({ resolve, reject }));
    });
    vi.stubGlobal('URL', Object.assign(URL, {
      createObjectURL: vi.fn(() => {
        const url = `blob:test/${made.length + 1}`;
        made.push(url);
        return url;
      }),
      revokeObjectURL: vi.fn((url: string) => void revoked.push(url)),
    }));
    root = createRoot(document.createElement('div'));
  });
  afterEach(() => {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  });

  it('fetches the path once, shows an object URL, and revokes it on unmount', async () => {
    await show('v1:front', '/vendor/products/p/photo-model/versions/v1/renders/front');
    expect(held).toMatchObject({ state: 'loading', url: null });
    expect(mocks.apiBlob).toHaveBeenCalledTimes(1);
    expect(mocks.apiBlob.mock.calls[0]![0]).toBe('/vendor/products/p/photo-model/versions/v1/renders/front');
    await settle(0);
    expect(held).toMatchObject({ state: 'ready', url: 'blob:test/1' });
    expect(revoked).toEqual([]);
    act(() => root.unmount());
    expect(revoked).toEqual(['blob:test/1']);
    root = createRoot(document.createElement('div'));
  });

  it('a rerender or a poll with the same identity fetches nothing, even under another path', async () => {
    await show('v1:front', '/a');
    await settle(0);
    await show('v1:front', '/a');
    await show('v1:front', '/a?again');
    expect(mocks.apiBlob).toHaveBeenCalledTimes(1);
    expect(held.url).toBe('blob:test/1');
    expect(revoked).toEqual([]);
  });

  it('another identity revokes the old URL, never shows it under the new identity, and fetches the new file', async () => {
    await show('v1:front', '/a');
    await settle(0);
    await show('v2:front', '/b');
    expect(revoked).toEqual(['blob:test/1']);
    expect(held).toMatchObject({ state: 'loading', url: null });
    expect(mocks.apiBlob).toHaveBeenCalledTimes(2);
    await settle(1);
    expect(held).toMatchObject({ state: 'ready', url: 'blob:test/2' });
  });

  it('leaving while the fetch is under way aborts it, and a late answer makes no object URL', async () => {
    await show('v1:front', '/a');
    expect(signals[0]!.aborted).toBe(false);
    act(() => root.unmount());
    expect(signals[0]!.aborted).toBe(true);
    await settle(0);
    expect(made).toEqual([]);
    root = createRoot(document.createElement('div'));
  });

  it('a failed fetch ends in failed with the error and does not retry by itself; retry asks once more', async () => {
    await show('v1:front', '/a');
    const error = Object.assign(new Error('gone'), { statusCode: 404 });
    await settle(0, error);
    expect(held).toMatchObject({ state: 'failed', url: null, error });
    expect(mocks.apiBlob).toHaveBeenCalledTimes(1);
    await act(async () => held.retry());
    expect(mocks.apiBlob).toHaveBeenCalledTimes(2);
    expect(held.state).toBe('loading');
    await settle(1);
    expect(held).toMatchObject({ state: 'ready', url: 'blob:test/1', error: null });
  });

  it('nothing is fetched without a path or while not enabled; enabling fetches, disabling revokes', async () => {
    await show('v1:glb', null);
    expect(held.state).toBe('idle');
    await show('v1:glb', '/glb', false);
    expect(held.state).toBe('idle');
    expect(mocks.apiBlob).not.toHaveBeenCalled();
    await show('v1:glb', '/glb', true);
    await settle(0);
    expect(held.url).toBe('blob:test/1');
    await show('v1:glb', '/glb', false);
    expect(held).toMatchObject({ state: 'idle', url: null });
    expect(revoked).toEqual(['blob:test/1']);
  });
});
