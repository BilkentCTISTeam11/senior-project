import { useFrame, useThree } from '@react-three/fiber';
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { AmbientLight, Group, PointLight, SpotLight } from 'three';
import type { DeviceTier, RenderLight } from '@keyif/scene-engine';
import { useBakeStore } from '../bake/bake.store';
import { useEditorStore } from '../editor.store';
import { renderExclude } from '../render/renderTags';
import { onLampShadowRefresh } from './lampShadows';
import { PREVIEW_BUDGET, previewPlan, type PreviewSample } from './previewLights';

/** The light pool and shadow targets live for the viewport's lifetime, independent of slider changes. */
export function createPreviewRig(tier: DeviceTier) {
  const budget = PREVIEW_BUDGET[tier];
  const root = new Group();
  root.name = 'lighting-preview';
  root.userData = renderExclude('helper').userData;
  const ambient = new AmbientLight(0x000000, 1);
  root.add(ambient);
  const point = Array.from({ length: budget.point }, () => new PointLight(0xffffff, 0, 0, 2));
  const spot = Array.from({ length: budget.spot }, () => new SpotLight(0xffffff, 0, 0, 1, 0.25, 2));
  const all = [...point, ...spot];
  for (const light of all) {
    light.name = 'preview-' + light.type;
    // Limit the cost of each cube. The maps are reused while only the camera changes.
    light.castShadow = false;
    light.shadow.autoUpdate = false;
    light.shadow.mapSize.setScalar(light instanceof SpotLight ? (tier === 'desktop' ? 512 : 256) : budget.shadowSize);
    light.shadow.camera.near = 0.035;
    light.shadow.camera.far = 24;
    light.shadow.camera.updateProjectionMatrix();
    light.shadow.normalBias = 0.012;
    light.shadow.bias = -0.00025;
    light.shadow.radius = 2;
    root.add(light);
    if (light instanceof SpotLight) root.add(light.target);
  }
  const casters = new Set<PointLight | SpotLight>([spot[0]!, ...point.slice(0, budget.cubeShadows)]);
  function sync(plan: ReturnType<typeof previewPlan>, refresh = true) {
    ambient.color.copy(plan.fill);
    const assign = (light: PointLight | SpotLight, sample?: PreviewSample) => {
      // An inactive slot has no allocated comparison texture. A PCF shadow sampler must
      // never point at Three's ordinary fallback texture, which invalidates the whole draw.
      const wasCasting = light.castShadow;
      // Once the comparison map exists, keep that shader variant when dimming to zero. A dormant
      // slot has no energy and never requests another depth pass until reactivated.
      light.castShadow = casters.has(light) && (!!sample || light.shadow.map !== null);
      light.intensity = sample ? sample.candela * plan.gain : 0;
      light.userData.fixture = sample?.id;
      if (light instanceof PointLight) light.shadow.camera.userData.previewFixture = sample?.id;
      // Inactive slots stay in the shader with zero energy, never at the camera singularity.
      if (!sample) {
        light.shadow.needsUpdate = false;
        light.position.set(0, -10, 0);
        return;
      }
      const moved = !light.position.toArray().every((value, i) => value === sample.position[i]);
      light.position.set(...sample.position);
      light.color.copy(sample.colour);
      let aimChanged = false;
      if (light instanceof SpotLight && sample.direction) {
        const angle = Math.min(Math.PI / 2 - 1e-3, sample.beam * Math.PI / 360);
        aimChanged = light.angle !== angle || sample.direction.some((v, i) =>
          v + sample.position[i]! !== light.target.position.getComponent(i));
        light.angle = angle;
        light.penumbra = sample.penumbra;
        light.target.position.set(...sample.direction).add(light.position);
        light.target.updateMatrixWorld();
      }
      if (light.castShadow && (refresh || moved || !wasCasting || aimChanged)) light.shadow.needsUpdate = true;
    };
    point.forEach((light, i) => assign(light, plan.point[i]));
    spot.forEach((light, i) => assign(light, plan.spot[i]));
  }
  return { root, sync, setVisible(visible: boolean) { root.visible = visible; }, dispose: () => all.forEach((light) => light.dispose()) };
}

export function PreviewRig({ inventory, tier, area, night }: {
  inventory: readonly RenderLight[]; tier: DeviceTier; area: number; night: boolean;
}) {
  const rig = useMemo(() => createPreviewRig(tier), [tier]);
  const scene = useThree((s) => s.scene);
  const invalidate = useThree((s) => s.invalidate);
  const solo = useBakeStore((s) => s.soloId);
  const dirty = useRef(true);
  const shadows = useRef(true);
  useEffect(() => useEditorStore.subscribe((s, prev) => {
    if (s.room !== prev.room || s.aiPreview !== prev.aiPreview || s.scene?.items !== prev.scene?.items || s.products !== prev.products ||
      s.openDoors !== prev.openDoors || s.scene?.designZones !== prev.scene?.designZones || s.dragging !== prev.dragging) {
      shadows.current = true;
      dirty.current = true;
      invalidate();
    }
  }), [invalidate]);
  useLayoutEffect(() => {
    dirty.current = true;
    invalidate();
  }, [inventory, area, night, rig, solo, invalidate]);
  useEffect(() => onLampShadowRefresh(() => {
    shadows.current = true;
    dirty.current = true;
    invalidate();
  }), [invalidate]);
  useEffect(() => () => rig.dispose(), [rig]);
  useFrame(() => {
    // A texture load can bind a bake in between a React commit and this frame.
    const visible = !useBakeStore.getState().lightmapApplied;
    rig.setVisible(visible);
    if (!visible) return;
    const moving = useEditorStore.getState().dragging;
    if (!dirty.current && !moving) return;
    dirty.current = false;
    rig.sync(previewPlan(inventory, tier, area, night, (id) => scene.getObjectByName('placed-item-' + id), solo), shadows.current || !!moving);
    shadows.current = false;
  });
  return <primitive object={rig.root} dispose={null} />;
}
