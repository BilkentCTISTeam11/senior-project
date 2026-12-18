// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router';
import { expect, it, vi } from 'vitest';
import i18n from '../i18n';
import { SettingsPage } from './SettingsPage';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mocks = vi.hoisted(() => ({ useMe: vi.fn(), mutate: vi.fn() }));
vi.mock('../auth/auth.api', () => ({
  useMe: mocks.useMe,
  useUpdateMe: () => ({}),
  useWithdrawCaptureConsent: () => ({ mutate: mocks.mutate }),
}));
vi.mock('../auth/SessionsList', () => ({ SessionsList: () => null }));

it('confirms scan withdrawal and keeps both dates after refresh', async () => {
  await i18n.changeLanguage('en');
  const host = document.createElement('div');
  const root = createRoot(host);
  const show = async (withdrawnAt: string | null) => {
    mocks.useMe.mockReturnValue({ data: { consents: [{ type: 'CAPTURE', grantedAt: '2026-11-09', withdrawnAt }] } });
    await act(async () => root.render(<MemoryRouter><SettingsPage /></MemoryRouter>));
  };
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
  try {
    await show(null);
    expect(host.textContent).toContain('Active');
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent === 'Withdraw');
    await act(async () => button?.click());
    expect(mocks.mutate).not.toHaveBeenCalled();
    await act(async () => button?.click());
    expect(mocks.mutate).toHaveBeenCalledOnce();
    await show('2026-12-12');
    expect(host.textContent).toContain('Withdrawn');
    for (const date of ['2026-11-09', '2026-12-12']) {
      expect(host.textContent).toContain(new Date(date).toLocaleDateString('en'));
    }
    expect(host.contains(button!)).toBeFalsy();
  } finally {
    confirm.mockRestore();
    act(() => root.unmount());
  }
});
