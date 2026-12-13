// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { ProjectPage } from './ProjectPage';
import { ProjectSharePage } from './ProjectSharePage';
import { ProjectsPage } from './ProjectsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// The status chips sit in a ChipRow, which watches its width.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;

type Call = { path: string; method: string; body?: unknown };
const state = vi.hoisted(() => ({
  calls: [] as { path: string; method: string; body?: unknown }[],
  handler: (_path: string, _method: string, _body: unknown): unknown => undefined,
}));
vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof Client>();
  return {
    ...actual,
    api: async (path: string, options: { method?: string; body?: unknown } = {}) => {
      const method = options.method ?? 'GET';
      state.calls.push({ path, method, body: options.body });
      const result = state.handler(path, method, options.body);
      if (result instanceof Error) throw result;
      return result;
    },
  };
});
// useMe reads /users/me only for a signed-in principal.
vi.mock('../auth/auth.store', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useAuthStore: (select: (s: { principal: unknown }) => unknown) => select({ principal: { id: 'u1' } }) };
});

const { ApiError } = await vi.importActual<typeof Client>('../api/client');
const apiError = (statusCode: number, code: string) => new ApiError({ statusCode, code, message: code });
const at = '2026-12-01T00:00:00.000Z';
const calls = (method: string, re: RegExp): Call[] => state.calls.filter((c) => c.method === method && re.test(c.path));

let proTools = true;
const client = { id: 'c1', name: 'Ayşe H.', email: 'ayse@example.test', phone: null, note: null };
const summary = { id: 'p1', name: 'Çankaya daire', status: 'ACTIVE', note: null, client, homeCount: 1, createdAt: at, updatedAt: at };
const home = {
  id: 'h1', name: 'Salon evi', levelCount: 1, spaceCount: 2, primaryRoomId: 'r1', linkedAt: at,
  designSets: [{ id: 's1', name: 'Konsept 1', memberCount: 2, thumbnailUrl: null, updatedAt: at }],
  designs: [{ id: 'd1', name: 'Taslak', roomId: 'r1', roomName: 'Salon', thumbnailUrl: null, updatedAt: at }],
};
let detail: Record<string, unknown>;

beforeEach(() => {
  state.calls.length = 0;
  proTools = true;
  detail = { ...summary, homes: [home] };
  state.handler = baseHandler;
});
function baseHandler(path: string, method: string, body: unknown): unknown {
  if (path === '/users/me') return { id: 'u1', entitlements: { proTools } };
  if (path.startsWith('/projects') && method === 'GET' && !path.startsWith('/projects/')) return [summary];
  if (path === '/projects/p1' && method === 'GET') return detail;
  if (path === '/projects/p1' && method === 'PATCH') return { ...detail, ...(body as object) };
  if (path === '/projects/p1/shares' && method === 'GET') return [];
  if (path === '/projects/p1/shares' && method === 'POST') return { id: 'sh1', token: 't'.repeat(43), url: `https://renoda.test/share/project/${'t'.repeat(43)}`, createdAt: at, expiresAt: null };
  if (path === '/projects/p1/homes/h2' && method === 'PUT') return apiError(409, 'HOME_IN_OTHER_PROJECT');
  if (path === '/projects/p1/homes/h1' && method === 'DELETE') return { ...detail, homes: [], homeCount: 0 };
  if (path === '/homes') return [{ id: 'h1', name: 'Salon evi' }, { id: 'h2', name: 'Başka ev' }];
  if (path === '/clients') return [{ ...client, projectCount: 1, createdAt: at, updatedAt: at }];
  return undefined;
}

const routes = [
  { path: '/projects', Component: ProjectsPage },
  { path: '/projects/:id', Component: ProjectPage },
  { path: '/share/project/:token', Component: ProjectSharePage },
  { path: '/homes/:id', Component: () => <p>home page</p> },
  { path: '/homes/:id/designs/:setId', Component: () => <p>set page</p> },
  { path: '/editor/:designId', Component: () => <p>editor</p> },
];

it('lists projects with status, client and home count; the status filter asks the API', async () => {
  const { element, router, done } = await mount(routes, '/projects');
  await flush();
  const card = element.querySelector('[data-testid="project-card-p1"]')!;
  expect(card.textContent).toContain('Çankaya daire');
  expect(card.textContent).toContain('Active · Ayşe H.');
  expect(card.textContent).toContain('1 home');
  await click(buttonByText(element, 'On hold'));
  expect(calls('GET', /^\/projects\?status=ON_HOLD$/)).toHaveLength(1);
  await flush();
  await click(element.querySelector('[data-testid="project-card-p1"]')); // the filtered list renders new cards
  expect(router.state.location.pathname).toBe('/projects/p1');
  done();
});

