// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addToSampleList,
  clearSampleLists,
  readSampleList,
  removeFromSampleList,
  rememberSampleProject,
  rememberedSampleProject,
  resetSampleListForTests,
  sampleLineKey,
  SAMPLE_LIST_MAX,
  useSampleList,
  type SampleListItem,
} from './sampleList.store';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const item = (n: number, over: Partial<SampleListItem> = {}): SampleListItem => ({
  productId: `p${n}`,
  variantId: null,
  productName: `Ürün ${n}`,
  variantName: null,
  ...over,
});
const stored = () => Object.keys(localStorage).filter((k) => k.startsWith('keyif.samples.'));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  resetSampleListForTests();
});
afterEach(() => vi.restoreAllMocks());

describe('PRO-V1-25 sample list', () => {
  it('keeps one list per user and project, also after a reload', () => {
    addToSampleList('u1', 'a', [item(1)]);
    addToSampleList('u1', 'b', [item(2)]);
    resetSampleListForTests(); // a reload: only the storage is left
    expect(readSampleList('u1', 'a')).toEqual([item(1)]);
    expect(readSampleList('u1', 'b')).toEqual([item(2)]);
    expect(readSampleList('u2', 'a')).toEqual([]);
  });

  it('takes several items, counts each product and variant once', () => {
    expect(
      addToSampleList('u1', 'a', [
        item(1),
        item(1),
        item(1, { variantId: 'v1', variantName: 'Gri' }),
      ]),
    ).toEqual({
      added: 2,
      present: 1,
      full: false,
    });
    expect(addToSampleList('u1', 'a', [item(1)])).toEqual({ added: 0, present: 1, full: false });
    expect(readSampleList('u1', 'a').map(sampleLineKey)).toEqual(['p1:', 'p1:v1']);
  });

  it('stops at the most samples one request can hold', () => {
    const many = Array.from({ length: SAMPLE_LIST_MAX + 2 }, (_, i) => item(i));
    expect(addToSampleList('u1', 'a', many)).toEqual({
      added: SAMPLE_LIST_MAX,
      present: 0,
      full: true,
    });
    expect(readSampleList('u1', 'a')).toHaveLength(SAMPLE_LIST_MAX);
  });

  it('stores ids and names only, whatever a caller hands over', () => {
    addToSampleList('u1', 'a', [{ ...item(1), addressLine: 'Örnek Sokak 1' } as SampleListItem]);
    expect(localStorage.getItem(stored()[0]!)).not.toContain('Örnek Sokak');
  });

  it('removes lines and leaves no record of an empty list', () => {
    addToSampleList('u1', 'a', [item(1), item(2)]);
    removeFromSampleList('u1', 'a', [sampleLineKey(item(1))]);
    expect(readSampleList('u1', 'a')).toEqual([item(2)]);
    removeFromSampleList('u1', 'a', [sampleLineKey(item(2))]);
    expect(stored()).toEqual([]);
  });

  it('clears every list and the remembered project, and leaves other records alone', () => {
    localStorage.setItem('keyif.locale', 'tr');
    addToSampleList('u1', 'a', [item(1)]);
    addToSampleList('u2', 'b', [item(1)]);
    rememberSampleProject('u1', 'a');
    clearSampleLists();
    expect(stored()).toEqual([]);
    expect(readSampleList('u1', 'a')).toEqual([]);
    expect(rememberedSampleProject('u1')).toBeNull();
    expect(localStorage.getItem('keyif.locale')).toBe('tr');
  });

  it('clears only a deleted project', () => {
    addToSampleList('u1', 'a', [item(1)]);
    addToSampleList('u1', 'b', [item(2)]);
    rememberSampleProject('u1', 'a');
    clearSampleLists('a');
    expect(readSampleList('u1', 'a')).toEqual([]);
    expect(readSampleList('u1', 'b')).toEqual([item(2)]);
    expect(rememberedSampleProject('u1')).toBeNull();
  });

  it('remembers the chosen project for this session and this user only', () => {
    rememberSampleProject('u1', 'a');
    resetSampleListForTests();
    expect(rememberedSampleProject('u1')).toBe('a');
    expect(rememberedSampleProject('u2')).toBeNull();
  });

  it('a full storage keeps the list in memory for the session', () => {
    addToSampleList('u1', 'a', [item(1)]);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    expect(addToSampleList('u1', 'a', [item(2)]).added).toBe(1);
    expect(readSampleList('u1', 'a')).toEqual([item(1), item(2)]); // the storage still holds only the first
    clearSampleLists();
    expect(readSampleList('u1', 'a')).toEqual([]);
  });

  it('a blocked storage is no error', () => {
    for (const method of ['getItem', 'setItem', 'removeItem', 'key'] as const)
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    addToSampleList('u1', 'a', [item(1)]);
    expect(readSampleList('u1', 'a')).toEqual([item(1)]);
    rememberSampleProject('u1', 'a');
    expect(rememberedSampleProject('u1')).toBe('a');
    clearSampleLists();
    expect(readSampleList('u1', 'a')).toEqual([]);
  });

  it.each([
    ['no JSON', '{oops'],
    ['no list', '{"a":1}'],
    [
      'broken lines',
      JSON.stringify([null, { productId: 3 }, { productId: 'p1', productName: 'x', variantId: 4 }]),
    ],
  ])('reads a damaged record as empty (%s)', (_name, text) => {
    addToSampleList('u1', 'a', [item(1)]);
    const key = stored()[0]!;
    resetSampleListForTests();
    localStorage.setItem(key, text);
    expect(readSampleList('u1', 'a')).toEqual([]);
  });

  it('the screen follows a change here and in another tab', async () => {
    const element = document.createElement('div');
    const root = createRoot(element);
    const Shown = () => (
      <p>
        {useSampleList('u1', 'a')
          .map((i) => i.productName)
          .join(',')}
      </p>
    );
    await act(async () => root.render(<Shown />));
    await act(async () => void addToSampleList('u1', 'a', [item(1)]));
    expect(element.textContent).toBe('Ürün 1');
    const key = stored()[0]!;
    await act(async () => {
      localStorage.setItem(key, JSON.stringify([item(2)]));
      window.dispatchEvent(new StorageEvent('storage', { key }));
    });
    expect(element.textContent).toBe('Ürün 2');
    await act(async () => root.unmount());
  });
});
