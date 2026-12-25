// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as Client from '../api/client';
import { buttonByText, click, flush, mount } from '../buildings/testkit';
import { PresentationCard } from '../projects/PresentationCard';
import type { ProjectDetail } from '../projects/projects.api';
import { ProjectSharePage } from './ProjectSharePage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
/**
 * docs/legal/abo-display-only.md section 2: renders, design pictures and product photos may show credited catalogue products
 * (CC BY 4.0). The answer does not say whether they do, so the way to the credits is always there, as on a shared design.
 */
const state = vi.hoisted(() => ({ project: undefined as unknown, version: undefined as unknown }));
vi.mock('../api/client', async (importOriginal) => {
  const real = await importOriginal<typeof Client>();
  return {
    ...real,
    api: async (path: string) => {
      if (path.startsWith('/public/project-shares/')) {
        if (state.project instanceof Error) throw state.project;
        return state.project;
      }
      if (path.endsWith('/presentations')) return [state.version];
      return path.includes('/presentations/') ? state.version : { id: 'u1', name: 'T', entitlements: {} };
    },
  };
});
const { ApiError } = await vi.importActual<typeof Client>('../api/client');
afterEach(() => { document.body.innerHTML = ''; });

const presentation = {
  version: 1, title: 'Sunum', note: null, homeName: 'Ev', setName: 'Set', publishedAt: new Date(0).toISOString(), currency: 'TRY', total: 1, unseen: false,
  counts: { approved: 0, changesRequested: 0, comments: 0 }, renders: [{ url: 'https://cdn/r.webp', width: 4, height: 3 }], plans: [],
  rooms: [{ name: 'Salon', total: 1, items: [{ key: 'a', name: 'Koltuk', imageUrl: 'https://cdn/p.webp', quantity: 1, unitPrice: 1, total: 1, status: null, comments: [] }], quoteOnly: [] }],
};
const home = { name: 'Ev', spaceCount: 1, designSets: [{ name: 'Set', memberCount: 1, thumbnailUrl: 'https://cdn/t.webp' }], designs: [] };
const project = (over: object) => ({ name: 'Daire', designerName: 'D', status: 'IN_PROGRESS', updatedAt: new Date(0).toISOString(), homes: [], presentation: null, ...over });
const creditLinks = (root: Element) => [...root.querySelectorAll('a[href="/credits"]')].map((a) => a.textContent);
const TEXT = { tr: 'Lisanslar ve katkılar', en: 'Licences and credits' };

describe.each(['tr', 'en'] as const)('credits on the client pages of a project (%s)', (lng) => {
  const open = async () => {
    const { element } = await mount([{ path: '/share/project/:token', element: <ProjectSharePage /> }], '/share/project/t', lng);
    await flush();
    return element;
  };

  it.each([
    ['the design pictures only', { homes: [home] }],
    ['a presentation only', { presentation }],
    ['both', { homes: [home], presentation }],
    ['nothing yet', {}],
  ])('one link to the credits with %s', async (_name, over) => {
    state.project = project(over);
    expect(creditLinks(await open())).toEqual([TEXT[lng]]);
  });

  it('no link on a dead link, which shows no picture', async () => {
    state.project = new ApiError({ statusCode: 404, code: 'NOT_FOUND', message: 'x' });
    const element = await open();
    expect(element.querySelector('[role="alert"]')).not.toBeNull();
    expect(creditLinks(element)).toEqual([]);
  });

  it('the designer sees it with the version that is open', async () => {
    state.version = presentation;
    const detail = { id: 'p1', name: 'P', homes: [] } as unknown as ProjectDetail;
    const { element } = await mount([{ path: '/', element: <PresentationCard project={detail} /> }], '/', lng);
    await flush();
    expect(creditLinks(element)).toEqual([]);
    await click(buttonByText(element, lng === 'tr' ? 'Aç' : 'Open'));
    await flush();
    expect(element.querySelector('img[src="https://cdn/p.webp"]')).not.toBeNull();
    expect(creditLinks(element)).toEqual([TEXT[lng]]);
  });
});
