import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';
import { FloorPlanCanvas } from '../rooms/FloorPlanCanvas';
import { rectangle, roomDocument } from '../rooms/configurator';
import { colors } from '../theme';

jest.mock('react-native-gesture-handler', () => jest.requireActual('../test-utils/gestureMocks').gestureHandlerMock());
jest.mock('react-native-reanimated', () => jest.requireActual('../test-utils/gestureMocks').reanimatedMock());
jest.mock('react-native-worklets', () => jest.requireActual('../test-utils/gestureMocks').workletsMock());

describe('P3-2g-h B4 (R8): the fixed face on the plan', () => {
  const color = (value: string) => ({ type: 0, payload: (processColor(value) as number) >>> 0 });
  const document = roomDocument(rectangle(4, 3), 2.7, []);
  const wall = { id: 'w-1', kind: 'WALL' as const, shape: 'RECT' as const, x: 2, z: 1.5, width: 2, depth: 0.2, rotationY: 0 };
  it('a solid copper line on the fixed face, wider than the selected outline; none without fixedFace', async () => {
    const screen = await render(<FloorPlanCanvas document={document} structures={[wall]} highlightStructureId="w-1" />);
    expect(screen.queryByTestId('structure-fixed-face-w-1')).toBeNull();
    await screen.rerender(<FloorPlanCanvas document={document} structures={[wall]} highlightStructureId="w-1" fixedFace={{ structureId: 'w-1', face: 1 }} />);
    const line = screen.getByTestId('structure-fixed-face-w-1');
    expect(line.props.stroke).toEqual(color(colors.copper[600]));
    expect(line.props.strokeDasharray).toBeUndefined();
    expect(Number(line.props.strokeWidth)).toBeGreaterThan(Number(screen.getByTestId('structure-footprint-w-1').props.strokeWidth));
    const face1 = ['x1', 'y1', 'x2', 'y2'].map((key) => Number(line.props[key]));
    expect(face1[1]).toBeCloseTo(face1[3]!, 9);
    await screen.rerender(<FloorPlanCanvas document={document} structures={[wall]} fixedFace={{ structureId: 'w-1', face: 2 }} />);
    const other = screen.getByTestId('structure-fixed-face-w-1');
    const face2 = ['x1', 'y1', 'x2', 'y2'].map((key) => Number(other.props[key]));
    // Face 1 is the +z face (larger plan y), face 2 the other; both span the wall's length, one depth apart (0.2 / 2 m).
    expect(face2[0]).toBeCloseTo(face1[0]!, 9);
    expect(face2[2]).toBeCloseTo(face1[2]!, 9);
    expect(face1[1]! - face2[1]!).toBeGreaterThan(0);
    expect((face1[1]! - face2[1]!) / (face1[2]! - face1[0]!)).toBeCloseTo(0.1, 9);
    await screen.rerender(<FloorPlanCanvas document={document} structures={[wall]} fixedFace={{ structureId: 'nope', face: 2 }} />);
    expect(screen.queryByTestId('structure-fixed-face-nope')).toBeNull();
  });
});
