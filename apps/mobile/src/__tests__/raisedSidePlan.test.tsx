import { render } from '@testing-library/react-native';
import { FloorPlanCanvas, polygonLabelPoint } from '../rooms/FloorPlanCanvas';
import { pointInPolygon } from '@keyif/scene-engine';
import { roomDocument, rectangle } from '../rooms/configurator';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

/** The polygon renders as a path `M x y x y ... z`: two numbers per vertex. */
const vertexCount = (d: string) => (d.match(/-?\d+(\.\d+)?/g) ?? []).length / 2;

test('LV-4m: a raised area with a split polygon is drawn along its outline, a rectangle as four corners', async () => {
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const side = {
    id: 'side', x: 0, z: 0, width: 4, depth: 3, elevation: 0.15,
    polygon: [[0, 0], [4, 0], [0, 3]] as [number, number][],
    split: { a: [4, 0] as [number, number], b: [0, 3] as [number, number], side: 1 as const },
  };
  const old = { id: 'old', x: 2, z: 1, width: 1, depth: 1, elevation: 0.3 };
  const screen = await render(<FloorPlanCanvas document={document} raisedAreas={[side]} />);
  expect(vertexCount(screen.getByTestId('raised-footprint-side').props.d)).toBe(3);
  expect(screen.getByTestId('raised-label-side')).toBeTruthy();
  const rect = await render(<FloorPlanCanvas document={document} raisedAreas={[old]} />);
  expect(vertexCount(rect.getByTestId('raised-footprint-old').props.d)).toBe(4);
});

test('LV-4m: the label point of an L-shaped region lies inside it (the centroid is in the notch)', () => {
  const lShape: [number, number][] = [[0, 0], [6, 0], [6, 1], [1, 1], [1, 6], [0, 6]];
  const [x, z] = polygonLabelPoint(lShape);
  expect(pointInPolygon([x, z], lShape)).toBe(true);
  expect(polygonLabelPoint([[0, 0], [4, 0], [0, 3]])[0]).toBeGreaterThan(0);
});
