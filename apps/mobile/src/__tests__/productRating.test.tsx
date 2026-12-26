import { fireEvent, render } from '@testing-library/react-native';
import i18n from '../i18n';
import { ProductCategoryLink } from '../product/ProductCategoryLink';
import { ProductRating } from '../product/ProductRating';

jest.mock('expo-router', () => ({ router: { push: jest.fn() } }));
jest.mock('expo-web-browser', () => ({ openBrowserAsync: jest.fn() }));

const { router } = jest.requireMock('expo-router') as { router: { push: jest.Mock } };
const { openBrowserAsync } = jest.requireMock('expo-web-browser') as { openBrowserAsync: jest.Mock };

beforeAll(async () => { await i18n.changeLanguage('tr'); });

it('shows the localized rating and opens the reviews on the web page', async () => {
  const screen = await render(<ProductRating slug="kanepe" average={4.6} count={12} />);
  await fireEvent.press(screen.getByRole('link', { name: '4,6 / 5, 12 değerlendirme' }));
  expect(openBrowserAsync).toHaveBeenCalledWith(expect.stringMatching(/\/p\/kanepe#reviews-product$/));
});

it('shows nothing without reviews', async () => {
  const screen = await render(<ProductRating slug="kanepe" average={0} count={0} />);
  expect(screen.queryByTestId('product-rating')).toBeNull();
});

it('opens the category listing from the line above the name', async () => {
  const screen = await render(<ProductCategoryLink slug="kanepe" name="Kanepe" />);
  await fireEvent.press(screen.getByRole('link', { name: 'Kanepe kategorisi' }));
  expect(router.push).toHaveBeenCalledWith({ pathname: '/search/results', params: { category: 'kanepe' } });
});
