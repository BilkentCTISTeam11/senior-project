// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, click, flush, mount } from '../buildings/testkit';
import { ProjectMoodboardPage } from './ProjectMoodboardPage';
import { ProjectPage } from './ProjectPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({ paths: [] as string[], handler: (_path: string): unknown => undefined }));
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof Client>()),
  api: async (path: string, options: { method?: string } = {}) => {
    state.paths.push(`${options.method ?? 'GET'} ${path}`);
    const result = state.handler(path);
    if (result instanceof Error) throw result;
    return result;
  },
}));
vi.mock('../auth/RequireAuth', () => ({ RequireAuth: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../auth/auth.store', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }),
}));
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });

const note = (id: string) => ({
  id, kind: 'NOTE', clientVisible: false, text: 'Warm', productId: null, productName: null, variantId: null, variantName: null, externalProduct: null, colorHex: null, photo: null,
});
const external = { id: 'e1', name: 'Kilim', kind: 'RUG', anchor: 'FLOOR', width: 2, depth: 3, height: 0.01, price: null, supplierName: null, link: null, linkHost: null, photoUrl: null };
let features: Record<string, boolean> | undefined;
let answer: { project: unknown; board: unknown };

beforeEach(() => {
  document.body.innerHTML = '';
  state.paths.length = 0;
  features = { moodboard: true, externalProducts: true };
  answer = { project: undefined, board: { items: [note('a'), note('b')] } };
  state.handler = (path) => {
    if (path === '/users/me') return { id: 'u1', entitlements: { proTools: true } };
    if (path === '/projects/p1') return answer.project ?? { id: 'p1', name: 'Flat', status: 'ACTIVE', note: null, client: null, homes: [], ...(features && { features }) };
    if (path === '/projects/p1/moodboard') return answer.board;
    if (path === '/projects/p1/external-products') return [external];
    return [];
  };
});
const routes = [{ path: '/projects/:id', Component: ProjectPage }, { path: '/projects/:id/moodboard', Component: ProjectMoodboardPage }];
const open = async (path: string) => {
  const view = await mount(routes, path);
  // The card is a chunk of its own.
  await vi.waitFor(async () => {
    await flush();
    if (view.element.textContent!.includes('Loading')) throw new Error('loading');
  });
  return view;
};
const asked = () => state.paths.filter((p) => p.includes('moodboard'));

describe('the way to the moodboard (PRO-V1-24, 10.1)', () => {
  it('stands on the project page with the number of cards', async () => {
    const { element, router, done } = await open('/projects/p1');
    await vi.waitFor(async () => {
      await flush();
      expect(element.querySelector('[data-testid="project-moodboard"]')?.textContent).toContain('2 cards');
    });
    await click(element.querySelector('a[href="/projects/p1/moodboard"]'));
    expect(router.state.location.pathname).toBe('/projects/p1/moodboard');
    await flush();
    expect(element.textContent).toContain('2 / 60 cards');
    done();
  });

  it.each([['off', { moodboard: false, externalProducts: true }], ['unknown to an older API', undefined]])('is not there and asks for nothing while the feature is %s', async (_case, given) => {
    features = given;
    const { element, done } = await open('/projects/p1');
    await flush();
    await flush();
    expect(element.textContent).toContain('Flat');
    expect(element.querySelector('[data-testid="project-moodboard"]')).toBeNull();
    expect(element.innerHTML).not.toContain('moodboard');
    expect(asked()).toEqual([]);
    done();
  });

  it('says what goes with an off-platform product and with the project', async () => {
    const { element, done } = await open('/projects/p1');
    await click(element.querySelector('[aria-label="Delete Kilim"]'));
    expect(element.textContent).toContain('Its card on the moodboard is deleted too.');
    await click(buttonByText(element, 'Delete project'));
    expect(element.textContent).toContain('Its moodboard and the pictures on it are deleted too.');
    const before = asked().length;
    await click(element.querySelector('[data-testid="external-product-e1"] .bg-danger-600'));
    await flush();
    expect(asked().length).toBe(before + 1);
    done();
  });

  it('opens by its address while the feature is off', async () => {
    features = { moodboard: false };
    const { element, done } = await open('/projects/p1/moodboard');
    await flush();
    expect(element.querySelectorAll('li')).toHaveLength(2);
    expect(element.textContent).toContain('turned off');
    done();
  });

  it.each([[404], [400]])('says that there is no such project (%s)', async (status) => {
    answer.project = apiError(status, 'NOT_FOUND');
    const { element, done } = await open('/projects/p1/moodboard');
    expect(element.querySelector('[role="alert"]')!.textContent).toBe('Project not found.');
    expect(asked()).toEqual([]);
    done();
  });
});
