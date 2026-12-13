// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter, useLocation } from 'react-router';
import { I18nextProvider } from 'react-i18next';
import { encodeComposeDraft } from '@keyif/scene-schema';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useAuthStore } from '../auth/auth.store';
import { testI18n } from '../test-i18n';
import { CommerceCards, parseInquiry, parseModular } from './CommerceCards';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const id = '019a1122-1234-7123-8123-123456789abc';
const inquiry = {
  productId: id,
  productSlug: 'chair',
  productName: 'Chair',
  vendorName: 'Shop',
  body: 'What is the delivery time?',
};
const modular = {
  systemId: id,
  systemSlug: 'sofa',
  systemName: 'Sofa system',
  url: '/configure/sofa',
  summary: 'Two seats',
};
let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  useAuthStore.setState({
    accessToken: 'token',
    principal: { id: 'u', email: 'u@example.test', role: 'END_USER' },
  });
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useAuthStore.setState({ principal: null, accessToken: null });
});
function Probe() {
  const location = useLocation();
  return (
    <output>
      {JSON.stringify({
        pathname: location.pathname,
        search: location.search,
        state: location.state,
      })}
    </output>
  );
}
it('accepts bounded canonical cards and only internal matching compose links', () => {
  expect(parseInquiry(inquiry)).toEqual(inquiry);
  expect(parseInquiry({ ...inquiry, body: 'x'.repeat(2001) })).toBeUndefined();
  expect(parseInquiry({ ...inquiry, productSlug: '../evil' })).toBeUndefined();
  expect(parseModular(modular)).toEqual(modular);
  const compose = encodeComposeDraft({ s: id, r: 1, f: 'grey', m: [['seat']] });
  expect(parseModular({ ...modular, url: `/configure/sofa?compose=${compose}` })).toBeTruthy();
  for (const url of [
    'https://evil.test',
    '//evil.test',
    '/configure/other',
    '/configure/sofa#bad',
    `/configure/sofa?compose=${compose}&extra=1`,
    '/configure/sofa?compose=bad',
  ])
    expect(parseModular({ ...modular, url })).toBeUndefined();
});
it('opens an account-bound draft for review without putting text in the URL', async () => {
  const i18n = await testI18n('en');
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <CommerceCards
            message={{
              id: 'm',
              role: 'assistant',
              text: 'Draft ready',
              products: [],
              inquiries: [inquiry],
              modular,
            }}
          />
          <Probe />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
  expect(container.querySelector('output')?.textContent).toContain('"pathname":"/"');
  expect(container.querySelector('a')?.getAttribute('href')).toBe('/configure/sofa');
  await act(async () => container.querySelector('button')!.click());
  expect(JSON.parse(container.querySelector('output')!.textContent!)).toEqual({
    pathname: '/messages/new',
    search: '?product=chair',
    state: { chatInquiry: { userId: 'u', productId: id, body: inquiry.body } },
  });
});
it('renders one reviewable card per inquiry draft, at most three', async () => {
  const i18n = await testI18n('en');
  const drafts = [1, 2, 3, 4].map((n) => ({ ...inquiry, body: `Question ${n}` }));
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <CommerceCards message={{ id: 'm', role: 'assistant', text: 'Drafts', products: [], inquiries: drafts }} />
        </MemoryRouter>
      </I18nextProvider>,
    ),
  );
  expect(container.querySelectorAll('section button')).toHaveLength(3);
  expect(container.textContent).toContain('Question 3');
  expect(container.textContent).not.toContain('Question 4');
});
it('suppresses action cards after truncation and when signed out', async () => {
  const i18n = await testI18n('en');
  const render = (truncated: boolean) =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <MemoryRouter>
          <CommerceCards
            message={{
              id: 'm',
              role: 'assistant',
              text: '',
              products: [],
              inquiries: [inquiry],
              modular,
              truncated,
            }}
          />
        </MemoryRouter>
      </I18nextProvider>,
    );
  await act(async () => render(true));
  expect(container.querySelector('button,a')).toBeNull();
  await act(async () => {
    useAuthStore.setState({ principal: null });
    render(false);
  });
  expect(container.querySelector('button,a')).toBeNull();
});
