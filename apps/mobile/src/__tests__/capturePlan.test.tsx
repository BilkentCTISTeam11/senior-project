import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { roomDocument, rectangle } from '../rooms/configurator';
import { colors } from '../theme';
import '../i18n';

jest.mock('react-native-gesture-handler', () => {
  const gesture: object = new Proxy({}, { get: () => () => gesture });
  return { Gesture: { Tap: () => gesture, Pinch: () => gesture, Pan: () => gesture, Simultaneous: () => gesture },
    GestureDetector: jest.requireActual('react-native').View };
});
jest.mock('react-native-reanimated', () => ({
  __esModule: true,
  default: { createAnimatedComponent: (component: unknown) => component },
  useAnimatedProps: (callback: () => unknown) => callback(),
  useSharedValue: (value: number | boolean) => ({ value, get() { return this.value; }, set(next: number | boolean) { this.value = next; } }),
}));

test('passages are dashed, unknown doors solid, and only the selected stroke is highlighted', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, [
    { id: 'passage', type: 'OPENING', wallIndex: 0, width: 1, height: 2, offset: 0, sillHeight: 0, swing: 'NONE' },
    { id: 'door', type: 'DOOR', wallIndex: 0, width: 1, height: 2, offset: 2, sillHeight: 0, swing: 'NONE' },
  ]);
  const screen = await render(<FloorPlanCanvas document={document} highlightOpeningId="passage" />);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeDasharray).toEqual(['6', '4']);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeWidth).toBe(8);
  expect(screen.getByTestId('opening-stroke-passage').props.stroke).toEqual({ type: 0, payload: (processColor(colors.copper[600]) as number) >>> 0 });
  expect(screen.getByTestId('opening-stroke-door').props.strokeDasharray).toBeUndefined();
  expect(screen.getByTestId('opening-stroke-door').props.strokeWidth).toBe(2);
  await screen.rerender(<FloorPlanCanvas document={document} />);
  expect(screen.getByTestId('opening-stroke-passage').props.strokeWidth).toBe(2);
});
