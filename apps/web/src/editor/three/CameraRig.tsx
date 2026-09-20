import { OrbitControls } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo, useRef } from 'react';
import { MathUtils, type OrthographicCamera, type PerspectiveCamera, Vector3 } from 'three';
import { type RoomDocument } from '@keyif/scene-schema';
import { elevationCamera } from '@keyif/scene-engine';
import { type CameraMode, useEditorStore } from '../editor.store';
import {
  clampZoom,
  dollyDistance,
  dollyLimitsOf,
  ORTHO_ZOOM,
  topViewDistanceToFit,
  type ZoomDirection,
  zoomLimitsOf,
} from './zoom';

const MIN_DISTANCE = 1.2;
const DEFAULT_FOV = 50;

/**
 * FR-DSN-20/22/23/25: per-mode camera rules. Orbit is bounded so a first-time user cannot
 * lose the room off-screen; top-down locks rotation; dollhouse is a fixed corner preset with
 * tighter angle bounds; elevation is a straight-on view of one wall.
 */
export function CameraRig({ room, mode }: { room: RoomDocument; mode: CameraMode }) {
  const controls = useRef<React.ComponentRef<typeof OrbitControls>>(null);
  const { camera, size } = useThree();
  const mutableCamera = useRef(camera);
  const request = useEditorStore((s) => s.cameraRequest);
  const selectedId = useEditorStore((s) => s.selectedId);
  const scene = useEditorStore((s) => s.scene);
  const elevationWall = useEditorStore((s) => s.elevationWall);
  const dragging = useEditorStore((s) => s.dragging);

  const bounds = useMemo(() => {
    const xs = room.floorPolygon.map((p) => p[0]);
    const zs = room.floorPolygon.map((p) => p[1]);
    const minX = Math.min(...xs),
      maxX = Math.max(...xs),
      minZ = Math.min(...zs),
      maxZ = Math.max(...zs);
    return {
      minX,
      maxX,
      minZ,
      maxZ,
      cx: (minX + maxX) / 2,
      cz: (minZ + maxZ) / 2,
      span: Math.max(maxX - minX, maxZ - minZ, room.ceilingHeight),
    };
  }, [room]);
  const maxDistance = bounds.span * 3;
  const elevation = useMemo(
    () => elevationCamera(room, elevationWall, size.width / Math.max(size.height, 1)),
    [room, elevationWall, size.width, size.height],
  );
  const distanceLimits =
    mode === 'ELEVATION'
      ? { min: elevation.minDistance, max: elevation.maxDistance }
      : { min: MIN_DISTANCE, max: maxDistance };

  const setPerspectiveFov = (fov: number) => {
    const perspective = mutableCamera.current as PerspectiveCamera;
    if (!perspective.isPerspectiveCamera || perspective.fov === fov) return;
    perspective.fov = fov;
    perspective.updateProjectionMatrix();
  };

  const frame = (kind: 'reset' | 'focus') => {
    const c = controls.current;
    if (!c) return;
    const target = new Vector3(bounds.cx, room.ceilingHeight * 0.35, bounds.cz);
    const focusing = kind === 'focus' && selectedId && mode !== 'TOP_3D' && mode !== 'ELEVATION';
    if (focusing) {
      const item = scene?.items.find((i) => i.id === selectedId);
      if (item) target.set(item.position.x, item.position.y + 0.4, item.position.z);
    }
    const dist = focusing ? Math.max(2.5, bounds.span * 0.6) : bounds.span * 1.35;
    if (mode !== 'ELEVATION') setPerspectiveFov(DEFAULT_FOV);
    if (mode === 'TOP_DOWN') {
      camera.position.set(target.x, dist * 2, target.z + 0.001);
    } else if (mode === 'DOLLHOUSE') {
      camera.position.set(
        bounds.maxX + dist * 0.6,
        room.ceilingHeight + dist * 0.55,
        bounds.maxZ + dist * 0.6,
      );
    } else if (mode === 'TOP_3D') {
      target.set(bounds.cx, 0.3, bounds.cz);
      // Wall tops are ceilingHeight closer to the camera than the floor and look correspondingly bigger:
      // fit the span at that height, i.e. push the camera back by the wall height.
      const dist =
        room.ceilingHeight +
        topViewDistanceToFit(bounds.span, size.width / Math.max(size.height, 1));
      const polar = MathUtils.degToRad(9);
      const azimuth = Math.atan2(0.85, 0.55);
      camera.position.set(
        target.x + dist * Math.sin(polar) * Math.cos(azimuth),
        target.y + dist * Math.cos(polar),
        target.z + dist * Math.sin(polar) * Math.sin(azimuth),
      );
    } else if (mode === 'ELEVATION') {
      target.fromArray(elevation.target);
      camera.position.fromArray(elevation.position);
      setPerspectiveFov(elevation.fov);
    } else {
      camera.position.set(
        target.x + dist * 0.55,
        room.ceilingHeight * 0.9 + dist * 0.35,
        target.z + dist * 0.85,
      );
    }
    c.target.copy(target);
    const framed = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if ((framed as OrthographicCamera).isOrthographicCamera) {
      framed.zoom = 1; // a re-frame also resets the ortho zoom
    }
    c.update();
    fitOrtho();
    publishZoomLimits();
  };

  const fitOrtho = () => {
    const cam = mutableCamera.current as PerspectiveCamera | OrthographicCamera;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      const aspect = size.width / size.height;
      const half = bounds.span * 0.62;
      o.left = -half * aspect;
      o.right = half * aspect;
      o.top = half;
      o.bottom = -half;
      o.near = 0.1;
      o.far = 100;
      o.updateProjectionMatrix();
    }
  };

  /** Tells the zoom buttons whether the current view can still zoom in / out. */
  const publishZoomLimits = () => {
    const c = controls.current;
    if (!c) return;
    const cam = mutableCamera.current;
    const limit = (cam as OrthographicCamera).isOrthographicCamera
      ? zoomLimitsOf(cam.zoom, ORTHO_ZOOM)
      : dollyLimitsOf(cam.position.distanceTo(c.target), {
          min: distanceLimits.min,
          max: distanceLimits.max,
        });
    useEditorStore.getState().setZoomAtLimit(limit);
  };

  /** One zoom-button step: ortho cameras scale `zoom`, perspective cameras dolly along the view ray. */
  const zoomBy = (direction: ZoomDirection) => {
    const c = controls.current;
    if (!c) return;
    const cam = mutableCamera.current;
    if ((cam as OrthographicCamera).isOrthographicCamera) {
      const o = cam as OrthographicCamera;
      o.zoom = clampZoom(o.zoom, direction, ORTHO_ZOOM);
      o.updateProjectionMatrix();
    } else {
      const offset = cam.position.clone().sub(c.target);
      const next = dollyDistance(offset.length(), direction, {
        min: distanceLimits.min,
        max: distanceLimits.max,
      });
      cam.position.copy(c.target).add(offset.setLength(next));
    }
    c.update();
    publishZoomLimits();
  };

  // Re-frame on mode change, elevation wall change, and explicit reset/focus requests.
  useEffect(() => {
    mutableCamera.current = camera;
  }, [camera]);
  useEffect(() => {
    frame('reset');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, elevationWall, bounds]);
  // A request that predates this mount (mode switches remount the rig) is not ours to replay.
  const handledNonce = useRef(request?.nonce ?? 0);
  useEffect(() => {
    if (!request || request.nonce === handledNonce.current) return;
    handledNonce.current = request.nonce;
    if (request.kind === 'zoomIn') zoomBy('in');
    else if (request.kind === 'zoomOut') zoomBy('out');
    else frame(request.kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request]);
  useEffect(fitOrtho, [size]); // eslint-disable-line react-hooks/exhaustive-deps

  const orbitLimits =
    mode === 'DOLLHOUSE'
      ? { minPolar: MathUtils.degToRad(25), maxPolar: MathUtils.degToRad(60) }
      : mode === 'TOP_3D'
        ? { minPolar: 0, maxPolar: MathUtils.degToRad(25) }
        : { minPolar: MathUtils.degToRad(10), maxPolar: MathUtils.degToRad(88) };
  const rotate = mode === 'ORBIT' || mode === 'DOLLHOUSE' || mode === 'TOP_3D';

  return (
    <OrbitControls
      ref={controls}
      makeDefault
      enabled={!dragging}
      enableRotate={rotate}
      enablePan={mode !== 'ELEVATION'}
      enableZoom
      enableDamping
      dampingFactor={0.12}
      minDistance={distanceLimits.min}
      maxDistance={distanceLimits.max}
      minZoom={ORTHO_ZOOM.min}
      maxZoom={ORTHO_ZOOM.max}
      minPolarAngle={orbitLimits.minPolar}
      maxPolarAngle={orbitLimits.maxPolar}
      // Keep the pan target inside the room so the user can never lose it (FR-DSN-22).
      onChange={() => {
        const c = controls.current;
        if (!c) return;
        const t = c.target;
        const m = 1.5;
        t.x = MathUtils.clamp(t.x, bounds.minX - m, bounds.maxX + m);
        t.z = MathUtils.clamp(t.z, bounds.minZ - m, bounds.maxZ + m);
        t.y = MathUtils.clamp(t.y, 0, room.ceilingHeight);
        publishZoomLimits();
      }}
      mouseButtons={{ LEFT: rotate ? 0 : 2, MIDDLE: 1, RIGHT: 2 }}
      touches={{ ONE: rotate ? 0 : 1, TWO: 2 }}
    />
  );
}
