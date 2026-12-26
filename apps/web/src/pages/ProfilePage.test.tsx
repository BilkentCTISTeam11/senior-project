// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { ProfilePage } from './ProfilePage';

vi.mock('../auth/auth.store', () => ({ usePrincipal: () => ({ email: 'a@example.com', role: 'END_USER' }) }));
vi.mock('../auth/auth.api', () => ({
  useMe: () => ({ data: { name: 'Test User', emailVerified: true, entitlements: { plan: { code: 'user_free' }, rooms: { used: 0 } } } }),
  useLogout: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = '';
});

it('has no row that shows the introduction again', async () => {
  await i18n.changeLanguage('tr');
  const container = document.createElement('div');
  document.body.append(container);
  await act(async () => {
    root = createRoot(container);
    root.render(<MemoryRouter><ProfilePage /></MemoryRouter>);
  });
  expect(container.textContent).toContain('Odalarım');
  // Every row is a link; the only button left is sign out.
  expect([...container.querySelectorAll('button')].map((button) => button.textContent)).toEqual(['Çıkış yap']);
});
