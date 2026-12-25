// @vitest-environment jsdom
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { PresentationCard } from './PresentationCard';
import type { ProjectDetail } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/** docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md §3: what the form says about a refused render, and that nothing typed is lost. */
const state = vi.hoisted(() => ({ answer: undefined as unknown, sent: [] as FormData[] }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
    if (options.method !== 'POST') return path.endsWith('/presentations') ? [] : { id: 'u1', name: 'T', entitlements: {} };
    state.sent.push(options.body as FormData);
    if (state.answer instanceof Error) throw state.answer;
    return state.answer;
  },
}));
vi.mock('../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const refusal = (statusCode: number, code: string, details?: unknown) => new ApiError({ statusCode, code, message: 'server text', details });
beforeEach(() => { state.sent.length = 0; });

const TEXT = {
  tr: { title: 'Sunum başlığı', publish: 'Sunumu yayınla', chosen: '3 dosya seçildi' },
  en: { title: 'Presentation title', publish: 'Publish presentation', chosen: '3 files chosen' },
};
const file = (name: string, contentType = 'image/png', size = 4) => new File([new Uint8Array(size)], name, { type: contentType });
async function form(lng: 'tr' | 'en') {
  const project = { id: 'p1', name: 'P', homes: [{ id: 'h', name: 'Ev', designSets: [{ id: 's', name: 'Set' }] }] } as unknown as ProjectDetail;
  const { element } = await mount([{ path: '/', element: <PresentationCard project={project} /> }], '/', lng);
  await click(element.querySelector('input[type="checkbox"]')); // without the plan
  await type(byLabel(element, TEXT[lng].title), 'İlk');
  const pick = async (files: File[]) => {
    const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: files, configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const publish = async () => { await click(buttonByText(element, TEXT[lng].publish)); await flush(); };
  const alert = () => element.querySelector('[role="alert"]')?.textContent ?? '';
  return { element, pick, publish, alert };
}

describe.each(['tr', 'en'] as const)('renders of a presentation (%s)', (lng) => {
  it('names both limits before the upload and for a file that is refused there', async () => {
    const f = await form(lng);
    const label = f.element.querySelector('input[type="file"]')!.closest('label')!.textContent!;
    expect(label).toContain('10 MB');
    expect(label).toContain(lng === 'tr' ? '40 megapiksel' : '40 megapixels');
    await f.pick([file('çizim.gif', 'image/gif')]);
    expect(f.alert()).toContain('çizim.gif');
    expect(f.alert()).toContain('10 MB');
    expect(f.alert()).toContain(lng === 'tr' ? '40 megapiksel' : '40 megapixels');
  });

  it('says which file was refused and what to do, keeps the form, and publishes on the next try', async () => {
    const f = await form(lng);
    await f.pick([file('salon.png'), file('mutfak.png'), file('hol.png')]);
    const expected: [Error, string[]][] = [
      [refusal(400, 'INVALID_IMAGE', { index: 1 }), ['mutfak.png', 'JPEG', '40 mega']],
      [refusal(400, 'PHOTO_TOO_COMPLEX', { index: 2 }), ['hol.png', 'JPEG', lng === 'tr' ? 'yeniden ekle' : 'add it again']],
      [refusal(413, 'PAYLOAD_TOO_LARGE'), ['10 MB']],
      [refusal(429, 'PHOTO_BUSY'), [lng === 'tr' ? 'Biraz sonra tekrar dene' : 'Try again shortly']],
      [refusal(503, 'UPLOAD_UNAVAILABLE'), [lng === 'tr' ? 'Dosyalar şu an alınamıyor' : "Files can't be received"]],
      [refusal(503, 'PREPARATION_TIMEOUT'), [lng === 'tr' ? 'Daha az ya da daha küçük dosyayla tekrar dene' : 'Try again with fewer or smaller files']],
      // Without a usable place the general text shows, never the server's.
      [refusal(400, 'INVALID_IMAGE', { index: 9 }), ['JPEG']],
    ];
    for (const [error, words] of expected) {
      state.answer = error;
      await f.publish();
      for (const word of words) expect(f.alert()).toContain(word);
      expect(f.alert()).not.toContain('server text');
      expect(byLabel(f.element, TEXT[lng].title)!.value).toBe('İlk');
      expect(f.element.textContent).toContain(TEXT[lng].chosen);
    }
    state.answer = { version: 1 };
    await f.publish();
    expect(f.alert()).toBe('');
    expect(state.sent.at(-1)!.getAll('renders')).toHaveLength(3);
  });
});
