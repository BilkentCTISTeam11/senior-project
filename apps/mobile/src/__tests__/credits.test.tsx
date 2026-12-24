import type { CatalogCredits, ModelCredit, ProductCredits, TextureCredit } from '@keyif/api-client';
import { fireEvent, render } from '@testing-library/react-native';
import * as WebBrowser from 'expo-web-browser';
import type * as ReactNative from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import CreditsScreen from '../app/credits';
import { CreditLink, ProductCreditsSection, showsTextureAuthor } from '../catalog/CreditLines';
import { groupImageCredits, isHttpUrl, isUnmodified, textureSourceCredits } from '../catalog/credits';
import { canInquire } from '../catalog/detail';
import { DETECTOR_MODEL_CREDITS } from '../capture/detectorCredits';
import i18n from '../i18n';

jest.mock('expo-router', () => {
  const { Text } = jest.requireActual('react-native') as typeof ReactNative;
  return { router: { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() }, Link: ({ children }: { children: React.ReactNode }) => <Text>{children}</Text> };
});
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn(), WebBrowserPresentationStyle: { AUTOMATIC: 'automatic' } }));
jest.mock('../api/client', () => ({ client: {} }));
jest.mock('../catalog/credits', () => ({
  ...(jest.requireActual('../catalog/credits') as object),
  useProductCredits: jest.fn(),
  useCatalogCredits: jest.fn(),
}));
const { useProductCredits, useCatalogCredits } = jest.requireMock('../catalog/credits') as { useProductCredits: jest.Mock; useCatalogCredits: jest.Mock };
const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock; back: jest.Mock; replace: jest.Mock; canGoBack: jest.Mock } };

const image = { role: 'catalogue_photo', licenceId: 'CC-BY-4.0', licenceName: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', author: 'Amazon.com', attribution: 'a', changes: 'unmodified' };
const abo: ModelCredit = {
  source: 'abo', licenceId: 'CC-BY-4.0', licenceName: 'CC BY 4.0', licenceUrl: 'https://creativecommons.org/licenses/by/4.0/', author: 'Amazon.com',
  attribution: 'Amazon.com — CC-BY-4.0', changes: 'optimisation', sourceUrl: 'https://amazon-berkeley-objects.s3.amazonaws.com/index.html', generator: null, photo: null,
  images: [{ ...image, sourceUrl: 'https://example.com/1.jpg' }, { ...image, sourceUrl: 'https://example.com/2.jpg' }],
};
const sam: ModelCredit = {
  ...abo, source: 'renoda-sam3d', licenceId: 'LicenseRef-Meta-SAM', licenceName: 'SAM License (Meta)', author: 'Renoda (generated via fal-ai/sam-3/3d-objects)',
  generator: { name: 'fal-ai/sam-3/3d-objects', termsUrl: 'https://fal.ai/legal/terms-of-service' },
  photo: { author: 'Vivilia .com', licenceId: 'CC-BY-2.0', licenceName: 'CC BY 2.0', licenceUrl: 'https://creativecommons.org/licenses/by/2.0/', sourceUrl: 'https://example.com/p.jpg', changes: 'brand logos painted out' },
  images: [],
};
const wrap = (node: React.ReactNode) => <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>{node}</SafeAreaProvider>;

beforeAll(async () => { await i18n.changeLanguage('en'); });
beforeEach(() => { jest.clearAllMocks(); });

it('has pure helpers for changes, URLs, photo grouping and the contact flag', () => {
  expect(isUnmodified(' Unmodified ')).toBe(true);
  expect(isUnmodified('optimisation')).toBe(false);
  expect(isHttpUrl('https://a.example')).toBe(true);
  expect(isHttpUrl('javascript:alert(1)')).toBe(false);
  expect(isHttpUrl(null)).toBe(false);
  expect(groupImageCredits([{ ...image, sourceUrl: 'a' }, { ...image, sourceUrl: 'b' }, { ...image, author: 'Other', sourceUrl: 'c' }])).toHaveLength(2);
  expect(canInquire({ displayOnly: false, vendor: { contactPrefs: { inquiry: false } } })).toBe(false);
  expect(canInquire({ displayOnly: false, vendor: { contactPrefs: { inquiry: true } } })).toBe(true);
  expect(canInquire({ displayOnly: false, vendor: {} })).toBe(true);
  // S5: a display product is never inquired about, whatever the vendor's contact flag says.
  expect(canInquire({ displayOnly: true, vendor: { contactPrefs: { inquiry: true } } })).toBe(false);
  expect(canInquire({ displayOnly: true, vendor: {} })).toBe(false);
});

it('renders the ABO credit with a licence link that opens in the in-app browser, and links to all credits', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [abo], textures: [] } satisfies ProductCredits });
  const screen = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(screen.getByText(i18n.t('credits.productTitle'))).toBeTruthy();
  await fireEvent.press(screen.getAllByText('CC BY 4.0')[0]!);
  expect(WebBrowser.openBrowserAsync).toHaveBeenCalledWith('https://creativecommons.org/licenses/by/4.0/', { presentationStyle: 'automatic', dismissButtonStyle: 'close' });
  await fireEvent.press(screen.getByTestId('all-credits'));
  expect(router.push).toHaveBeenCalledWith('/credits');
});

