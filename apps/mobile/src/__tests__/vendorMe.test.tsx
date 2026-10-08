import { act, renderHook, waitFor } from '@testing-library/react-native';
import { QueryClient, QueryClientProvider, focusManager, onlineManager } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { client } from '../api/client';
import { useSession } from '../auth/session';
import { useVendorMe } from '../vendor/vendor.api';
import { refetchVendorStatus, vendorMeKey } from '../vendor/status';

jest.mock('@keyif/api-client', () => jest.requireActual('../../../../packages/api-client/src/index.ts'));
jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));
let mockFocus: (() => void) | undefined;
jest.mock('expo-router', () => ({ useFocusEffect: (callback: () => void) => { mockFocus = callback; } }));
let qc: QueryClient;
const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
beforeEach(() => {
  jest.clearAllMocks();
  focusManager.setFocused(true); onlineManager.setOnline(true);
  useSession.setState({ status: 'authenticated', principal: { id: 'vendor', role: 'VENDOR_USER', email: 'vendor@test.local' } });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  (client.GET as jest.Mock).mockResolvedValue({ data: { status: 'APPROVED' }, response: { ok: true } });
});
afterEach(() => qc.clear());
it('refetches vendor/me on screen focus and reads the new status', async () => {
  const { result } = await renderHook(() => ({ ...useVendorMe() }), { wrapper });
  await waitFor(() => expect(result.current.data?.status).toBe('APPROVED'));
  await act(() => mockFocus!()); // First focus follows the mount query and must not issue another GET.
  expect(client.GET).toHaveBeenCalledTimes(1);
  (client.GET as jest.Mock).mockResolvedValue({ data: { status: 'SUSPENDED' }, response: { ok: true } });
  await act(() => mockFocus!());
  await waitFor(() => expect(result.current.data?.status).toBe('SUSPENDED'));
  expect(client.GET).toHaveBeenCalledTimes(2);
});
it.each(['VENDOR_NOT_APPROVED', 'VENDOR_READ_ONLY', 'VENDOR_UNAVAILABLE'])('refetches vendor/me after 403 %s', async (code) => {
  const { result } = await renderHook(() => ({ ...useVendorMe() }), { wrapper });
  await waitFor(() => expect(result.current.data?.status).toBe('APPROVED'));
  (client.GET as jest.Mock).mockResolvedValue({ data: { status: 'SUSPENDED' }, response: { ok: true } });
  await act(() => refetchVendorStatus(qc, 403, { code }));
  await waitFor(() => expect(result.current.data?.status).toBe('SUSPENDED'));
  expect(qc.getQueryState(vendorMeKey)?.isInvalidated).toBe(false);
});
it('does not request vendor status for customers or admins', async () => {
  useSession.setState({ principal: { id: 'customer', role: 'END_USER', email: 'customer@test.local' } });
  await renderHook(() => ({ ...useVendorMe() }), { wrapper });
  await act(() => mockFocus!());
  expect(client.GET).not.toHaveBeenCalled();
});
