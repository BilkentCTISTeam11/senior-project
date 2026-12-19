import { createContext, useContext, useEffect, useMemo } from 'react';
import { type BufferGeometry, Color, DoubleSide, MeshBasicMaterial } from 'three';
import {
  effectiveRoom, openingFrameCaster, openingSunLux, renderDaylight, withDesignedOpenings,
  type RenderDaylight, type WallSegment,
} from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { lightingAtTime } from '../lightingTime';
import { renderWebFacts } from '../render/renderWebFacts';
import { renderExclude } from '../render/renderTags';
import { useOpeningGlass } from './glazedOpenings';
import { toGeometry } from './meshData';
import { useSkylightStatus } from './skylight/skylightStatus';

/** Use the same designed openings, glazing, doors, curtains and skylight gates as the tracer.
 * One result drives both the light and the shell that casts its shadow. */
export function usePreviewDaylight(
  room: RoomDocument | null, scene: SceneDocument | null, products: Record<string, EditorProduct>,
  time: 'day' | 'night' | null, enabled: boolean,
) {
  const glass = useOpeningGlass();
  const openDoors = useEditorStore((s) => s.openDoors);
  const draftOpeningId = useEditorStore((s) => s.draftOpeningId);
  const ceilingExposure = useEditorStore((s) => s.ceilingExposure);
  const skylightCutFailed = useSkylightStatus((s) => s.cutFailed);
  return useMemo(() => {
    if (!enabled || !room || !scene) return null;
    const webFacts = renderWebFacts({
      room: withDesignedOpenings(room, effectiveRoom(room, scene)), scene, products, glass,
      openDoors, draftOpeningId, ceilingExposure, skylightCutFailed,
    });
    return renderDaylight({ room, scene: { ...scene, lighting: lightingAtTime(scene.lighting, time) }, webFacts });
  }, [enabled, room, scene, products, glass, openDoors, draftOpeningId, ceilingExposure, skylightCutFailed, time]);
}

export const PreviewDaylight = createContext<RenderDaylight | null>(null);

/** The live view compresses daylight for a fixed display exposure. Preserve actual solar elevation
 * and tint. A transmitted sky term remains with a north-facing window, without a direct sun. */
export function previewSun(day: RenderDaylight | null, area: number) {
  if (!day?.on || day.mode === 'MOON') return null;
  let aperture = 0;
  let transmission = 0;
  for (const o of day.openings) {
    aperture += o.width * o.height * o.transmission;
    if (openingSunLux(day, o) > 0) transmission = Math.max(transmission, o.transmission);
  }
  const sky = Math.min(1.3, Math.sqrt(day.sky.illuminanceLux / 12_000 * aperture * 10 / Math.max(1, area)));
  const direct = Math.min(5, 3.2 * Math.pow(day.sun.illuminanceLux / 90_000, 0.65) * transmission);
  return { direct, sky, color: new Color().setRGB(...day.sun.colour), direction: day.sun.toSun };
}

interface Walls {
  room: RoomDocument;
  walls: readonly WallSegment[];
  wallGeos: readonly { outer: BufferGeometry; index: number }[];
  ceiling: BufferGeometry;
  cut: BufferGeometry;
}

/** Visible walls and roofs can fade out of an orbit view. These unpickable copies only write into
 * shadow maps and never participate in probe rendering, ray tracing or atlas collection. */
export function PreviewShell(props: Walls) {
  const daylight = useContext(PreviewDaylight);
  if (!daylight?.on || daylight.mode !== 'SUN' ||
    !daylight.openings.some((o) => o.transmission > 0 && openingSunLux(daylight, o) > 0)) return null;
  return <Casters {...props} daylight={daylight} />;
}

function Casters({ room, walls, wallGeos, ceiling, cut, daylight }: Walls & { daylight: RenderDaylight }) {
  const glass = useOpeningGlass();
  const open = useEditorStore((s) => s.openDoors);
  const material = useMemo(() => new MeshBasicMaterial({
    side: DoubleSide, colorWrite: false, depthWrite: false, fog: false, toneMapped: false,
  }), []);
  useEffect(() => () => material.dispose(), [material]);
  const apertureKey = JSON.stringify(daylight.openings.filter((o) => o.transmission > 0).map((o) => o.id));
  const frames = useMemo(() => {
    const admitted = new Set<string>(JSON.parse(apertureKey));
    return room.openings.flatMap((o) => {
      const wall = walls[o.wallIndex];
      if (!wall || o.type === 'OPENING') return [];
      const shut = o.type === 'DOOR' && !open[o.id];
      const bounds = glass.get(o.id)?.bounds;
      const sealed = !admitted.has(o.id);
      const mesh = openingFrameCaster(o, wall, {
        fullLeaf: sealed || (shut && !!bounds), glassHole: sealed ? null : bounds,
      });
      return [{ id: o.id, geometry: toGeometry(mesh) }];
    });
  }, [apertureKey, glass, open, room, walls]);
  useEffect(() => () => frames.forEach((frame) => frame.geometry.dispose()), [frames]);
  const roof = daylight.openings.some((o) => o.kind === 'SKYLIGHT' && o.transmission > 0) ? cut : ceiling;
  const shadow = { material, castShadow: true, raycast: () => null, dispose: null };
  return (
    <group name="preview-sun-occluders" {...renderExclude('helper')}>
      <mesh {...shadow} geometry={roof} position={[0, room.ceilingHeight, 0]} />
      {wallGeos.map(({ index, outer }) => <mesh key={'wall-' + index} geometry={outer} {...shadow} />)}
      {frames.map(({ id, geometry }) => <mesh key={'frame-' + id} geometry={geometry} {...shadow} />)}
    </group>
  );
}
