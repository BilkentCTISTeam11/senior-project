import { render } from '@testing-library/react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import LanguageSettings from '../app/settings/language';
import { useSession } from '../auth/session';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { dismissTo: jest.fn(), back: jest.fn() } }));
jest.mock('../account/account.api', () => ({ updateMe: jest.fn() }));

it.each(['en', 'tr'])('exposes %s as selected without a spoken checkmark', async (language) => {
  await i18n.changeLanguage(language);
  useSession.setState({ status: 'guest', principal: null });
  const screen = await render(<SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, bottom: 0, left: 0, right: 0 } }}><LanguageSettings /></SafeAreaProvider>);
  for (const option of ['en', 'tr']) {
    const row = screen.getByRole('button', { name: i18n.t(`settings.languages.${option}`) });
    expect(row.props.accessibilityState).toEqual({ selected: option === language });
    expect(row.props.accessibilityLabel).not.toContain('✓');
  }
});
