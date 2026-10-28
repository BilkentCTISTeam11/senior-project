// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import type * as ReactI18next from 'react-i18next';
import type * as CreditsApi from '../../catalog/credits.api';
import type { CatalogCredits, ModelCredit, ProductCredits } from '../../catalog/credits.api';
import { CreditsPage } from '../../pages/CreditsPage';
import { CreditLink, ModelCreditView, ProductCreditsSection } from './CreditLines';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const state = vi.hoisted(() => ({
  product: { data: undefined } as { data: unknown },
  catalog: { data: undefined, isPending: false, isError: false } as {
    data: unknown;
    isPending: boolean;
    isError: boolean;
  },
  lastCatalogQuery: undefined as unknown,
}));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof ReactI18next>()),
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options ? `${key} ${JSON.stringify(options)}` : key,
  }),
}));
vi.mock('../../catalog/credits.api', async (importOriginal) => ({
  ...(await importOriginal<typeof CreditsApi>()),
  useProductCredits: () => state.product,
  useCatalogCredits: (query: unknown) => {
    state.lastCatalogQuery = query;
    return state.catalog;
  },
}));

const abo: ModelCredit = {
  source: 'abo',
  licenceId: 'CC-BY-4.0',
  licenceName: 'CC BY 4.0',
  licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
  author: 'Amazon.com',
  attribution: 'Amazon.com — CC-BY-4.0',
  changes: 'origin translation; optimisation',
  sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html',
  generator: null,
  photo: null,
  images: [
    {
      role: 'catalogue_photo',
      licenceId: 'CC-BY-4.0',
      licenceName: 'CC BY 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
      author: 'Amazon.com',
      attribution: 'a',
      sourceUrl: 'https://example.com/1.jpg',
      changes: 'unmodified',
    },
    {
      role: 'catalogue_photo',
      licenceId: 'CC-BY-4.0',
      licenceName: 'CC BY 4.0',
      licenceUrl: 'https://creativecommons.org/licenses/by/4.0/',
      author: 'Amazon.com',
      attribution: 'a',
      sourceUrl: 'https://example.com/2.jpg',
      changes: 'unmodified',
    },
  ],
};
const sam: ModelCredit = {
  ...abo,
  source: 'renoda-sam3d',
  licenceId: 'LicenseRef-Meta-SAM',
  licenceName: 'SAM License (Meta)',
  licenceUrl: 'https://github.com/facebookresearch/sam-3d-objects/blob/main/LICENSE',
  author: 'Renoda (generated via fal-ai/sam-3/3d-objects)',
  generator: { name: 'fal-ai/sam-3/3d-objects', termsUrl: 'https://fal.ai/legal/terms-of-service' },
  photo: {
    author: 'Vivilia .com',
    licenceId: 'CC-BY-2.0',
    licenceName: 'CC BY 2.0',
    licenceUrl: 'https://creativecommons.org/licenses/by/2.0/',
    sourceUrl: 'https://example.com/p.jpg',
    changes: 'brand logos painted out',
  },
  images: [],
};

const mounted: { root: Root; container: HTMLElement }[] = [];
async function mount(node: React.ReactNode) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  mounted.push({ root, container });
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter>{node}</MemoryRouter>
      </QueryClientProvider>,
    );
  });
  return container;
}
afterEach(async () => {
  for (const { root, container } of mounted.splice(0)) {
    await act(async () => root.unmount());
    container.remove();
  }
  state.product = { data: undefined };
});

it('credits an ABO model and groups photos that share author and licence', async () => {
  const el = await mount(<ModelCreditView credit={abo} />);
  expect(el.textContent).toContain('Amazon.com');
  expect(el.textContent).toContain('CC BY 4.0');
  expect(el.textContent).toContain('credits.changed');
  expect(el.textContent).toContain('origin translation; optimisation');
  expect(el.textContent).toContain('credits.unmodified');
  const links = [...el.querySelectorAll('a')];
  expect(links.every((a) => a.rel.includes('noopener') && a.target === '')).toBe(true);
  expect(links.map((a) => a.href)).toContain('https://creativecommons.org/licenses/by/4.0/');
  // One grouped photo line carrying both source links.
  expect(el.textContent?.match(/credits\.photos/g)).toHaveLength(1);
  expect(links.map((a) => a.href)).toEqual(
    expect.arrayContaining(['https://example.com/1.jpg', 'https://example.com/2.jpg']),
  );
});

