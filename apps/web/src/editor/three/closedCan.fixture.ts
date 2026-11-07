import {
  type BufferGeometry,
  CircleGeometry,
  CylinderGeometry,
  DoubleSide,
  Group,
  Mesh,
  MeshBasicMaterial,
  RingGeometry,
} from 'three';

/**
 * CV2-04g §5.2 test fixture (never part of the app bundle): the CLOSED CAN of a recessed ceiling spot, built from the spec's
 * dimensions. Y-up, origin bottom-centre, the visible face at the bottom (16c1 convention); the ceiling plane cuts the model
 * at `y = flange` (the flange's top face lies in the plane, `recess_depth` = height - flange). Everything above the plane is
 * a closed shell: inner wall and top cap with a radius of at least `r + 4 mm` (r = the hole radius), so no ray through the
 * hole reaches the background at any angle. The `Glow` lens sits 8/10/12 mm above the plane facing -Y, a matte reflector
 * baffle around the lens (the rest of the aperture looks into the can: wall and top cap). `options.cap = false` and `options.wallRadius` build the negative controls.
 */
export interface CanSize {
  name: string;
  /** Ring (flange) outer radius R, metres. */
  ring: number;
  /** Model height, metres. */
  height: number;
  /** recess_depth, metres. */
  depth: number;
  /** Lens height above the ceiling plane, metres. */
  lensRise: number;
}
export const CAN_SIZES: readonly CanSize[] = [
  { name: 'Ø80', ring: 0.04, height: 0.06, depth: 0.057, lensRise: 0.008 },
  { name: 'Ø100', ring: 0.05, height: 0.068, depth: 0.065, lensRise: 0.01 },
  { name: 'Ø120', ring: 0.06, height: 0.072, depth: 0.069, lensRise: 0.012 },
];
/** The flange lip: the hole radius is the ring radius minus this (RECESS_CIRCLE_LIP). */
export const CAN_LIP = 0.008;

export interface CanColors {
  ring: string;
  reflector: string;
  can: string;
  lens: string;
}
export const CAN_COLORS: CanColors = {
  ring: '#ffffff',
  reflector: '#202020',
  can: '#303030',
  lens: '#ffe27a',
};

export interface ClosedCan {
  group: Group;
  /** Height of the plane above the model bottom (the flange thickness t). */
  flange: number;
  holeRadius: number;
  wallRadius: number;
  /** Everything that can stop a ray through the hole (wall, cap, cone, lens). */
  blockers: Mesh[];
}

export function closedCan(
  size: CanSize,
  options: { cap?: boolean; wallRadius?: number; colors?: CanColors } = {},
): ClosedCan {
  const colors = options.colors ?? CAN_COLORS;
  const flange = size.height - size.depth;
  const holeRadius = size.ring - CAN_LIP;
  // At least r + 4 mm, and inside the ring so the flange covers the wall's foot.
  const wallRadius = options.wallRadius ?? size.ring - 0.002;
  const basic = (color: string) => new MeshBasicMaterial({ color, side: DoubleSide });
  const group = new Group();
  const blockers: Mesh[] = [];
  const add = (
    geometry: BufferGeometry,
    color: string,
    blocks: boolean,
    y: number,
    flipDown = false,
  ) => {
    const mesh = new Mesh(geometry, basic(color));
    mesh.position.y = y;
    if (flipDown) mesh.rotation.x = Math.PI / 2; // RingGeometry/CircleGeometry face +Z; rotate to face -Y.
    mesh.updateMatrixWorld(true);
    group.add(mesh);
    if (blocks) blockers.push(mesh);
    return mesh;
  };

  // The trim ring: an annulus from the aperture (85% of R, just inside the hole) to R, its lit face at y = 0.
  const aperture = size.ring * 0.85;
  add(new RingGeometry(aperture, size.ring, 48), colors.ring, false, 0, true);
  // The can: an open-ended cylinder from the plane to the model top, plus the top cap.
  const wallHeight = size.height - flange;
  add(
    new CylinderGeometry(wallRadius, wallRadius, wallHeight, 48, 1, true),
    colors.can,
    true,
    flange + wallHeight / 2,
  );
  if (options.cap !== false)
    add(new CircleGeometry(wallRadius, 48), colors.can, true, size.height, true);
  // The lens (the `Glow` mesh) and the matte reflector baffle around it, both facing -Y at the lens height.
  const lensY = flange + size.lensRise;
  const lensRadius = size.ring * 0.6;
  add(new RingGeometry(lensRadius, size.ring * 0.75, 48), colors.reflector, true, lensY, true);
  add(new CircleGeometry(lensRadius, 48), colors.lens, true, lensY, true);
  group.updateMatrixWorld(true);
  return { group, flange, holeRadius, wallRadius, blockers };
}
