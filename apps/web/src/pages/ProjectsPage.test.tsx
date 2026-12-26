// @vitest-environment jsdom
import { act } from 'react';
import { Outlet } from 'react-router';
import { beforeEach, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, byLabel, click, flush, mount, type } from '../buildings/testkit';
import { useProject } from '../projects/projects.api';
import { addToSampleList, readSampleList } from '../projects/sampleList.store';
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
const summary = { id: 'p1', name: 'Çankaya daire', status: 'ACTIVE', note: null, client, homeCount: 1, presentationUnseen: false, createdAt: at, updatedAt: at };
const home = {
  id: 'h1', name: 'Salon evi', levelCount: 1, spaceCount: 2, primaryRoomId: 'r1', linkedAt: at,
  designSets: [{ id: 's1', name: 'Konsept 1', memberCount: 2, thumbnailUrl: null, updatedAt: at }],
  designs: [{ id: 'd1', name: 'Taslak', roomId: 'r1', roomName: 'Salon', thumbnailUrl: null, updatedAt: at }],
};
let detail: Record<string, unknown>;
let versions: unknown[] = [];
let quoteRequests: unknown[] = [];
const quoteItem = (productId: string, name: string, quantity = 1) => ({
  productId,
  kind: 'product',
  name,
  variantName: null,
  quantity,
  unit: 'PIECE',
  unitPrice: 1000,
  total: 1000 * quantity,
});
const quotePreview = {
  professional: true,
  currency: 'TRY',
  vendors: [
    {
      vendorName: 'Ahşap Atölye',
      itemCount: 2,
      total: 3000,
      rooms: [{ name: 'Salon', items: [quoteItem('a1', 'Kanepe', 2)] }],
    },
    {
      vendorName: 'Işık Evi',
      itemCount: 1,
      total: 1000,
      rooms: [{ name: 'Salon', items: [quoteItem('b1', 'Lambader')] }],
    },
  ],
  skipped: [{ vendorName: 'Kapalı Mağaza', itemCount: 1, reason: 'INQUIRY_DISABLED' }],
};

