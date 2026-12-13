import { fireEvent, render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import Plans from '../app/plans';
import i18n from '../i18n';

const mockRefetch = jest.fn();
let mockData: unknown;
jest.mock('expo-router', () => ({ useLocalSearchParams: () => ({ reason: "quota", used: "3", limit: "3" }) }));
jest.mock('../api/client', () => ({ useMe: () => ({}) }));
jest.mock('../account/account.api', () => ({ usePlanCatalogue: () => ({ data: mockData, refetch: mockRefetch }) }));
const renderScreen = () => render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}><Plans /></SafeAreaProvider>);
beforeAll(async () => { await i18n.changeLanguage('en'); });

test.each([{ data: [] }, { data: { plans: [] } }])('offers retry for invalid catalogue $data', async ({ data }) => {
  mockData = data;
  mockRefetch.mockClear();
  const screen = await renderScreen();
  await fireEvent.press(screen.getByText(i18n.t('common.retry')));
  expect(mockRefetch).toHaveBeenCalledTimes(1);
});

test('shows room usage even when the catalogue fails', async () => {
  mockData = [];
  const screen = await renderScreen();
  expect(screen.getByText(/3 \/ 3/)).toBeTruthy();
});