it('creates a project with a new client and opens it', async () => {
  state.handler = (path, method, body) => {
    if (path === '/projects' && method === 'POST') return { ...summary, id: 'p1', homes: [] };
    if (path === '/projects' && method === 'GET') return [];
    return baseHandler(path, method, body);
  };
  const { element, router, done } = await mount(routes, '/projects');
  await flush();
  expect(element.textContent).toContain('No projects yet');
  await click(buttonByText(element, 'New project'));
  const form = element.querySelector('[data-testid="project-form"]')!;
  const submit = buttonByText(form, 'Open project')!;
  await type(byLabel(form, 'Project name'), ' Çankaya daire ');
  expect(submit.disabled).toBe(true); // a new client needs a name
  await type(byLabel(form, 'Client name'), 'Ayşe H.');
  await type(byLabel(form, 'E-mail'), 'ayse@example.test');
  await click(submit);
  await flush();
  expect(calls('POST', /^\/projects$/)[0]!.body).toEqual({ name: 'Çankaya daire', client: { name: 'Ayşe H.', email: 'ayse@example.test', phone: null } });
  expect(router.state.location.pathname).toBe('/projects/p1');
  done();
});

it('without Pro: no create button, a plans notice; the list still shows existing projects', async () => {
  proTools = false;
  const { element, done } = await mount(routes, '/projects');
  await flush();
  expect(buttonByText(element, 'New project')).toBeNull();
  expect(element.textContent).toContain('Client projects come with the Pro plan');
  expect(element.querySelector('a[href="/plans"]')).toBeTruthy();
  expect(element.querySelector('[data-testid="project-card-p1"]')).toBeTruthy();
  done();
});

it('project page: homes with design sets and designs link into the app; link refusal and unlink', async () => {
  const { element, done } = await mount(routes, '/projects/p1');
  await flush();
  await flush(); // the home list loads after the project
  const homes = element.querySelector('[data-testid="project-homes"]')!;
  expect(homes.querySelector('a[href="/homes/h1"]')!.textContent).toBe('Salon evi');
  expect(homes.querySelector('a[href="/homes/h1/designs/s1"]')!.textContent).toBe('Konsept 1');
  expect(homes.querySelector('a[href="/editor/d1"]')!.textContent).toBe('Taslak');
  // Only homes not yet linked are offered.
  const select = byLabel(homes, 'Link a home') as HTMLSelectElement;
  expect([...select.options].map((o) => o.value)).toEqual(['', 'h2']);
  await type(select, 'h2');
  await click(buttonByText(homes, 'Link'));
  await flush();
  expect(homes.textContent).toContain('This home is linked to another project');
  await click(buttonByText(homes, 'Remove from project'));
  await flush();
  expect(calls('DELETE', /^\/projects\/p1\/homes\/h1$/)).toHaveLength(1);
  expect(element.querySelector('[data-testid="project-homes"]')!.textContent).toContain('No home is linked');
  done();
});

it('project page: saves status, creates a read-only link and shows it; the client card keeps contact data local', async () => {
  const { element, done } = await mount(routes, '/projects/p1');
  await flush();
  const details = element.querySelector('[data-testid="project-details"]')!;
  await type(byLabel(details, 'Status'), 'COMPLETED');
  await click(buttonByText(details, 'Save'));
  await flush();
  expect(calls('PATCH', /^\/projects\/p1$/)[0]!.body).toEqual({ name: 'Çankaya daire', status: 'COMPLETED', note: null });
  const clientCard = element.querySelector('[data-testid="project-client"]')!;
  expect((byLabel(clientCard, 'E-mail') as HTMLInputElement).value).toBe('ayse@example.test');
  const shares = element.querySelector('[data-testid="project-shares"]')!;
  await click(buttonByText(shares, 'Create link'));
  await flush();
  expect(calls('POST', /^\/projects\/p1\/shares$/)[0]!.body).toEqual({});
  expect(shares.querySelector('[data-testid="project-share-url"]')!.textContent).toContain('/share/project/');
  done();
});

it('project page: a foreign or unknown project reads as not found', async () => {
  state.handler = (path, method, body) => (path === '/projects/p9' ? apiError(404, 'NOT_FOUND') : baseHandler(path, method, body));
  const { element, done } = await mount(routes, '/projects/p9');
  await flush();
  expect(element.textContent).toContain('Project not found.');
  done();
});

it('public link: names and thumbnails without contact data; an invalid link says so', async () => {
  state.handler = (path) => {
    if (path === `/public/project-shares/${'t'.repeat(43)}`)
      return { name: 'Çankaya daire', status: 'ACTIVE', designerName: 'Tasarımcı', updatedAt: at, homes: [{ name: 'Salon evi', spaceCount: 2, designSets: [{ name: 'Konsept 1', memberCount: 2, thumbnailUrl: null }], designs: [] }] };
    return apiError(404, 'NOT_FOUND');
  };
  const ok = await mount(routes, `/share/project/${'t'.repeat(43)}`);
  await flush();
  expect(ok.element.textContent).toContain('Çankaya daire');
  expect(ok.element.textContent).toContain('Tasarımcı');
  expect(ok.element.textContent).toContain('Konsept 1');
  expect(ok.element.textContent).toContain('This page is read-only.');
  ok.done();
  const bad = await mount(routes, '/share/project/nope');
  await flush();
  expect(bad.element.textContent).toContain('This link is invalid, expired or revoked.');
  bad.done();
});
