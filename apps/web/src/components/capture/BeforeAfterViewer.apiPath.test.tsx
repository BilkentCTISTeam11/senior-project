// @vitest-environment jsdom
import type { i18n as I18n } from 'i18next';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../../api/client';
import { ApiError } from '../../api/client';
import en from '../../i18n/locales/en.json';
import { BeforeAfterViewer } from './BeforeAfterViewer';
import { captureTestI18n } from './captureTestI18n';

/** OC-10a part 13: the viewer with views of the caller's (the photo-model cameras) and images that are API files. */
const mocks = vi.hoisted(() => ({ apiBlob: vi.fn() }));
vi.mock('../../api/client', async (original) => ({ ...(await original<typeof Client>()), apiBlob: mocks.apiBlob }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let i18n: I18n;
let root: Root;
let host: HTMLDivElement;
let made: string[];
let revoked: string[];
beforeEach(async () => {
  i18n = await captureTestI18n({ lng: 'en' });
  made = [];
  revoked = [];
  mocks.apiBlob.mockReset();
  mocks.apiBlob.mockImplementation(async (path: string) => {
    if (path.includes('gone')) throw new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'gone' });
    return new Blob(['png'], { type: 'image/png' });
  });
  vi.stubGlobal('URL', Object.assign(URL, {
    createObjectURL: vi.fn(() => (made.push(`blob:v/${made.length + 1}`), made.at(-1)!)),
    revokeObjectURL: vi.fn((url: string) => void revoked.push(url)),
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

type View = 'front' | 'front_left';
const panes = (after: string) => [
  { id: 'before', label: 'Version 1', images: [{ view: 'front' as View, source: { apiPath: '/v1/front' } }, { view: 'front_left' as View, source: { apiPath: '/v1/front_left' } }] },
  { id: 'after', label: 'Version 2', images: [{ view: 'front' as View, source: { apiPath: after } }] },
];

describe('BeforeAfterViewer with `views` and `{ apiPath }` images', () => {
  it('the caller\'s views and labels, no axes note, files fetched with the token as blobs and revoked when the viewer goes', async () => {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <BeforeAfterViewer<View> identity="v1>v2" panes={panes('/v2/front')} views={[{ view: 'front', label: 'Front' }, { view: 'front_left', label: 'Front left' }]} selectedView="front" onSelectView={() => undefined} axesNote={false} />
      </I18nextProvider>,
    ));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect([...host.querySelectorAll('[role="radio"]')].map((radio) => radio.textContent)).toEqual(['Front', 'Front left']);
    expect(host.textContent).not.toContain(en.captureReview.axesNote);
    expect(mocks.apiBlob.mock.calls.map(([path]) => path).sort()).toEqual(['/v1/front', '/v1/front_left', '/v2/front']);
    expect([...host.querySelectorAll('img')].map((img) => img.getAttribute('src')).sort()).toEqual(made.slice().sort());
    act(() => root.unmount());
    root = createRoot(host);
    expect(revoked.sort()).toEqual(made.slice().sort());
  });

  it('lazy: only the shown view is fetched; a view chosen later is fetched then and stays', async () => {
    function Lazy() {
      const [view, setView] = useState<View>('front');
      return <BeforeAfterViewer<View> identity="v1>v2" panes={panes('/v2/front')} views={[{ view: 'front', label: 'Front' }, { view: 'front_left', label: 'Front left' }]} selectedView={view} onSelectView={setView} axesNote={false} lazy />;
    }
    await act(async () => root.render(<I18nextProvider i18n={i18n}><Lazy /></I18nextProvider>));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mocks.apiBlob.mock.calls.map(([path]) => path).sort()).toEqual(['/v1/front', '/v2/front']);
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')][1]!.click(); });
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(mocks.apiBlob.mock.calls.map(([path]) => path).sort()).toEqual(['/v1/front', '/v1/front_left', '/v2/front']);
    // Back to the first view: nothing is fetched again.
    await act(async () => { [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')][0]!.click(); });
    expect(mocks.apiBlob).toHaveBeenCalledTimes(3);
  });

  it('a file storage no longer has says so, without a key', async () => {
    await act(async () => root.render(
      <I18nextProvider i18n={i18n}>
        <BeforeAfterViewer<View> identity="v1>v2" panes={panes('/v2/gone')} views={[{ view: 'front', label: 'Front' }]} selectedView="front" onSelectView={() => undefined} axesNote={false} />
      </I18nextProvider>,
    ));
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(host.querySelector('[data-review-pane="after"] [data-review-image-gone]')!.textContent).toBe(en.captureReview.fileGone);
    expect(host.innerHTML).not.toMatch(/captureReview\./);
  });
});
