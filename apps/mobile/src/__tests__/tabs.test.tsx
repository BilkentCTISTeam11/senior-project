import { render } from '@testing-library/react-native';
import DiscoverScreen from '../app/(tabs)/index';
import RoomsScreen from '../app/(tabs)/rooms';
import MessagesScreen from '../app/(tabs)/messages';
import ProfileScreen from '../app/(tabs)/profile';

it.each([
  ['Discover', DiscoverScreen],
  ['My Rooms', RoomsScreen],
  ['Messages', MessagesScreen],
  ['Profile', ProfileScreen],
])('renders the %s tab title', async (title, Component) => {
  const { getByText } = await render(<Component />);
  expect(getByText(title)).toBeTruthy();
});