it('GENEL-16: names the dataset next to its owner, only for an ABO model', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [abo] } });
  const shown = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(shown.getByText(/Amazon\.com · Amazon Berkeley Objects · CC BY 4\.0/)).toBeTruthy();
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [sam] } });
  const other = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(other.queryByText(/Amazon Berkeley Objects/)).toBeNull();
});

it('renders the SAM generator terms and the source photo credit', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [sam] } });
  const screen = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(screen.getByText(i18n.t('credits.sourcePhoto'))).toBeTruthy();
  expect(screen.getAllByText(/Vivilia \.com/).length).toBeGreaterThan(0);
  expect(screen.getByText(i18n.t('credits.generatorTerms'))).toBeTruthy();
  expect(screen.getByText('CC BY 2.0')).toBeTruthy();
});

it('renders nothing for a product without provenance or while loading', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [] } });
  const empty = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(empty.queryByTestId('product-credits')).toBeNull();
  useProductCredits.mockReturnValue({ data: undefined });
  const loading = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(loading.queryByTestId('product-credits')).toBeNull();
});

it('M9-1g: credits the detector model (YOLOX Apache-2.0, COCO CC BY 4.0) to everyone, not only accounts with the detector', async () => {
  useCatalogCredits.mockReturnValue({ data: { groups: [], items: [], textureGroups: [], page: 1, pageSize: 50, total: 0 }, isPending: false, isError: false });
  const screen = await render(wrap(<CreditsScreen />));
  expect(screen.getByTestId('credits-detector')).toBeTruthy();
  expect(screen.getByText(i18n.t('credits.detectorTitle'))).toBeTruthy();
  expect(screen.getByText('Megvii Technology, YOLOX')).toBeTruthy();
  expect(screen.getByText('Apache-2.0')).toBeTruthy();
  expect(screen.getByText('COCO Consortium, COCO 2017 annotations')).toBeTruthy();
  expect(screen.getByText('CC BY 4.0')).toBeTruthy();
  expect(DETECTOR_MODEL_CREDITS.map((credit) => credit.licenceUrl)).toEqual([
    'https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE', 'https://creativecommons.org/licenses/by/4.0/']);
});

