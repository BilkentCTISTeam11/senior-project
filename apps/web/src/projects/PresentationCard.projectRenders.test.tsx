// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { PresentationCard } from './PresentationCard';
import type { ProjectRender } from './projectRenders.api';
import type { ProjectDetail } from './projects.api';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** docs/tasks/pro/PRO-V1-7b-batch-render.md A4 and section 5: the project's stored renders in the publish form. */
const state = vi.hoisted(() => ({ renders: [] as unknown[], sent: [] as FormData[], answer: undefined as unknown, asked: [] as string[] }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
    state.asked.push(path);
    if (options.method === 'POST') {
      state.sent.push(options.body as FormData);
      if (state.answer instanceof Error) throw state.answer;
      return state.answer;
    }
    if (path === '/projects/p1/renders') return state.renders;
    if (path === '/home-designs/s1') return { id: 's1', members: [{ designId: 'light' }] };
    if (path === '/home-designs/s2') return { id: 's2', members: [{ designId: 'dark' }] };
    return path.endsWith('/presentations') ? [] : { id: 'u1', name: 'T', entitlements: {} };
  },
}));
vi.mock('../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');

const render = (id: string, designId: string, over: Partial<ProjectRender> = {}): ProjectRender => ({
  id, batchId: `batch-${designId}`, position: 0, name: `Kamera ${id}`, designId, designName: designId, width: 2400, height: 1500,
  url: `https://cdn.example/${id}.webp`, thumbUrl: `https://cdn.example/${id}-s.webp`, createdAt: '2026-12-20T10:00:00.000Z', ...over,
});
async function form(features: ProjectDetail['features'] | null = { projectRenders: false }) {
  const project = {
    id: 'p1', name: 'P', ...(features ? { features } : {}),
    homes: [{ id: 'h', name: 'Ev', designSets: [{ id: 's1', name: 'Bir' }, { id: 's2', name: 'İki' }] }],
  } as unknown as ProjectDetail;
  const { element } = await mount([{ path: '/', element: <PresentationCard project={project} /> }], '/', 'en');
  await flush();
  await flush();
  await click([...element.querySelectorAll('label')].find((l) => l.textContent?.includes('furniture plan'))!.querySelector('input')); // without the plan
  await type(byLabel(element, 'Presentation title'), 'İlk');
  const picker = () => element.querySelector('[data-testid="presentation-project-renders"]');
  const boxes = () => [...(picker()?.querySelectorAll<HTMLInputElement>('input[type="checkbox"]') ?? [])];
  const shown = () => boxes().map((b) => b.value);
  const tick = (id: string) => click(boxes().find((b) => b.value === id)!);
  const pick = async (count: number) => {
    const input = element.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { value: Array.from({ length: count }, (_, i) => new File([new Uint8Array(4)], `f${i}.png`, { type: 'image/png' })), configurable: true });
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  };
  const publish = async () => { await click(buttonByText(element, 'Publish presentation')); await flush(); await flush(); };
  const alert = () => element.querySelector('[role="alert"]')?.textContent ?? '';
  return { element, picker, boxes, shown, tick, pick, publish, alert };
}
const sentIds = () => (JSON.parse(state.sent.at(-1)!.get('meta') as string) as { renderIds?: string[] }).renderIds;

beforeEach(() => {
  state.sent.length = state.asked.length = 0;
  state.answer = { version: 1 };
  state.renders = [render('l2', 'light', { position: 1 }), render('d1', 'dark', { createdAt: '2026-12-21T10:00:00.000Z' }), render('l1', 'light')];
});
afterEach(() => { document.body.innerHTML = ''; });

describe('the project\'s renders in the publish form (PRO-V1-7b)', () => {
  it('lists the designs of the chosen set first, also after the set is changed, and sends the chosen ones in that order', async () => {
    const f = await form(); // the feature is off: stored pictures can still be used
    expect(f.shown()).toEqual(['l1', 'l2', 'd1']);
    expect(f.picker()!.querySelector('img')!.getAttribute('src')).toBe('https://cdn.example/l1-s.webp');
    await type(byLabel(f.element, 'Design set'), 's2');
    await flush();
    await flush();
    expect(f.shown()).toEqual(['d1', 'l1', 'l2']);
    await f.tick('l2');
    await f.tick('d1');
    await f.pick(1);
    await f.publish();
    expect(sentIds()).toEqual(['d1', 'l2']);
    expect(state.sent.at(-1)!.getAll('renders')).toHaveLength(1);
    expect(f.boxes().some((b) => b.checked)).toBe(false); // a published form starts empty
  });

  it('counts files and pictures together, up to 12', async () => {
    state.renders = Array.from({ length: 13 }, (_, i) => render(`r${i}`, 'light', { position: i }));
    const f = await form();
    await f.pick(10);
    await f.tick('r0');
    expect(f.boxes().every((b) => !b.disabled)).toBe(true);
    await f.tick('r1');
    expect(f.picker()!.textContent).toContain('12 / 12');
    expect(f.boxes().filter((b) => !b.disabled).map((b) => b.value)).toEqual(['r0', 'r1']); // chosen ones can still be taken back
    await f.pick(11);
    expect(f.alert()).toContain('12');
    await f.publish();
    expect(state.sent.at(-1)!.getAll('renders')).toHaveLength(10); // the refused choice changed nothing
  });

  it('a chosen picture that was deleted meanwhile leaves the choice, with a text of its own; a failed copy has one too', async () => {
    const f = await form();
    await f.tick('l1');
    await f.tick('d1');
    state.answer = new ApiError({ statusCode: 503, code: 'RENDER_COPY_FAILED', message: 'server text' });
    await f.publish();
    expect(f.alert()).toContain('could not be copied');
    state.answer = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'server text', details: { field: 'renderIds' } });
    state.renders = state.renders.filter((r) => (r as ProjectRender).id !== 'd1');
    await f.publish();
    expect(f.alert()).toContain('was deleted');
    expect(f.shown()).toEqual(['l1', 'l2']);
    state.answer = { version: 1 };
    await f.publish();
    expect(sentIds()).toEqual(['l1']);
  });

  it('looks and sends as before when the project has no pictures, and does not ask an older API', async () => {
    state.renders = [];
    const f = await form();
    expect(f.picker()).toBeNull();
    await f.publish();
    expect(JSON.parse(state.sent.at(-1)!.get('meta') as string)).not.toHaveProperty('renderIds');
    expect(state.asked).not.toContain('/home-designs/s1');
    document.body.innerHTML = '';
    state.asked.length = 0;
    await form(null);
    expect(state.asked).not.toContain('/projects/p1/renders');
  });
});
