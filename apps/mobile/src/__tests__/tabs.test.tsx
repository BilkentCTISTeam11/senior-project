import { render } from '@testing-library/react-native';
import DiscoverScreen from '../app/(tabs)/index';
import RoomsScreen from '../app/(tabs)/rooms';
import MessagesScreen from '../app/(tabs)/messages';
import ProfileScreen from '../app/(tabs)/profile';
import i18n from '../i18n';

jest.mock('../api/client', () => ({ useMe: () => ({ data: undefined, isError: false }) }));

it.each([
  ['nav.discover', DiscoverScreen],
  ['nav.rooms', RoomsScreen],
  ['nav.messages', MessagesScreen],
  ['nav.profile', ProfileScreen],
])('renders the %s tab title', async (title, Component) => {
  const { getAllByText } = await render(<Component />);
  expect(getAllByText(i18n.t(title)).length).toBeGreaterThan(0);
});
