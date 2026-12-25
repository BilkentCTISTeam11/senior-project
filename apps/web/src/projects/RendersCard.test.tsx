// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, click, flush, mount } from '../buildings/testkit';
import { RendersCard } from './RendersCard';
import type { ProjectRender } from './projectRenders.api';
import type { ProjectDetail } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** docs/tasks/pro/PRO-V1-7b-batch-render.md section 5 (project page) and 5a (which flags show what). */
const state = vi.hoisted(() => ({ calls: [] as string[], rows: [] as unknown, onDelete: undefined as unknown }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string } = {}) => {
    state.calls.push(`${options.method ?? 'GET'} ${path}`);
    if (options.method === 'DELETE') {
      if (state.onDelete instanceof Error) throw state.onDelete;
      state.rows = (state.rows as ProjectRender[]).filter((r) => !path.endsWith(r.id));
      return undefined;
    }
    if (state.rows instanceof Error) throw state.rows;
    return state.rows;
  },
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');

const render = (id: string, over: Partial<ProjectRender> = {}): ProjectRender => ({
  id, batchId: 'b1', position: 0, name: `Kamera ${id}`, designId: 'd1', designName: 'Açık tonlar', width: 2400, height: 1500,
  url: `https://cdn.example/${id}.webp`, thumbUrl: `https://cdn.example/${id}-s.webp`, createdAt: '2026-12-20T10:00:00.000Z', ...over,
});
type Features = NonNullable<ProjectDetail['features']>;
const on: Features = { projectRenders: true, savedCameras: true };
async function card(features?: Features, lng: 'tr' | 'en' = 'en') {
  const project = { id: 'p1', name: 'P', homes: [], ...(features ? { features } : {}) } as unknown as ProjectDetail;
  const view = await mount([{ path: '/', element: <RendersCard project={project} /> }], '/', lng);
  await flush();
  await flush();
  return view;
}
const names = (element: Element) => [...element.querySelectorAll('[data-testid^="project-render-"]')].map((e) => e.getAttribute('data-testid')!.slice('project-render-'.length));

beforeEach(() => {
  state.calls.length = 0;
  state.rows = [];
  state.onDelete = undefined;
  vi.stubEnv('VITE_RENDER', 'true');
});
afterEach(() => {
  vi.unstubAllEnvs();
  document.body.innerHTML = '';
});

describe('renders card (PRO-V1-7b)', () => {
  it('shows the pictures by batch, the newest batch first, in the order of the cameras', async () => {
    // As the API sends them: newest first. The last picture of the older batch was stored after a retry, later than the newer batch.
    state.rows = [
      render('a2', { position: 1, createdAt: '2026-12-22T09:00:00.000Z' }),
      render('b2', { batchId: 'b2', position: 1, designName: 'Koyu', createdAt: '2026-12-21T10:01:00.000Z' }),
      render('b1', { batchId: 'b2', designName: 'Koyu', createdAt: '2026-12-21T10:00:00.000Z' }),
      render('a3', { position: 2 }), render('a1'),
    ];
    const { element } = await card(on, 'tr');
    expect(names(element)).toEqual(['b1', 'b2', 'a1', 'a2', 'a3']);
    const [first, second] = [...element.querySelectorAll('[data-testid="render-batch"]')];
    expect(first!.textContent).toContain('Koyu');
    expect(first!.textContent).toContain('21.12.2026');
    expect(second!.textContent).toContain('Açık tonlar');
    expect(second!.textContent).toContain('20.12.2026');
    const item = element.querySelector('[data-testid="project-render-a1"]')!;
    expect(item.textContent).toContain('Kamera a1');
    expect(item.querySelector('img')!.getAttribute('src')).toBe('https://cdn.example/a1-s.webp');
    const link = item.querySelector('a')!;
    expect([link.getAttribute('href'), link.target, link.rel, link.getAttribute('aria-label')]).toEqual(['https://cdn.example/a1.webp', '_blank', 'noreferrer', 'Aç: Kamera a1']);
    expect([...element.querySelectorAll('a')].at(-1)!.getAttribute('href')).toBe('/credits'); // the pictures may show credited models
  });

  it('asks before it deletes, and says what stays', async () => {
    state.rows = [render('a1'), render('a2', { position: 1 })];
    const { element } = await card(on);
    const bin = () => element.querySelector<HTMLButtonElement>('button[aria-label="Delete: Kamera a1"]')!;
    await click(bin());
    const question = element.querySelector('[role="alert"]')!;
    expect(question.textContent).toContain('Published presentations keep their own copy');
    expect(question.textContent).toContain('up to a day');
    await click(buttonByText(element, 'Cancel'));
    expect(element.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).toBe(bin());
    expect(state.calls.some((c) => c.startsWith('DELETE'))).toBe(false);
    await click(bin());
    await click(buttonByText(element, 'Delete'));
    await flush();
    expect(state.calls).toContain('DELETE /projects/p1/renders/a1');
    expect(names(element)).toEqual(['a2']);
    expect(element.contains(document.activeElement)).toBe(true);
  });

  it('a failed deletion is told and can be tried again; a picture that is gone already leaves the list', async () => {
    state.rows = [render('a1')];
    const { element } = await card(on);
    state.onDelete = new ApiError({ statusCode: 500, code: 'INTERNAL_ERROR', message: 'server text' });
    await click(element.querySelector('button[aria-label="Delete: Kamera a1"]'));
    await click(buttonByText(element, 'Delete'));
    await flush();
    expect(element.querySelector('[role="alert"]')!.textContent).not.toContain('server text');
    expect(names(element)).toEqual(['a1']);
    state.onDelete = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'gone' });
    state.rows = [];
    await click(buttonByText(element, 'Delete'));
    await flush();
    await flush();
    expect(names(element)).toEqual([]);
  });

  it('stored pictures show and can be deleted while the feature is off', async () => {
    state.rows = [render('a1')];
    vi.stubEnv('VITE_RENDER', '');
    const { element } = await card({ projectRenders: false, savedCameras: false });
    expect(names(element)).toEqual(['a1']);
    expect(element.querySelector('button[aria-label="Delete: Kamera a1"]')).not.toBeNull();
  });

  it('without pictures it says how to make them only when a batch is possible here', async () => {
    expect((await card(on)).element.textContent).toContain('No renders yet');
    for (const features of [{ projectRenders: false, savedCameras: true }, { projectRenders: true, savedCameras: false }])
      expect((await card(features)).element.textContent).toBe('');
    vi.stubEnv('VITE_RENDER', '');
    expect((await card(on)).element.textContent).toBe('');
  });

  it('an older API is not asked at all; a failed list can be loaded again', async () => {
    expect((await card({ externalProducts: true })).element.textContent).toBe('');
    expect((await card()).element.textContent).toBe('');
    expect(state.calls).toEqual([]);
    state.rows = new Error('down');
    const { element } = await card(on);
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    state.rows = [render('a1')];
    await click(buttonByText(element, 'Try again'));
    await flush();
    expect(names(element)).toEqual(['a1']);
  });
});