beforeEach(() => {
  state.calls.length = 0;
  proTools = true;
  detail = { ...summary, homes: [home] };
  versions = [];
  quoteRequests = [];
  state.handler = baseHandler;
});
function baseHandler(path: string, method: string, body: unknown): unknown {
  if (path === '/users/me') return { id: 'u1', entitlements: { proTools } };
  if (path.startsWith('/projects') && method === 'GET' && !path.startsWith('/projects/')) return [summary];
  if (path === '/projects/p1' && method === 'GET') return detail;
  if (path === '/projects/p1' && method === 'PATCH') return { ...detail, ...(body as object) };
  if (path === '/projects/p1/shares' && method === 'GET') return [];
  if (path === '/projects/p1/presentations' && method === 'GET') return versions;
  if (path === '/projects/p1/quote-requests' && method === 'GET') return quoteRequests;
  if (path.startsWith('/projects/p1/quote-requests/preview')) return quotePreview;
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

// PRO-V1-5: presentations.
const sofa = {
  key: 'k-sofa', kind: 'product', name: 'Ege kanepe', variantName: 'Gri', vendorName: 'Sunum Mobilya', imageUrl: null, quantity: 2, unit: 'PIECE',
  unitPrice: 25000, total: 50000, status: null, statusAt: null, comments: [],
};
const floor = {
  key: 'k-floor', kind: 'surface', name: 'Meşe parke', variantName: null, vendorName: 'Sunum Mobilya', imageUrl: null, quantity: 20, unit: 'M2',
  unitPrice: 400, total: 8000, status: 'APPROVED', statusAt: at, comments: [{ kind: 'COMMENT', body: 'Bir ton açık olabilir mi?', authorName: 'Ayşe', createdAt: at }],
};
const room = { name: 'Salon', total: 58000, items: [sofa, floor], quoteOnly: ['Alt dolap tezgâhı ve süpürgeliği'] };
const counts = { approved: 1, changesRequested: 0, comments: 1 };
const v1 = { version: 1, title: 'İlk sunum', note: null, homeName: 'Salon evi', setName: 'Konsept 1', itemCount: 2, publishedAt: at, lastResponseAt: at, unseen: true, counts };
const v1Detail = { ...v1, currency: 'TRY', total: 58000, renders: [{ url: 'https://cdn.test/r1.webp', width: 2400, height: 1350 }], plans: [{ level: 'Zemin kat', url: 'https://cdn.test/plan-1.svg' }], rooms: [room] };

it('projects list: a project with unseen client answers carries a badge', async () => {
  state.handler = (path, method, body) =>
    path.startsWith('/projects') && method === 'GET' && !path.startsWith('/projects/') ? [{ ...summary, presentationUnseen: true }] : baseHandler(path, method, body);
  const { element, done } = await mount(routes, '/projects');
  await flush();
  expect(element.querySelector('[data-testid="project-card-p1"]')!.textContent).toContain('New answers');
  done();
});

it('project page: versions with the client\'s counts; opening a version shows items and answers and marks it seen', async () => {
  versions = [v1];
  state.handler = (path, method, body) => {
    if (path === '/projects/p1/presentations/1' && method === 'GET') return v1Detail;
    if (path === '/projects/p1/presentations/1/seen' && method === 'POST') return undefined;
    return baseHandler(path, method, body);
  };
  const { element, done } = await mount(routes, '/projects/p1');
  await flush();
  await flush();
  const card = element.querySelector('[data-testid="project-presentation"]')!;
  const list = card.querySelector('[data-testid="presentation-versions"]')!;
  expect(list.textContent).toContain('Version 1 · İlk sunum');
  expect(list.textContent).toContain('New answers');
  expect(list.textContent).toContain('1 approved · 0 change requests · 1 comments');
  await click(buttonByText(list, 'Open'));
  await flush();
  const items = [...card.querySelectorAll('[data-testid="presentation-item"]')];
  expect(items.map((i) => i.querySelector('p')!.textContent)).toEqual(['Ege kanepe · Gri', 'Meşe parke']);
  expect(items[1]!.textContent).toContain('Approved');
  expect(items[1]!.textContent).toContain('Bir ton açık olabilir mi?');
  expect(card.textContent).toContain('Priced by quote: Alt dolap tezgâhı ve süpürgeliği');
  expect(card.querySelector('img[src="https://cdn.test/plan-1.svg"]')).toBeTruthy();
  expect(calls('POST', /^\/projects\/p1\/presentations\/1\/seen$/)).toHaveLength(1);
  done();
});

it('project page: publishing sends one multipart request with the chosen set, title and note', async () => {
  state.handler = (path, method, body) => (path === '/projects/p1/presentations' && method === 'POST' ? { ...v1Detail, unseen: false } : baseHandler(path, method, body));
  const { element, done } = await mount(routes, '/projects/p1');
  await flush();
  await flush();
  const card = element.querySelector('[data-testid="project-presentation"]')!;
  await click(buttonByText(card, 'Publish presentation'));
  expect(card.textContent).toContain('Give the presentation a title.');
  expect(calls('POST', /presentations$/)).toHaveLength(0);
  await type(byLabel(card, 'Presentation title'), ' İlk sunum ');
  await click(card.querySelector('input[type="checkbox"]')); // without the plan: no home geometry in this test
  await click(buttonByText(card, 'Publish presentation'));
  await flush();
  const sent = calls('POST', /^\/projects\/p1\/presentations$/);
  expect(sent).toHaveLength(1);
  const form = sent[0]!.body as FormData;
  expect(form).toBeInstanceOf(FormData);
  expect(JSON.parse(form.get('meta') as string)).toEqual({ homeDesignId: 's1', title: 'İlk sunum', planLevels: [] });
  expect(form.getAll('renders')).toHaveLength(0);
  done();
});

it('public link: the presentation lets the client approve an item and write a comment', async () => {
  const token = 't'.repeat(43);
  state.handler = (path, method) => {
    if (path === `/public/project-shares/${token}` && method === 'GET')
      return {
        name: 'Çankaya daire', status: 'ACTIVE', designerName: 'Tasarımcı', updatedAt: at, homes: [],
        presentation: { version: 1, title: 'İlk sunum', note: 'Salon önerisi', homeName: 'Salon evi', setName: 'Konsept 1', publishedAt: at, currency: 'TRY', total: 58000, renders: [], plans: [], rooms: [room] },
      };
    if (path === `/public/project-shares/${token}/responses` && method === 'POST') return { itemKey: 'k-sofa', status: 'APPROVED', statusAt: at, comments: [] };
    return apiError(404, 'NOT_FOUND');
  };
  const { element, done } = await mount(routes, `/share/project/${token}`);
  await flush();
  const view = element.querySelector('[data-testid="public-presentation"]')!;
  expect(view.textContent).toContain('İlk sunum');
  expect(view.textContent).toContain('Salon önerisi');
  await type(byLabel(view, 'Your name (optional)'), 'Ayşe');
  const [sofaRow, floorRow] = [...view.querySelectorAll('[data-testid="presentation-item"]')];
  expect((buttonByText(floorRow!, 'Approve') as HTMLButtonElement).disabled).toBe(true); // already approved
  await click(buttonByText(sofaRow!, 'Approve'));
  await flush();
  expect(calls('POST', /responses$/)[0]!.body).toEqual({ version: 1, itemKey: 'k-sofa', kind: 'APPROVED', authorName: 'Ayşe' });
  await click(buttonByText(sofaRow!, 'Comment'));
  const send = buttonByText(sofaRow!, 'Send') as HTMLButtonElement;
  expect(send.disabled).toBe(true); // a comment needs text
  const area = sofaRow!.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, 'Daha koyu olsun');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(buttonByText(sofaRow!, 'Send'));
  await flush();
  expect(calls('POST', /responses$/)[1]!.body).toEqual({ version: 1, itemKey: 'k-sofa', kind: 'COMMENT', body: 'Daha koyu olsun', authorName: 'Ayşe' });
  done();
});

