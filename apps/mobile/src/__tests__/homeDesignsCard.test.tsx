import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react-native';
import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { router } from 'expo-router';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';
import { HomeDesignsCard } from '../homeDesigns/HomeDesignsCard';
import type { HomeDetail } from '../capture/homeCapture.api';
import i18n from '../i18n';

/** P3-7 S1-S4 phone card: the design sets of a home, gated by `home-design@1`. */
let mockCapable = true;
jest.mock('../api/serverCapabilities', () => ({ ...jest.requireActual('../api/serverCapabilities'), useServerCapability: jest.fn((key: string) => mockCapable && key === 'home-design@1') }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), PATCH: jest.fn(), DELETE: jest.fn(), PUT: jest.fn() }, useMe: jest.fn() }));
let focusCb: (() => void) | null = null;
jest.mock('expo-router', () => {
  /* eslint-disable react-hooks/exhaustive-deps */
  const React = jest.requireActual('react');
  return { router: { push: jest.fn() }, useFocusEffect: (cb: () => void) => { focusCb = cb; React.useEffect(() => { cb(); }, []); } };
});
const refocus = async () => { await act(async () => { focusCb?.(); }); };
function wrapper({ children }: { children: ReactNode }) { return <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>; }

const ok = (data: unknown) => ({ data, response: { ok: true, status: 200 } });
const fail = (status: number, code: string) => ({ error: { statusCode: status, code, message: code }, response: { ok: false, status } });
const space = (id: string, name: string) => ({ id: `s-${id}`, room: { id, name, invalid: false } });
const home = { id: 'h1', name: 'Evim', spaces: [space('r1', 'Salon'), space('r2', 'Yatak odası')], levels: [], connections: [] } as unknown as HomeDetail;
const member = (roomId: string, designId: string) => ({ roomId, spaceId: `s-${roomId}`, designId, version: 1, itemCount: 2, updatedAt: 'x', thumbnailUrl: null });
const set = (id: string, name: string, members: unknown[] = []) => ({ id, homeId: 'h1', name, members, createdAt: 'x', updatedAt: 'x' });
const cost = {
  homeDesignId: 'd1', currency: 'TRY', total: 15000, itemCount: 3,
  rooms: [{ roomId: 'r1', spaceId: 's-r1', designId: 'm1', itemCount: 2, total: 12000, cost: {} }, { roomId: 'r2', spaceId: 's-r2', designId: 'm2', itemCount: 1, total: 3000, cost: {} }],
  vendors: [], configuredLines: [], runLines: [],
  lines: [{ productId: 'p1', name: 'Koltuk', variantName: 'Gri', vendorId: 'v', unitPrice: 6000, quantity: 2, subtotal: 12000, roomIds: ['r1'] }],
  surfaceLines: [{ target: 'FLOOR', productId: 'p2', name: 'Parke', variantName: null, unit: 'm2', unitPrice: 500, area: 6, quantity: 6, total: 3000, roomIds: ['r2'] }],
  unpriced: ['Perde'],
};
let sets: unknown[] = [];
const calls = (method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', path?: string) => (client[method] as jest.Mock).mock.calls.filter(([p]) => !path || p === path);
beforeEach(async () => {
  queryClient.clear(); jest.clearAllMocks(); mockCapable = true; sets = []; focusCb = null;
  queryClient.setDefaultOptions({ queries: { retry: false } });
  await i18n.changeLanguage('tr');
  (client.GET as jest.Mock).mockImplementation(async (path: string) => path === '/api/v1/home-designs/{id}/cost' ? ok(cost) : ok(sets));
});
afterEach(async () => { await cleanup(); queryClient.clear(); });

describe('HomeDesignsCard', () => {
  it('is hidden without the home-design@1 capability and asks the API for nothing', async () => {
    mockCapable = false;
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await act(async () => { await Promise.resolve(); });
    expect(screen.queryByTestId('home-designs-card')).toBeNull();
    expect(client.GET).not.toHaveBeenCalled();
  });

  it('lists the sets with their rooms and shows an empty note', async () => {
    sets = [set('d1', 'Yaz', [member('r1', 'm1')])];
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    expect(await screen.findByText('Yaz')).toBeTruthy();
    expect(screen.getByText('Ev tasarımları')).toBeTruthy();
    expect(screen.getByTestId('home-design-d1-room-r1')).toBeTruthy();
    expect(screen.getByTestId('home-design-d1-room-r2')).toBeTruthy();
    expect(calls('GET', '/api/v1/homes/{id}/designs')).toHaveLength(1);
  });

  it('shows the empty note when there is no set', async () => {
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    expect(await screen.findByTestId('home-designs-empty')).toBeTruthy();
  });

  it('creates a set with the adopt toggle and refreshes the list', async () => {
    (client.POST as jest.Mock).mockResolvedValue(ok(set('d2', 'Kış')));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await screen.findByTestId('home-designs-empty');
    await fireEvent.changeText(screen.getByTestId('home-designs-name'), 'Kış');
    await fireEvent(screen.getByTestId('home-designs-adopt'), 'valueChange', true);
    await fireEvent.press(screen.getByTestId('home-designs-create'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/homes/{id}/designs', { params: { path: { id: 'h1' } }, body: { name: 'Kış', adopt: 'LATEST' } }));
    await waitFor(() => expect(calls('GET', '/api/v1/homes/{id}/designs')).toHaveLength(2));
  });

  it('creates an empty set (adopt NONE) by default', async () => {
    (client.POST as jest.Mock).mockResolvedValue(ok(set('d2', 'Kış')));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await screen.findByTestId('home-designs-empty');
    await fireEvent.changeText(screen.getByTestId('home-designs-name'), 'Kış');
    await fireEvent.press(screen.getByTestId('home-designs-create'));
    await waitFor(() => expect(client.POST).toHaveBeenCalledWith('/api/v1/homes/{id}/designs', { params: { path: { id: 'h1' } }, body: { name: 'Kış', adopt: 'NONE' } }));
  });

  it('renames a set', async () => {
    sets = [set('d1', 'Yaz')];
    (client.PATCH as jest.Mock).mockResolvedValue(ok(set('d1', 'Yazlık')));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-rename'));
    await fireEvent.changeText(screen.getByLabelText('Ad'), 'Yazlık');
    await fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalledWith('/api/v1/home-designs/{id}', { params: { path: { id: 'd1' } }, body: { name: 'Yazlık' } }));
  });

  it('deletes a set only after the in-app confirm', async () => {
    sets = [set('d1', 'Yaz')];
    (client.DELETE as jest.Mock).mockResolvedValue({ response: { ok: true, status: 204 } });
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-delete'));
    expect(client.DELETE).not.toHaveBeenCalled();
    expect(screen.getByText('“Yaz” silinsin mi? İçindeki bütün oda tasarımları da silinir, bu geri alınamaz.')).toBeTruthy();
    await fireEvent.press(screen.getAllByText('Sil').at(-1)!);
    await waitFor(() => expect(client.DELETE).toHaveBeenCalledWith('/api/v1/home-designs/{id}', { params: { path: { id: 'd1' } } }));
  });

  it('explains a quota refusal in plain Turkish', async () => {
    (client.POST as jest.Mock).mockResolvedValue(fail(403, 'QUOTA_EXCEEDED'));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await screen.findByTestId('home-designs-empty');
    await fireEvent.changeText(screen.getByTestId('home-designs-name'), 'Kış');
    await fireEvent.press(screen.getByTestId('home-designs-create'));
    expect(await screen.findByTestId('home-designs-error')).toHaveTextContent('Tasarım hakkın dolmuş. Yeni bir ev tasarımı için planını yükselt ya da eski bir tasarımı sil.');
  });

  it('explains the 5-sets-per-home limit', async () => {
    (client.POST as jest.Mock).mockResolvedValue(fail(422, 'HOME_LIMIT'));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await screen.findByTestId('home-designs-empty');
    await fireEvent.changeText(screen.getByTestId('home-designs-name'), 'Kış');
    await fireEvent.press(screen.getByTestId('home-designs-create'));
    expect(await screen.findByTestId('home-designs-error')).toHaveTextContent('Bir evde en fazla 5 ev tasarımı olabilir. Yenisi için birini sil.');
  });

  it('Tasarla ensures the member first, then opens the editor on its design', async () => {
    sets = [set('d1', 'Yaz')];
    const order: string[] = [];
    (client.PUT as jest.Mock).mockImplementation(async () => { order.push('ensure'); return ok(member('r2', 'm2')); });
    (router.push as jest.Mock).mockImplementation(() => { order.push('push'); });
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-room-r2-design'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/editor/m2'));
    expect(client.PUT).toHaveBeenCalledWith('/api/v1/home-designs/{id}/members/{roomId}', { params: { path: { id: 'd1', roomId: 'r2' } } });
    expect(order).toEqual(['ensure', 'push']);
  });

  it('does not open the editor when ensure-member fails', async () => {
    sets = [set('d1', 'Yaz')];
    (client.PUT as jest.Mock).mockResolvedValue(fail(404, 'NOT_FOUND'));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-room-r1-design'));
    expect(await screen.findByTestId('home-designs-error')).toBeTruthy();
    expect(router.push).not.toHaveBeenCalled();
  });

  it('disables the buttons while a request runs', async () => {
    sets = [set('d1', 'Yaz')];
    let release: (value: unknown) => void = () => undefined;
    (client.PUT as jest.Mock).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-room-r1-design'));
    await waitFor(() => expect(screen.getByTestId('home-design-d1-room-r2-design').props.accessibilityState?.disabled).toBe(true));
    expect(screen.getByTestId('home-design-d1-delete').props.accessibilityState?.disabled).toBe(true);
    await act(async () => { release(ok(member('r1', 'm1'))); });
  });

  it('cost sheet: per-room totals, home total, merged lines with room names and the unpriced note', async () => {
    sets = [set('d1', 'Yaz', [member('r1', 'm1'), member('r2', 'm2')])];
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-cost-toggle'));
    expect(await screen.findByTestId('home-design-d1-cost-total')).toHaveTextContent('Toplam: ₺15.000,00');
    expect(screen.getByTestId('home-design-d1-cost-room-r1')).toHaveTextContent(/Salon/);
    expect(screen.getByTestId('home-design-d1-cost-room-r1')).toHaveTextContent(/₺12.000,00/);
    expect(screen.getByTestId('home-design-d1-cost-room-r2')).toHaveTextContent(/₺3.000,00/);
    expect(screen.getByTestId('home-design-d1-cost-line-0')).toHaveTextContent(/Koltuk/);
    expect(screen.getByTestId('home-design-d1-cost-line-0')).toHaveTextContent(/2 adet ×/);
    expect(screen.getByTestId('home-design-d1-cost-line-0')).toHaveTextContent(/Salon/);
    expect(screen.getByTestId('home-design-d1-cost-surface-0')).toHaveTextContent(/Parke/);
    expect(screen.getByTestId('home-design-d1-cost-surface-0')).toHaveTextContent(/₺500,00\/m² × 6,00 m² = ₺3.000,00/);
    expect(screen.getByTestId('home-design-d1-cost-surface-0')).toHaveTextContent(/Yatak odası/);
    expect(screen.getByTestId('home-design-d1-cost-unpriced')).toHaveTextContent(/1 ürünün fiyatı yok, toplama katılmadı./);
    expect(calls('GET', '/api/v1/home-designs/{id}/cost')).toHaveLength(1);
  });
  it('cost sheet: says that the total is Renoda only when the design holds off-platform products (PRO-V1-8)', async () => {
    sets = [set('d1', 'Yaz')];
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-cost-toggle'));
    await screen.findByTestId('home-design-d1-cost-total');
    expect(screen.queryByTestId('home-design-d1-cost-renoda-only')).toBeNull();
    (client.GET as jest.Mock).mockImplementation(async (path: string) => path === '/api/v1/home-designs/{id}/cost' ? ok({ ...cost, external: { lines: [], subtotal: 500, unpricedCount: 0 } }) : ok(sets));
    await refocus();
    expect(await screen.findByTestId('home-design-d1-cost-renoda-only')).toHaveTextContent('Yalnız Renoda ürünleri; platform dışı ürünler web\'de');
    expect(screen.getByTestId('home-design-d1-cost-total')).toHaveTextContent('Toplam: ₺15.000,00');
  });
  it('Tasarla invalidates the lists and costs after ensure-member, before opening the editor', async () => {
    sets = [set('d1', 'Yaz')];
    (client.PUT as jest.Mock).mockResolvedValue(ok(member('r2', 'm2')));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-room-r2-design'));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/editor/m2'));
    await waitFor(() => expect(calls('GET', '/api/v1/homes/{id}/designs')).toHaveLength(2));
  });

  it('refetches the list and an open cost sheet when the home screen regains focus', async () => {
    sets = [set('d1', 'Yaz', [member('r1', 'm1')])];
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-cost-toggle'));
    await screen.findByTestId('home-design-d1-cost-total');
    expect(calls('GET', '/api/v1/homes/{id}/designs')).toHaveLength(1);
    expect(calls('GET', '/api/v1/home-designs/{id}/cost')).toHaveLength(1); // the mount focus fetched nothing extra
    await refocus();
    await waitFor(() => expect(calls('GET', '/api/v1/homes/{id}/designs')).toHaveLength(2));
    await waitFor(() => expect(calls('GET', '/api/v1/home-designs/{id}/cost')).toHaveLength(2));
  });

  it('create and delete also invalidate the standalone designs and the quota (me)', async () => {
    sets = [set('d1', 'Yaz')];
    (client.POST as jest.Mock).mockResolvedValue(ok(set('d2', 'Kış')));
    (client.DELETE as jest.Mock).mockResolvedValue({ response: { ok: true, status: 204 } });
    const spy = jest.spyOn(queryClient, 'invalidateQueries');
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.changeText(await screen.findByTestId('home-designs-name'), 'Kış');
    await fireEvent.press(screen.getByTestId('home-designs-create'));
    await waitFor(() => expect(client.POST).toHaveBeenCalled());
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['me'] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['designs'] });
    spy.mockClear();
    await fireEvent.press(screen.getByTestId('home-design-d1-delete'));
    await fireEvent.press(screen.getAllByText('Sil').at(-1)!);
    await waitFor(() => expect(client.DELETE).toHaveBeenCalled());
    await waitFor(() => expect(spy).toHaveBeenCalledWith({ queryKey: ['me'] }));
    expect(spy).toHaveBeenCalledWith({ queryKey: ['designs'] });
    spy.mockRestore();
  });

  it('a blank room name falls back to the room type, then a generic label', async () => {
    sets = [set('d1', 'Yaz')];
    const blank = { id: 'h1', name: 'Evim', levels: [], connections: [], spaces: [{ ...space('r1', '  '), roomType: 'KITCHEN' }, space('r2', '')] } as unknown as HomeDetail;
    const screen = await render(<HomeDesignsCard home={blank} />, { wrapper });
    expect(await screen.findByLabelText('Mutfak odasını tasarla')).toBeTruthy();
    expect(screen.getByLabelText('Oda odasını tasarla')).toBeTruthy();
    expect(screen.getByText('Mutfak')).toBeTruthy();
  });

  it('per-set Adını değiştir/Sil buttons name the set', async () => {
    sets = [set('d1', 'Yaz')];
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    expect(await screen.findByLabelText('Yaz tasarımının adını değiştir')).toBeTruthy();
    expect(screen.getByLabelText('Yaz tasarımını sil')).toBeTruthy();
    expect(screen.getByText('Yeni ev tasarımı')).toBeTruthy();
  });

  it('the create button shows no spinner while a rename runs', async () => {
    sets = [set('d1', 'Yaz')];
    let release: (value: unknown) => void = () => undefined;
    (client.PATCH as jest.Mock).mockImplementation(() => new Promise((resolve) => { release = resolve; }));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-rename'));
    await fireEvent.changeText(screen.getByLabelText('Ad'), 'Yazlık');
    await fireEvent.press(screen.getByText('Kaydet'));
    await waitFor(() => expect(client.PATCH).toHaveBeenCalled());
    const create = screen.getByTestId('home-designs-create');
    expect(create.props.accessibilityState?.disabled).toBe(true);
    expect(create.props.accessibilityState?.busy).toBeFalsy();
    expect(within(create).queryByRole('progressbar')).toBeNull();
    await act(async () => { release(ok(set('d1', 'Yazlık'))); });
  });

  it('cost sheet: vendor groups with the inquiry state, quantities, configured and run lines with Turkish run labels', async () => {
    sets = [set('d1', 'Yaz', [member('r1', 'm1')])];
    (client.GET as jest.Mock).mockImplementation(async (path: string) => path === '/api/v1/home-designs/{id}/cost' ? ok({
      ...cost,
      vendors: [{ vendorId: 'v', vendorSlug: 'a', companyName: 'Atlas Mobilya', itemCount: 3, subtotal: 15000, acceptsInquiries: true }, { vendorId: 'w', vendorSlug: 'b', companyName: 'Boya Evi', itemCount: 1, subtotal: 100, acceptsInquiries: false }],
      lines: [...cost.lines, { productId: 'p9', name: 'Boya', variantName: null, vendorId: 'w', unitPrice: 100, quantity: 1, subtotal: 100, roomIds: ['r1'] }],
      configuredLines: [{ itemId: 'c', name: 'Dolap', moduleType: 'BASE', width: 0.6, height: 0.7, depth: 0.5, roomId: 'r1' }],
      runLines: [{ runId: 'a', kind: 'BASE', roomId: 'r1' }, { runId: 'b', kind: 'WALL', roomId: 'r1' }],
    }) : ok(sets));
    const screen = await render(<HomeDesignsCard home={home} />, { wrapper });
    await fireEvent.press(await screen.findByTestId('home-design-d1-cost-toggle'));
    await screen.findByTestId('home-design-d1-cost-total');
    expect(screen.getByText('Atlas Mobilya')).toBeTruthy();
    expect(screen.getByTestId('home-design-d1-cost-inquiry-v')).toHaveTextContent('Talep gönderilebilir');
    expect(screen.getByTestId('home-design-d1-cost-inquiry-w')).toHaveTextContent('Satıcı şu an talep almıyor');
    expect(screen.getByTestId('home-design-d1-cost-vendor-w')).toHaveTextContent(/Boya/);
    expect(screen.getByTestId('home-design-d1-cost-configured')).toHaveTextContent(/Dolap · 60 × 70 × 50 cm · Salon/);
    expect(screen.getByTestId('home-design-d1-cost-runs')).toHaveTextContent(/Alt dolap dizisi · Salon/);
    expect(screen.getByTestId('home-design-d1-cost-runs')).toHaveTextContent(/Üst dolap dizisi/);
    expect(screen.queryByText(/BASE|WALL/)).toBeNull();
  });
});
