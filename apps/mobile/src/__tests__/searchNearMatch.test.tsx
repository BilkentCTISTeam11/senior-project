import { fireEvent, render } from '@testing-library/react-native';
import { router } from 'expo-router';
import SearchResults from '../app/search/results';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { push: jest.fn(), replace: jest.fn() }, useLocalSearchParams: () => ({ q: 'kanepr', has3d: 'true' }), useIsFocused: () => true, useFocusEffect: jest.fn() }));
jest.mock('react-native-safe-area-context', () => jest.requireActual('react-native-safe-area-context/jest/mock').default);
jest.mock('../catalog/ProductCard', () => ({ ProductCard: () => null }));
jest.mock('../catalog/catalog', () => ({
  flattenProductPages: () => [],
  useProductsInfinite: () => ({ data: { pages: [{ total: 3, items: [], correctedQuery: 'kanepe' }] }, isPending: false, isError: false }),
}));

beforeAll(async () => { await i18n.changeLanguage('en'); });

it('names the understood word of a near match and searches it on press', async () => {
  const screen = await render(<SearchResults />);
  expect(screen.getByText('No results for “kanepr”.')).toBeTruthy();
  await fireEvent.press(screen.getByRole('link', { name: 'Did you mean: kanepe' }));
  expect(router.replace).toHaveBeenCalledWith({ pathname: '/search/results', params: expect.objectContaining({ q: 'kanepe' }) });
});
