// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VendorLayout } from './VendorLayout';
import { AdminLayout } from './AdminLayout';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ embedded: false }));
vi.mock('../embed/host', () => ({ isEmbedded: () => mocks.embedded }));
vi.mock('../auth/auth.api', () => ({ useMe: () => ({ data: { name: 'QA' } }), useLogout: () => ({ isPending: false, mutateAsync: vi.fn() }) }));
vi.mock('../auth/auth.store', () => ({ usePrincipal: () => ({ email: 'qa@test.local' }) }));
vi.mock('../vendor/vendor.api', () => ({ useVendorMe: () => ({ data: { status: 'APPROVED', memberRole: 'OWNER' } }) }));
vi.mock('../vendor/access', () => ({ VendorAccessProvider: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../messaging/messaging.api', () => ({ useUnreadCount: () => ({ data: { unread: 0 } }) }));
vi.mock('../admin/components/AdminPage', () => ({ AdminBottomNav: () => <nav aria-label="admin nav" /> }));
let root: Root;
afterEach(() => { act(() => root?.unmount()); document.body.innerHTML = ''; });

describe.each([['vendor', VendorLayout], ['admin', AdminLayout]] as const)('%s panel layout', (prefix, Layout) => {
  it.each([false, true])('embedded=%s keeps content and adjusts chrome/padding', (embedded) => {
    mocks.embedded = embedded;
    const container = document.createElement('div'); document.body.appendChild(container);
    const router = createMemoryRouter([{ path: `/${prefix}`, element: <Layout />, children: [{ index: true, element: <p>panel content</p> }] }], { initialEntries: [`/${prefix}`] });
    act(() => { root = createRoot(container); root.render(<RouterProvider router={router} />); });
    expect(container.textContent).toContain('panel content');
    expect(container.querySelector('header') !== null).toBe(!embedded);
    expect(container.querySelector('nav') !== null).toBe(!embedded);
    expect(container.querySelector('main')!.classList.contains('pb-32')).toBe(!embedded);
    // z8tj1j0285: the admin avatar opens the admin's own profile settings.
    if (prefix === 'admin') expect(container.querySelector('header a[href="/admin/account"]') !== null).toBe(!embedded);
    // z8tj1j04hq: the vendor avatar opens the vendor user's own profile settings.
    if (prefix === 'vendor') expect(container.querySelector('header a[href="/vendor/profile"]') !== null).toBe(!embedded);
  });
});