it('lists licence groups and credits on the global screen, filters by source and pages', async () => {
  const { images: _images, ...aboItem } = abo;
  const data: CatalogCredits = {
    groups: [{ source: 'abo', licenceId: 'CC-BY-4.0', licenceName: 'CC BY 4.0', licenceUrl: abo.licenceUrl, author: 'Amazon.com', attribution: abo.attribution, productCount: 212 }],
    items: [{ ...aboItem, productSlug: 'clock', productName: 'Wall Clock' }],
    textureGroups: [],
    page: 1, pageSize: 50, total: 120,
  };
  useCatalogCredits.mockReturnValue({ data, isPending: false, isError: false });
  const screen = await render(wrap(<CreditsScreen />));
  expect(screen.getByText(i18n.t('credits.intro'))).toBeTruthy();
  expect(screen.getByText(/Amazon\.com — CC-BY-4\.0/)).toBeTruthy();
  expect(screen.getByText(i18n.t('credits.aboBuilders'))).toBeTruthy();
  expect(screen.getByText(i18n.t('credits.products', { count: 212 }))).toBeTruthy();
  expect(screen.getByText(i18n.t('credits.pageOf', { page: 1, pages: 3 }))).toBeTruthy();
  expect(useCatalogCredits).toHaveBeenLastCalledWith({ source: undefined, page: 1 });
  await fireEvent.press(screen.getByText(i18n.t('credits.sources.renoda-sam3d')));
  expect(useCatalogCredits).toHaveBeenLastCalledWith({ source: 'renoda-sam3d', page: 1 });
  await fireEvent.press(screen.getByTestId('credits-next'));
  expect(useCatalogCredits).toHaveBeenLastCalledWith({ source: 'renoda-sam3d', page: 2 });
});

it('shows a retry state when the credits cannot be loaded', async () => {
  const refetch = jest.fn();
  useCatalogCredits.mockReturnValue({ data: undefined, isPending: false, isError: true, refetch });
  const screen = await render(wrap(<CreditsScreen />));
  await fireEvent.press(screen.getByText(i18n.t('common.retry')));
  expect(refetch).toHaveBeenCalled();
});

it('renders a non-http(s) credit URL as plain text that opens nothing', async () => {
  const bad = { ...abo, licenceUrl: 'javascript:alert(1)', sourceUrl: 'ftp://example.com/x', images: [] };
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [bad] } });
  const screen = await render(wrap(<ProductCreditsSection slug="x" />));
  expect(screen.queryAllByRole('link')).toHaveLength(0);
  await fireEvent.press(screen.getByText('CC BY 4.0'));
  expect(WebBrowser.openBrowserAsync).not.toHaveBeenCalled();
  const plain = await render(wrap(<CreditLink href="data:text/html,x">data link</CreditLink>));
  expect(plain.queryAllByRole('link')).toHaveLength(0);
});

it('gives links a descriptive hint and distinct names, never the raw URL', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'x', productName: 'X', models: [abo] } });
  const screen = await render(wrap(<ProductCreditsSection slug="x" />));
  const links = screen.getAllByRole('link');
  expect(links.length).toBeGreaterThan(2);
  for (const link of links) expect(link.props.accessibilityHint).toBe(i18n.t('credits.opensBrowser'));
  const names = links.map((link) => link.props.accessibilityLabel as string);
  expect(new Set(names).size).toBe(names.length);
});

it.each([
  [true, 'back'],
  [false, 'replace'],
])('credits back: canGoBack=%s uses router.%s', async (canGoBack, used) => {
  router.canGoBack.mockReturnValue(canGoBack);
  useCatalogCredits.mockReturnValue({ data: { groups: [], items: [], page: 1, pageSize: 50, total: 0 }, isPending: false, isError: false });
  const screen = await render(wrap(<CreditsScreen />));
  await fireEvent.press(screen.getByLabelText(i18n.t('common.back')));
  if (used === 'back') { expect(router.back).toHaveBeenCalled(); expect(router.replace).not.toHaveBeenCalled(); }
  else { expect(router.replace).toHaveBeenCalledWith('/(tabs)/profile'); expect(router.back).not.toHaveBeenCalled(); }
});

