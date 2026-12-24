// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import { externalEditorProduct } from '../external/externalItems';
import { externalRow } from '../external/external.fixtures';
import { loadProxyTexture } from './proxyTexture';

const written: string[] = [];
beforeEach(() => {
  written.length = 0;
  const context = new Proxy({}, {
    get: (_target, key) =>
      key === 'measureText' ? (text: string) => ({ width: text.length }) : key === 'fillText' ? (text: string) => written.push(text) : key === 'createLinearGradient' ? () => ({ addColorStop: () => {} }) : () => {},
    set: () => true,
  });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
});

it('draws the caption again after a rename, and only then (PRO-V1-8)', async () => {
  const first = await loadProxyTexture(externalEditorProduct(externalRow({ name: 'Eski ad' })));
  expect(await loadProxyTexture(externalEditorProduct(externalRow({ name: 'Eski ad' })))).toBe(first);
  const renamed = await loadProxyTexture(externalEditorProduct(externalRow({ name: 'Yeni ad' })));
  expect(renamed).not.toBe(first);
  expect(written).toEqual(['Eski ad', 'Yeni ad']);
});
