import type { ProductCard as Product } from '@keyif/api-client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import type { ComponentProps } from 'react';
import type * as ReactNative from 'react-native';
import { ProductCard } from '../catalog/ProductCard';
import { useSession } from '../auth/session';
import { cardFamily, FAMILY_MEMBERS, member, setLanguage, swatchOf } from './helpers/familyFixtures';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn(), back: jest.fn() }, usePathname: () => '/' }));
jest.mock('../api/client', () => ({ client: { GET: jest.fn(), POST: jest.fn(), DELETE: jest.fn() } }));
jest.mock('expo-image', () => {
  const { View } = jest.requireActual('react-native') as typeof ReactNative;
  return { Image: (props: ComponentProps<typeof View>) => <View {...props} /> };
});

const base = {
  id: 'm-gri', slug: 'sofa-gri', name: 'Mercan kanepe', price: 58900, currency: 'TRY', images: [], thumbnailUrl: null, has3d: true,
  vendor: { id: 'v', slug: 'v', companyName: 'Lâl' }, family: cardFamily(),
} as unknown as Product;
const withFamily = (over: Partial<Product> = {}) => ({ ...base, ...over }) as Product;
const show = async (product: Product, width = 330) => {
  const screen = await render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { gcTime: Infinity, retry: false } } })}><ProductCard product={product} /></QueryClientProvider>);
  const row = screen.queryByTestId(`card-swatches-${product.slug}`);
  if (row) await fireEvent(row, 'layout', { nativeEvent: { layout: { width } } });
  return screen;
};

beforeEach(() => {
  jest.clearAllMocks();
  useSession.setState({ status: 'guest', principal: null, accessToken: null, accessExpiresAt: null });
});

