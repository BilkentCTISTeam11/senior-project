import type {
  CaptureElement,
  CaptureResultV1,
  CaptureResultV2,
  CaptureSurfaceV2,
  CaptureTransform,
} from './types';
export const captureTransform = (x = 0, y = 0, z = 0, yaw = 0): CaptureTransform => [
  Math.cos(yaw),
  0,
  -Math.sin(yaw),
  0,
  0,
  1,
  0,
  0,
  Math.sin(yaw),
  0,
  Math.cos(yaw),
  0,
  x,
  y,
  z,
  1,
];
export function sampleScan(): CaptureResultV1 {
  const element = (
    identifier: string,
    x: number,
    y: number,
    z: number,
    width: number,
    height: number,
    yaw = 0,
  ): CaptureElement => ({
    identifier,
    transform: captureTransform(x, y, z, yaw),
    dimensions: { x: width, y: height, z: 0.1 },
  });
  return {
    version: 1,
    floors: [
      {
        transform: captureTransform(),
        polygonCorners: [
          { x: 0, y: 0, z: 0 },
          { x: 5, y: 0, z: 0 },
          { x: 5, y: 0, z: 4 },
          { x: 0, y: 0, z: 4 },
        ],
      },
    ],
    walls: [
      element('south', 2.5, 1.35, 0, 5, 2.7),
      element('east', 5, 1.35, 2, 4, 2.7, Math.PI / 2),
      element('north', 2.5, 1.35, 4, 5, 2.7),
      element('west', 0, 1.35, 2, 4, 2.7, Math.PI / 2),
    ],
    doors: [{ ...element('door', 1, 1.05, 0, 0.9, 2.1), parentIdentifier: 'south', isOpen: false }],
    windows: [
      element('window1', 5, 1.6, 2, 1.2, 1.2, Math.PI / 2),
      element('window2', 3, 1.6, 4, 1.4, 1.2),
    ],
    openings: [],
    objects: [
      {
        identifier: 'sofa',
        category: 'Sofa',
        transform: captureTransform(2.5, 0.45, 3),
        dimensions: { x: 2, y: 0.9, z: 0.8 },
      },
      {
        identifier: 'table',
        category: 'Table',
        transform: captureTransform(2, 0.35, 1.8),
        dimensions: { x: 1, y: 0.7, z: 0.6 },
      },
    ],
  };
}

/** Synthetic contract example; never a real RoomPlan golden recording. */
export function sampleScanV2(): CaptureResultV2 {
  const raw = sampleScan();
  const surface = (element: CaptureElement): CaptureSurfaceV2 => ({
    ...element,
    confidence: 'high',
    story: 0,
    completedEdges: ['bottom', 'left', 'right', 'top'],
  });
  const walls = raw.walls.map(surface);
  walls[0]!.polygonCorners = [
    { x: -2.5, y: -1.35, z: 0 },
    { x: 2.5, y: -1.35, z: 0 },
    { x: 2.5, y: 1.35, z: 0 },
    { x: -2.5, y: 1.35, z: 0 },
  ];
  walls[0]!.curve = { centerX: 0, centerY: 0, radius: 2.5, startAngle: 0, endAngle: Math.PI };
  return {
    version: 2,
    story: 0,
    sections: [{ label: 'livingRoom', center: { x: 2.5, y: 0, z: 2 }, story: 0 }],
    walls,
    doors: raw.doors.map((door) => ({ ...surface(door), isOpen: door.isOpen })),
    windows: raw.windows.map(surface),
    openings: raw.openings.map(surface),
    floors: raw.floors.map((floor) => ({ ...floor, confidence: 'high', story: 0 })),
    objects: raw.objects.map((object) => ({
      ...object,
      confidence: 'medium',
      story: 0,
      attributes:
        object.identifier === 'sofa'
          ? { sofaType: 'rectangular' }
          : { tableType: 'coffee', tableShapeType: 'rectangular' },
    })),
    session: {
      durationSeconds: 42.3,
      instructions: {
        moveCloseToWall: { transitions: 2, seconds: 3.2 },
        slowDown: { transitions: 1, seconds: 1.1 },
      },
    },
  };
}