it('public link: the client\'s name is kept after a reload, and an empty home name leaves no gap in the version line', async () => {
  const token = 'u'.repeat(43);
  window.localStorage.removeItem('keyif.presentation.authorName');
  state.handler = (path, method) => {
    if (path === `/public/project-shares/${token}` && method === 'GET')
      return {
        name: 'Çankaya daire', status: 'ACTIVE', designerName: 'Tasarımcı', updatedAt: at, homes: [],
        presentation: { version: 1, title: 'İlk sunum', note: null, homeName: '', setName: 'Konsept 1', publishedAt: at, currency: 'TRY', total: 58000, renders: [], plans: [], rooms: [room] },
      };
    return apiError(404, 'NOT_FOUND');
  };
  const first = await mount(routes, `/share/project/${token}`);
  await flush();
  const view = first.element.querySelector('[data-testid="public-presentation"]')!;
  expect(view.textContent).toContain('Version 1 · Konsept 1 · ');
  expect(view.textContent).not.toContain('·  ·');
  await type(byLabel(view, 'Your name (optional)'), 'Ayşe');
  first.done();
  const second = await mount(routes, `/share/project/${token}`);
  await flush();
  const again = second.element.querySelector('[data-testid="public-presentation"]')!;
  expect((byLabel(again, 'Your name (optional)') as HTMLInputElement).value).toBe('Ayşe');
  second.done();
  window.localStorage.removeItem('keyif.presentation.authorName');
});

it('project page: quote request previews the sellers, sends one click for the chosen set and lists each seller as sent or answered', async () => {
  const thread = (threadId: string, vendorName: string, status: string) => ({
    threadId,
    number: 1,
    vendorName,
    vendorSlug: threadId,
    itemCount: 1,
    total: 1000,
    currency: 'TRY',
    professional: true,
    status,
    answeredAt: null,
  });
  state.handler = (path, method, body) => {
    if (path === '/projects/p1/quote-requests' && method === 'POST') {
      quoteRequests = [
        {
          id: 'q1',
          createdAt: at,
          note: 'Teslim Ocak',
          threads: [thread('t1', 'Ahşap Atölye', 'ANSWERED'), thread('t2', 'Işık Evi', 'SENT')],
          skipped: [],
        },
      ];
      return quoteRequests[0];
    }
    return baseHandler(path, method, body);
  };
  const { element, done } = await mount(routes, '/projects/p1');
  await flush();
  await flush();
  const card = element.querySelector('[data-testid="project-quote-requests"]')!;
  const preview = card.querySelector('[data-testid="quote-preview"]')!;
  expect(calls('GET', /quote-requests\/preview\?homeDesignId=s1$/)).toHaveLength(1);
  expect(preview.textContent).toContain('Requests will go to 2 sellers');
  expect(preview.textContent).toContain('Ahşap Atölye');
  expect(preview.textContent).toContain("Kapalı Mağaza: the seller isn't taking messages");
  expect(preview.textContent).toContain('Professional request');
  const area = byLabel(card, 'Note to sellers (optional)') as unknown as HTMLTextAreaElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      'Teslim Ocak',
    );
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click(buttonByText(card, 'Request quotes from 2 sellers'));
  await flush();
  expect(calls('POST', /^\/projects\/p1\/quote-requests$/)[0]!.body).toEqual({
    homeDesignId: 's1',
    note: 'Teslim Ocak',
  });
  const statuses = [...card.querySelectorAll('[data-testid="quote-status"]')].map(
    (n) => n.textContent,
  );
  expect(statuses).toEqual(['Answered', 'Sent']);
  expect(card.querySelector('a[href="/messages/t1"]')).not.toBeNull();
  done();
});

