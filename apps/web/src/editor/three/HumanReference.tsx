import { Html } from '@react-three/drei';
import { useThree } from '@react-three/fiber';
import { useEffect, useMemo } from 'react';
import { type BufferGeometry, CapsuleGeometry, MeshStandardMaterial, SphereGeometry } from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  effectiveProduct,
  effectiveRoom,
  floorElevationAt,
  geometricSize,
  placedItemRotationY,
} from '@keyif/scene-engine';
import { type CameraMode, useEditorStore } from '../editor.store';
import { formatCm } from '../measure';
import { renderExclude } from '../render/renderTags';
import { HUMAN_HEIGHT, HUMAN_RADIUS, type HumanTarget, humanSpot } from './humanReference';

// Below the floating editor chrome (z-10+), like the measurement labels.
const Z_RANGE: [number, number] = [5, 0];
const LABEL =
  'pointer-events-none select-none whitespace-nowrap rounded-full bg-ink-950/85 px-2 py-0.5 text-[10px] font-semibold text-ink-50 shadow';

/** A capsule standing between two heights (its rounded ends included), at (x, z) on the floor plane. */
function capsule(radius: number, bottom: number, top: number, x = 0, z = 0): BufferGeometry {
  const geometry = new CapsuleGeometry(radius, Math.max(0.001, top - bottom - 2 * radius), 4, 10);
  geometry.translate(x, (bottom + top) / 2, z);
  return geometry;
}

/**
 * HUMAN-01: a plain, neutral human silhouette, floor (y = 0) to the top of the head exactly `HUMAN_HEIGHT`, front toward +Z.
 * Proportions of a ~165 cm adult: hips ~0.85 m, shoulders ~1.37 m, shoulder width ~0.47 m across the arms. One merged geometry, one draw call.
 */
export function buildHumanGeometry(height = HUMAN_HEIGHT): BufferGeometry {
  const k = height / 1.65;
  const head = new SphereGeometry(0.105 * k, 16, 12);
  head.translate(0, height - 0.105 * k, 0);
  // The torso is flattened front to back (a chest is wider than it is deep).
  const torso = capsule(0.145 * k, 0.8 * k, 1.42 * k);
  torso.scale(1, 1, 0.7);
  const parts = [
    capsule(0.07 * k, 0, 0.88 * k, -0.08 * k), // legs
    capsule(0.07 * k, 0, 0.88 * k, 0.08 * k),
    torso,
    capsule(0.045 * k, 0.78 * k, 1.38 * k, -0.19 * k), // arms
    capsule(0.045 * k, 0.78 * k, 1.38 * k, 0.19 * k),
    capsule(0.045 * k, 1.36 * k, 1.47 * k), // neck
    head,
  ];
  const merged = mergeGeometries(parts.map((part) => part.toNonIndexed()));
  for (const part of parts) part.dispose();
  if (!merged) throw new Error('HUMAN_GEOMETRY');
  merged.computeBoundingBox();
  return merged;
}

/** HUMAN-01: hidden where it makes no sense: the walkthrough (the user is the person) and the 2D plan. */
export function humanReferenceShown(
  mode: CameraMode,
  enabled: boolean,
  presenting: boolean,
): boolean {
  return enabled && !presenting && mode !== 'WALKTHROUGH' && mode !== 'FLOOR_PLAN';
}

/** HUMAN-01: the 165 cm human scale reference ("Ölçüleri göster" → "İnsan ölçeği"). View only: never picked, never saved. */
export function HumanReference({ mode }: { mode: CameraMode }) {
  const enabled = useEditorStore((s) => s.measurements.person);
  const presenting = useEditorStore((s) => s.presenting);
  return humanReferenceShown(mode, enabled, presenting) ? <HumanReferenceView /> : null;
}

function HumanReferenceView() {
  const room = useEditorStore((s) => s.room);
  // Only the selected item (and its host) are read, so moving another item does not move the figure or re-render it.
  const selected = useEditorStore((s) =>
    s.selectedId ? (s.aiPreview ?? s.scene)?.items.find((i) => i.id === s.selectedId) : undefined,
  );
  const host = useEditorStore((s) =>
    selected?.anchor === 'SURFACE' && selected.parentItemId
      ? (s.aiPreview ?? s.scene)?.items.find((i) => i.id === selected.parentItemId)
      : undefined,
  );
  const designZones = useEditorStore((s) => (s.aiPreview ?? s.scene)?.designZones);
  const products = useEditorStore((s) => s.products);
  const { invalidate } = useThree();
  const geometry = useMemo(() => buildHumanGeometry(), []);
  const material = useMemo(
    () => new MeshStandardMaterial({ color: '#8a8f98', roughness: 0.85, metalness: 0 }),
    [],
  );
  useEffect(
    () => () => {
      geometry.dispose();
      material.dispose();
    },
    [geometry, material],
  );

  const spot = useMemo(() => {
    if (!room) return null;
    // A SURFACE guest (a vase on a sideboard) is judged by its host: the figure stands next to the sideboard, not inside it.
    const item = host ?? selected;
    const product = item ? effectiveProduct(item, products[item.productId]) : undefined;
    let target: HumanTarget | null = null;
    if (item && product) {
      const size = geometricSize(product);
      target = {
        x: item.position.x,
        z: item.position.z,
        rotationY: placedItemRotationY(item, room.floorPolygon),
        anchor: item.anchor,
        width: size.width,
        depth: size.depth,
        inRow: item.runId !== undefined || item.slot !== undefined,
      };
    }
    const at = humanSpot(room.floorPolygon, target);
    if (!at) return null;
    // The floor level the walkthrough stands on (raised areas and designed floor levels). Sampled over the figure's floor
    // disc, highest wins: at a step the figure stands on the upper level instead of sinking into it.
    const floorRoom = effectiveRoom(room, { designZones });
    const r = HUMAN_RADIUS * 0.7;
    const floor = Math.max(
      ...[
        [0, 0],
        [r, 0],
        [-r, 0],
        [0, r],
        [0, -r],
      ].map(([dx, dz]) => floorElevationAt(floorRoom, at.x + dx!, at.z + dz!)),
    );
    return { ...at, y: floor };
  }, [room, selected, host, products, designZones]);
  useEffect(() => invalidate(), [spot, invalidate]);

  if (!spot) return null;
  return (
    <group
      name="human-reference"
      position={[spot.x, spot.y, spot.z]}
      rotation={[0, spot.rotationY, 0]}
      {...renderExclude('helper')}
    >
      <mesh geometry={geometry} material={material} raycast={() => null} />
      <Html
        position={[0, HUMAN_HEIGHT + 0.12, 0]}
        center
        zIndexRange={Z_RANGE}
        style={{ pointerEvents: 'none' }}
      >
        <span className={LABEL} data-testid="human-reference-label">
          {formatCm(HUMAN_HEIGHT)}
        </span>
      </Html>
    </group>
  );
}
