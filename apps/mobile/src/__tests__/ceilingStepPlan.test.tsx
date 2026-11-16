import { render } from '@testing-library/react-native';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { roomDocument, rectangle } from '../rooms/configurator';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

/** The polygon renders as a path `M x y x y ... z`: two numbers per vertex. */
const vertexCount = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).length / 2;

test('LV-5c: a ceiling area with a polygon is drawn along its outline, a rectangle area as four corners', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const diagonal = {
    id: 'step', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15,
    polygon: [[0, 0], [4, 0], [0, 3]] as [number, number][],
    split: { a: [4, 0] as [number, number], b: [0, 3] as [number, number], side: 1 as const },
  };
  const old = { id: 'old', x: 2, z: 1, width: 1, depth: 1, elevation: 0.3 };
  const screen = await render(<FloorPlanCanvas document={document} ceilingAreas={[diagonal, old]} />);
  const step = screen.getByTestId('ceiling-footprint-step').props.d;
  expect(vertexCount(step)).toBe(3);
  expect(vertexCount(screen.getByTestId('ceiling-footprint-old').props.d)).toBe(4);
});