it('PRO-V1-25: the project page has the sample card; deleting the project drops its sample list', async () => {
  const sample = { productId: 'x1', variantId: null, productName: 'Kumaş', variantName: null };
  addToSampleList('u1', 'p1', [sample]);
  addToSampleList('u1', 'p2', [sample]);
  detail = { ...detail, features: { sampleRequests: true } };
  state.handler = (path, method, body) => {
    if (path.endsWith('/sample-requests')) return [];
    if (path.endsWith('/sample-requests/preview')) return { professional: false, vendors: [], refused: [] };
    return path === '/projects/p1' && method === 'DELETE' ? null : baseHandler(path, method, body);
  };
  const { element, router, done } = await mount(routes, '/projects/p1');
  await flush();
  await flush();
  expect(element.querySelector('[data-testid="project-samples"]')).not.toBeNull();
  await click(buttonByText(element, 'Delete project'));
  await click(buttonByText(element, 'Yes, delete'));
  await flush();
  expect(router.state.location.pathname).toBe('/projects');
  expect(readSampleList('u1', 'p1')).toEqual([]);
  expect(readSampleList('u1', 'p2')).toEqual([sample]);
  done();
});

it('PRO-V1-25: an address typed for one project is not in the form of the next one', async () => {
  const sample = { productId: 'x1', variantId: null, productName: 'Kumaş', variantName: null };
  const features = { sampleRequests: true };
  addToSampleList('u1', 'p1', [sample]);
  addToSampleList('u1', 'p2', [sample]);
  state.handler = (path, method, body) => {
    if (path === '/projects/p1' && method === 'GET') return { ...detail, features };
    if (path === '/projects/p2' && method === 'GET') return { ...detail, id: 'p2', name: 'Kafe', features };
    if (path.endsWith('/sample-requests/preview')) return { professional: false, vendors: [], refused: [] };
    if (path.endsWith('/sample-requests')) return [];
    return baseHandler(path.replace('/p2', '/p1'), method, body);
  };
  // Both projects stay in the cache, so the page changes the project without a loading state between them.
  const Cached = () => {
    useProject('p1');
    useProject('p2');
    return <Outlet />;
  };
  const { element, router, done } = await mount([{ Component: Cached, children: routes }], '/projects/p1');
  const city = () => byLabel(element, 'City') as HTMLInputElement;
  const open = async (id: string) => {
    await act(async () => void (await router.navigate(`/projects/${id}`)));
    await flush();
    await flush();
  };
  await flush();
  await flush();
  await open('p2');
  await type(city(), 'Ankara');
  expect(city().value).toBe('Ankara');
  await open('p1');
  expect(element.textContent).toContain('Çankaya daire');
  expect(city().value).toBe('');
  done();
});

it('shows Pro-specific empty-state copy when a Pro user has no projects yet', async () => {
  proTools = true;
  state.handler = (path, method, body) =>
    path.startsWith('/projects') && method === 'GET' && !path.startsWith('/projects/')
      ? []
      : baseHandler(path, method, body);
  const { element, done } = await mount(routes, '/projects', 'tr');
  await flush();
  await flush();
  expect(element.textContent).toContain('İlk müşteri projeni açmak için');
  expect(element.textContent).not.toContain('Pro plana geçtikten sonra');
  done();
});

it('formats quote request sentAt using the active Turkish locale', async () => {
  const sentAt = '2026-12-26T10:53:51.000Z';
  quoteRequests = [
    {
      id: 'q1',
      homeDesignId: 's1',
      createdAt: sentAt,
      threads: [{ threadId: 't1', vendorName: 'Ahşap Atölye', itemCount: 1, total: 1000, currency: 'TRY', status: 'SENT' }],
      skipped: [],
    },
  ];
  const { element, done } = await mount(routes, '/projects/p1', 'tr');
  await flush();
  await flush();
  const expected = new Date(sentAt).toLocaleString('tr');
  expect(element.querySelector('[data-testid="quote-request-list"]')?.textContent).toContain(expected);
  done();
});