const plaster: TextureCredit = {
  source: 'ambientcg', slot: 'normal', licenceId: 'CC0-1.0', licenceName: 'CC0 1.0', licenceUrl: 'https://docs.ambientcg.com/license/',
  author: 'ambientCG', attribution: 'ambientCG (ambientcg.com) — CC0-1.0', sourceUrl: 'https://ambientcg.com/view?id=PaintedPlaster017', changes: 'resized to 1024 px',
};

it('credits a paint texture source once, even without a model (CV2-16b1a)', async () => {
  useProductCredits.mockReturnValue({ data: { productSlug: 'boya', productName: 'Boya', models: [], textures: [plaster, { ...plaster, slot: 'roughness' }] } satisfies ProductCredits });
  const screen = await render(wrap(<ProductCreditsSection slug="boya" />));
  expect(screen.getByTestId('product-credits')).toBeTruthy();
  expect(screen.getAllByTestId('texture-credit')).toHaveLength(1);
  expect(screen.getAllByText(/ambientCG \(ambientcg\.com\)/).length).toBeGreaterThan(0);
  expect(textureSourceCredits([plaster, { ...plaster, slot: 'roughness' }])).toEqual([plaster]);
  expect(textureSourceCredits(undefined)).toEqual([]);
});

it('a Poly Haven texture names the artist and the site; ambientCG is not repeated (CV2-16b1b)', async () => {
  const ph: TextureCredit = { ...plaster, source: 'polyhaven', licenceUrl: 'https://polyhaven.com/license', author: 'Rob Tuytel / Poly Haven', attribution: 'Poly Haven (polyhaven.com) — CC0-1.0', sourceUrl: 'https://polyhaven.com/a/wood_floor' };
  expect(showsTextureAuthor(ph)).toBe(true);
  expect(showsTextureAuthor(plaster)).toBe(false);
  // Trimmed and case-insensitive, like the web.
  expect(showsTextureAuthor({ ...plaster, author: ' AMBIENTCG ' })).toBe(false);
  expect(showsTextureAuthor({ ...plaster, author: '   ' })).toBe(false);
  useProductCredits.mockReturnValue({ data: { productSlug: 'parke', productName: 'Parke', models: [], textures: [ph] } satisfies ProductCredits });
  const screen = await render(wrap(<ProductCreditsSection slug="parke" />));
  expect(screen.getAllByText(/Rob Tuytel \/ Poly Haven · Poly Haven \(polyhaven\.com\)/).length).toBeGreaterThan(0);
  expect(i18n.t('credits.textureSources.polyhaven')).toBe('Poly Haven');
});

it('shows "Dokular ve malzemeler" groups on the global screen and tolerates older payloads (CV2-16b1a)', async () => {
  await i18n.changeLanguage('tr');
  try {
    useCatalogCredits.mockReturnValue({ data: { groups: [], items: [], page: 1, pageSize: 50, total: 0 }, isPending: false, isError: false });
    const old = await render(wrap(<CreditsScreen />));
    expect(old.queryByTestId('credits-texture-groups')).toBeNull();
    useCatalogCredits.mockReturnValue({ data: { groups: [], items: [], page: 1, pageSize: 50, total: 0, textureGroups: [{ source: 'ambientcg', licenceId: 'CC0-1.0', licenceName: 'CC0 1.0', licenceUrl: 'https://docs.ambientcg.com/license/', attribution: 'ambientCG (ambientcg.com) — CC0-1.0', productCount: 60 }] } satisfies CatalogCredits, isPending: false, isError: false });
    const screen = await render(wrap(<CreditsScreen />));
    expect(screen.getByTestId('credits-texture-groups')).toBeTruthy();
    expect(screen.getByText('Dokular ve malzemeler')).toBeTruthy();
    expect(screen.getByText('ambientCG')).toBeTruthy();
  } finally {
    await i18n.changeLanguage('en');
  }
});