describe('ProductCard family swatches and price', () => {
  it('shows "₺min\'den" in Turkish with the ablative suffix of the number, and "from" in English', async () => {
    await setLanguage('tr');
    expect((await show(base)).getByText("₺58.900'den")).toBeTruthy();
    await setLanguage('en');
    expect((await show(base)).getByText('from ₺58,900')).toBeTruthy();
  });

  it.each([
    [19800, "₺19.800'den"],
    [10000, "₺10.000'den"],
    [40, "₺40'tan"],
    [70, "₺70'ten"],
    [60, "₺60'tan"],
  ])('writes the Turkish suffix for %i', async (priceMin, text) => {
    await setLanguage('tr');
    expect((await show(withFamily({ family: cardFamily({ priceMin, priceMax: priceMin + 100 }) }))).getByText(text)).toBeTruthy();
  });

  it("keeps the card's own price when the family prices are equal or there is no family", async () => {
    await setLanguage('tr');
    expect((await show(withFamily({ family: cardFamily({ priceMin: 58900, priceMax: 58900 }) }))).getByText('58.900 ₺')).toBeTruthy();
    const plain = await show(withFamily({ family: null }));
    expect(plain.getByText('58.900 ₺')).toBeTruthy();
    expect(plain.queryByTestId('card-swatches-sofa-gri')).toBeNull();
    const absent = await show({ ...base, family: undefined } as unknown as Product);
    expect(absent.queryByTestId('card-swatches-sofa-gri')).toBeNull();
  });

  it('reads the from-price in the card name for screen readers', async () => {
    await setLanguage('tr');
    expect((await show(base)).getAllByLabelText("Mercan kanepe, Lâl, ₺58.900'den").length).toBeGreaterThan(0);
  });

  it('draws up to six swatches by chip kind plus "+N" for the rest, with 44 pt targets', async () => {
    await setLanguage('tr');
    const many = [member({ productId: 'a', slug: 'a', label: 'A' }), member({ productId: 'b', slug: 'b', label: 'B' }), member({ productId: 'c', slug: 'c', label: 'C' }),
      member({ productId: 'd', slug: 'd', label: 'D' }), member({ productId: 'e', slug: 'e', label: 'E' }), member({ productId: 'f', slug: 'f', label: 'F' }), member({ productId: 'g', slug: 'g', label: 'G' }), member({ productId: 'h', slug: 'h', label: 'H' })];
    const screen = await show(withFamily({ slug: 'a', id: 'a', family: cardFamily({ memberCount: 8, swatches: many.map(swatchOf) }) }), 330);
    expect(screen.getAllByTestId(/^card-swatch-(?!more)/)).toHaveLength(6); // at most six, even though 7 slots fit
    expect(screen.queryByTestId('card-swatch-g')).toBeNull();
    expect(screen.getByText('+2')).toBeTruthy();
    expect(screen.getByLabelText(/^2 seçenek daha/)).toBeTruthy();
    expect(screen.getByTestId('card-swatch-b')).toHaveStyle({ minHeight: 44, minWidth: 44 });
    expect(screen.getByTestId('card-swatch-a').props.accessibilityState).toMatchObject({ selected: true });
    expect(screen.getByTestId('card-swatch-b').props.accessibilityState).toMatchObject({ selected: false });
  });

  it('keeps the swatches in ONE row: only as many as the card width fits, text chips take two slots, the last slot is "+N"', async () => {
    await setLanguage('tr');
    // 170 pt (a phone grid column) = 3 slots: colour, colour, then "+3"
    const narrow = await show(base, 170);
    expect(narrow.getAllByTestId(/^card-swatch-(?!more)/).map((node) => node.props.testID)).toEqual(['card-swatch-sofa-gri', 'card-swatch-sofa-bej']);
    expect(narrow.getByText('+3')).toBeTruthy();
    // "+N" is a 44 pt button that opens the card's product (where the whole picker is)
    const more = narrow.getByTestId('card-swatch-more-sofa-gri');
    expect(more).toHaveStyle({ minHeight: 44, minWidth: 44 });
    expect(more.props.accessibilityRole).toBe('button');
    expect(more.props.accessibilityLabel).toBe('3 seçenek daha, Mercan kanepe');
    await fireEvent.press(more);
    expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'sofa-gri' } });
    // 5 slots: gri, bej, "Deri" (text = 2 slots) would need 4 + "+N" slot = 5
    const mid = await show(base, 220);
    expect(mid.getAllByTestId(/^card-swatch-(?!more)/).map((node) => node.props.testID)).toEqual(['card-swatch-sofa-gri', 'card-swatch-sofa-bej', 'card-swatch-sofa-deri']);
    expect(mid.getByText('Deri')).toBeTruthy(); // text chip shows its label
    expect(mid.getByText('+2')).toBeTruthy();
    // wide enough for the whole family (5 members: 3 dots + 1 text... = 2 text chips = 7 slots)
    const wide = await show(base, 330);
    expect(wide.getAllByTestId(/^card-swatch-(?!more)/)).toHaveLength(5);
    expect(wide.queryByText(/^\+\d/)).toBeNull();
    // before the first layout nothing is drawn
    const unmeasured = await render(<QueryClientProvider client={new QueryClient()}><ProductCard product={base} /></QueryClientProvider>);
    expect(unmeasured.queryAllByTestId(/^card-swatch-(?!more)/)).toHaveLength(0);
  });

  it('names a swatch with the product and the option label (also for photo chips) and opens that sibling', async () => {
    await setLanguage('tr');
    const screen = await show(base, 400);
    const photo = screen.getByTestId('card-swatch-sofa-foto');
    expect(photo.props.accessibilityLabel).toBe('Mercan kanepe: Seçenek 5 · duvara monte seçeneği');
    await fireEvent.press(photo);
    expect(router.push).toHaveBeenCalledWith({ pathname: '/product/[slug]', params: { slug: 'sofa-foto' } });
    await fireEvent.press(screen.getByTestId('card-swatch-sofa-bej'));
    expect(router.push).toHaveBeenLastCalledWith({ pathname: '/product/[slug]', params: { slug: 'sofa-bej' } });
  });

  it('dims a swatch that does not match the current filters and does not open it', async () => {
    await setLanguage('tr');
    const swatches = FAMILY_MEMBERS.map((m) => ({ ...swatchOf(m), matches: m.slug !== 'sofa-bej' }));
    const screen = await show(withFamily({ family: cardFamily({ swatches }) }), 400);
    const dim = screen.getByTestId('card-swatch-sofa-bej');
    expect(dim.props.accessibilityLabel).toBe('Mercan kanepe: Bej seçeneği · seçili filtrelere uymuyor');
    expect(dim).toBeDisabled();
    expect(dim).toHaveStyle({ opacity: 0.35 });
    await fireEvent.press(dim);
    expect(router.push).not.toHaveBeenCalled();
  });

  it('still shows the first option on a card too narrow for two slots (never a row of only "+N")', async () => {
    await setLanguage('tr');
    const screen = await show(base, 60);
    expect(screen.getAllByTestId(/^card-swatch-sofa/).map((node) => node.props.testID)).toEqual(['card-swatch-sofa-gri']);
    expect(screen.getByTestId('card-swatch-more-sofa-gri')).toBeTruthy();
  });

  it('keeps "+N" a normal button when some swatches are dimmed, and tolerates a card saved without a family key', async () => {
    await setLanguage('tr');
    const swatches = FAMILY_MEMBERS.map((m) => ({ ...swatchOf(m), matches: false }));
    const screen = await show(withFamily({ family: cardFamily({ swatches }) }), 170);
    expect(screen.getByTestId('card-swatch-sofa-bej')).toBeDisabled();
    expect(screen.getByTestId('card-swatch-more-sofa-gri')).not.toBeDisabled();
    const { family: _omitted, ...stored } = base as unknown as Record<string, unknown>;
    expect((await show(stored as unknown as Product)).queryByTestId('card-swatches-sofa-gri')).toBeNull();
  });

  it('uses "En düşük …" for a Turkish card whose currency is not TRY (the ablative suffix is ambiguous after a code)', async () => {
    await setLanguage('tr');
    const screen = await show(withFamily({ currency: 'EUR', family: cardFamily({ priceMin: 500, priceMax: 900 }) }));
    expect(screen.getByText(/^En düşük /)).toBeTruthy();
  });

  it('never draws a non-picker (future MOUNT) swatch', async () => {
    const swatches = [...FAMILY_MEMBERS.map(swatchOf), { ...swatchOf(member({ productId: 'mnt', slug: 'sofa-mnt', label: 'Duvar' })), axis: 'MOUNT' as never }];
    const screen = await show(withFamily({ family: cardFamily({ swatches }) }), 400);
    expect(screen.queryByTestId('card-swatch-sofa-mnt')).toBeNull();
  });
});

describe('ProductCard pickerScope (CV2-04g S4)', () => {
  it('hides the swatches for an EDITOR family but keeps the family "from" price', async () => {
    await setLanguage('tr');
    const screen = await show(withFamily({ family: cardFamily({ pickerScope: 'EDITOR' }) }));
    expect(screen.queryByTestId('card-swatches-sofa-gri')).toBeNull();
    expect(screen.getByText("₺58.900'den")).toBeTruthy();
  });

  it('keeps the swatches for ALL and for a family without pickerScope (a build against an older API)', async () => {
    await setLanguage('tr');
    expect((await show(withFamily({ family: cardFamily({ pickerScope: 'ALL' }) }))).queryByTestId('card-swatches-sofa-gri')).not.toBeNull();
    expect((await show(base)).queryByTestId('card-swatches-sofa-gri')).not.toBeNull();
  });
});