it('shows the SAM generator terms and the credited source photo', async () => {
  const el = await mount(<ModelCreditView credit={sam} />);
  expect(el.textContent).toContain('fal-ai/sam-3/3d-objects');
  expect(el.textContent).toContain('credits.generatorTerms');
  expect(el.textContent).toContain('credits.sourcePhoto');
  expect(el.textContent).toContain('Vivilia .com');
  expect(el.textContent).toContain('CC BY 2.0');
  expect([...el.querySelectorAll('a')].map((a) => a.href)).toContain(
    'https://fal.ai/legal/terms-of-service',
  );
});

it('renders no product credits section without provenance and one with it', async () => {
  state.product = {
    data: { productSlug: 'x', productName: 'X', models: [] } satisfies ProductCredits,
  };
  const none = await mount(<ProductCreditsSection slug="x" />);
  expect(none.querySelector('[data-testid="product-credits"]')).toBeNull();
  state.product = {
    data: { productSlug: 'x', productName: 'X', models: [abo] } satisfies ProductCredits,
  };
  const some = await mount(<ProductCreditsSection slug="x" />);
  expect(some.querySelector('[data-testid="product-credits"]')).not.toBeNull();
  expect(some.querySelector('a[href="/credits"]')).not.toBeNull();
});

it('lists licence groups and per-product credits on the global page, read-only', async () => {
  const { images: _images, ...aboItem } = abo;
  const data: CatalogCredits = {
    groups: [
      {
        source: 'abo',
        licenceId: 'CC-BY-4.0',
        licenceName: 'CC BY 4.0',
        licenceUrl: abo.licenceUrl,
        author: 'Amazon.com',
        attribution: abo.attribution,
        productCount: 212,
      },
    ],
    items: [{ ...aboItem, productSlug: 'clock', productName: 'Wall Clock' }],
    page: 1,
    pageSize: 50,
    total: 120,
  };
  state.catalog = { data, isPending: false, isError: false };
  const el = await mount(<CreditsPage />);
  expect(el.textContent).toContain('credits.title');
  expect(el.textContent).toContain('Amazon.com — CC-BY-4.0');
  expect(el.textContent).toContain('credits.products {"count":212}');
  expect(el.querySelector('a[href="/p/clock"]')?.textContent).toBe('Wall Clock');
  expect(el.textContent).toContain('credits.pageOf {"page":1,"pages":3}');
  expect(el.querySelector('input, textarea, select, form')).toBeNull();
  // Source filter chips re-query page 1 for that source.
  const chip = [...el.querySelectorAll('button')].find(
    (b) => b.textContent === 'credits.sources.renoda-sam3d',
  );
  await act(async () => chip?.click());
  expect(state.lastCatalogQuery).toEqual({ source: 'renoda-sam3d', page: 1 });
});

it('gives repeated link texts a distinct accessible name and no new-tab hint', async () => {
  const el = await mount(<ModelCreditView credit={abo} />);
  const names = [...el.querySelectorAll('a')].map((a) => a.getAttribute('aria-label'));
  expect(names.some((n) => n?.includes('credits.newTab'))).toBe(false);
  expect(names).toContain('credits.source (credits.model)');
  expect(names).toContain('credits.source 1 (credits.photos 1)');
  expect(new Set(names).size).toBe(names.length);
});

it('renders a non-http(s) credit URL as plain text, never as a link', async () => {
  const el = await mount(
    <>
      <CreditLink href="javascript:alert(1)">bad</CreditLink>
      <CreditLink href="data:text/html,x">data</CreditLink>
      <CreditLink href="https://ok.example/x">ok</CreditLink>
    </>,
  );
  expect([...el.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['ok']);
  expect(el.textContent).toContain('bad');
  expect(el.innerHTML).not.toContain('javascript:');
  const unsafe = await mount(
    <ModelCreditView
      credit={{ ...abo, licenceUrl: 'javascript:alert(1)', sourceUrl: 'ftp://x', images: [] }}
    />,
  );
  expect([...unsafe.querySelectorAll('a')]).toHaveLength(0);
  expect(unsafe.textContent).toContain('CC BY 4.0');
});

it('opens external credit links in the same tab (browser Back works), keeping rel', async () => {
  const el = await mount(<CreditLink href="https://ok.example/x">ok</CreditLink>);
  const link = el.querySelector('a')!;
  expect(link.hasAttribute('target')).toBe(false);
  expect(link.getAttribute('rel')).toBe('noopener noreferrer nofollow');
  expect(link.getAttribute('aria-label')).toBe('ok');
});
