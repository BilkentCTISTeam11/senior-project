import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Box3, type BufferAttribute, Group, type Mesh, type MeshBasicMaterial, type Ray } from 'three';
import { carcassLayout, closedStorageFilter, EDGE_BAND_SLOTS, hingeLimits, limitHinges, partAtFace, placedItemRotationY, storageMotion, type MaterialSlot, type FittedOpeningSize, type HingeLimit, type RecessCutout } from '@keyif/scene-engine';
import { type PlacedItem } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { resolveOpeningProduct } from '../openings';
import { isEntryOpen, useStorageView } from '../storageView.store';
import { installShelfExposure } from '../storageShelfExposure';
import { type ConfiguredModulePlan } from './ConfiguredItemMesh';
import { useInRunPickBox } from './configuredPickBox';
import { shelfGuestUnderRay } from './shelfGuestRay';
import { colorLuminance, createCabinetMaterial, useCabinetEnvIntensity, useCabinetEnvironment } from './cabinetMaterials';
import { applyInteriorLift, createLedMaterial, setInteriorLift, setLiftShell } from './storageInteriorLight';
import { builtInLedOn, setLedOn } from './ledLook';
import { applyLedGlow, ledGlowCells, setLedGlow, setLedGlowStrength } from './ledGlow';
import { useLampGlowShown } from './lampGlowGate';
import { requestLampShadowRefresh } from './lampShadows';
import { useRecessMasks } from './useRecessMasks';
import { prefersReducedMotion, StorageAnimator, targetsOf } from './storageAnimation';
import { reservedShelfCells, reservedShelfKey, StorageFill } from './storageFillState';
import { requestFillCap, StorageFillLayer } from './StorageFillLayer';
import { applyPose, buildClosed, buildOpen, groupAtHit, slotOfVariant, variantsUsed, type StorageBuild, type VariantMaterials } from './storageMeshes';
import { storagePerf, textureBytesOf } from './storagePerf';

/** A tap that moved more than this (px) was a drag, not a tap. */
const TAP_SLOP_PX = 6;

const optionString = (value: unknown) => (typeof value === 'string' ? value : undefined);

/**
 * CV3-09 §7.3/§7.4 — a storage module: closed = one merged mesh per material variant (interior behind opaque fronts culled);
 * open = a static mesh plus one group per motion group, only while any group is open or still moving. The item is one selectable
 * object in both. Open and close animate (`storageAnimation`), with progress in refs: the one `useFrame` returns at once when every
 * group is at its target, so an idle open item costs nothing. Tapping a front of the already selected item toggles its group.
 * Lives inside the item's Draggable group, so fade, outline, hover and drag work as for any item.
 */
export function StorageItemMesh({ item, plan, cutouts, fallback }: { item: PlacedItem; plan: ConfiguredModulePlan; cutouts: readonly RecessCutout[]; fallback: ReactNode }) {
  // CV3-09s §3.7: the host pick learns which shelf cells the open fronts expose (once, idempotent).
  useEffect(installShelfExposure, []);
  const { geometryKey, finishKey, input } = plan;
  const invalidate = useThree((s) => s.invalidate);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  const environment = useCabinetEnvironment();
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  const layout = useMemo(() => {
    const l = carcassLayout(plan.input);
    return l.issues.length || !l.parts.length ? null : l;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `geometryKey` names every input the layout reads
  }, [geometryKey]);
  const motion = useMemo(() => (layout ? storageMotion(layout, input.interior) : []), [layout, input.interior]);
  // A hinge at a wall or a door/window casing opens less (at a wall about a pivot moved inward). Computed from the stored pose; the
  // string keeps the open build until the limits themselves change.
  const room = useEditorStore((s) => s.room);
  const openingChoices = useEditorStore((s) => s.scene?.openings);
  const products = useEditorStore((s) => s.products);
  const limitsKey = useMemo(() => {
    if (!layout || !room) return '[]';
    const fitted = new Map<string, FittedOpeningSize>();
    for (const o of room.openings) {
      const product = resolveOpeningProduct({ openings: openingChoices ?? [] }, o, products)?.product;
      if (product) fitted.set(o.id, { width: product.width, depth: product.depth, ...(product.opening?.operation === 'SLIDING' ? { slideDepth: product.opening.slideDepth ?? 0 } : {}) });
    }
    const pose = { position: item.position, rotationY: placedItemRotationY(item, room.floorPolygon) };
    return JSON.stringify(hingeLimits(motion, layout.parts, pose, room, fitted));
  }, [layout, motion, item, room, openingChoices, products]);
  // The groups as drawn (same keys as `motion`, which the view store and the animator read).
  const posed = useMemo(() => limitHinges(motion, JSON.parse(limitsKey) as HingeLimit[]), [motion, limitsKey]);
  const entry = useStorageView((s) => s.open[item.id]);
  const wantOpen = isEntryOpen(entry);

  // The view store learns the groups from here (toolbar, actions); the item's entry is dropped when the item goes (I2).
  useEffect(() => {
    useStorageView.getState().register(item.id, motion);
  }, [item.id, motion]);
  // I2: the entry goes with the item, not with the mesh: a transient null plan (a refused preview, a template swap in flight) unmounts
  // this component while the item still exists, and an open item stays open when its mesh comes back.
  useEffect(
    () => () => {
      const scene = useEditorStore.getState().scene;
      if (!scene?.items.some((i) => i.id === item.id)) useStorageView.getState().forget(item.id);
    },
    [item.id],
  );

  // A rebuilt item (resize, remount) starts at its targets: an open module stays open without replaying the swing.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- rebuilt with the motion groups only; targets are applied by the effect below
  const animator = useMemo(() => new StorageAnimator(motion, targetsOf(motion, useStorageView.getState().open[item.id])), [motion]);
  const poses = useRef<Record<string, number>>({});

  // Materials: one per variant the parts use; owned here, released on change and on unmount (shared maps never).
  const used = useMemo(() => (layout ? variantsUsed(layout.parts) : []), [layout]);
  const materials = useMemo<VariantMaterials>(() => {
    const out: VariantMaterials = {};
    for (const variant of used) {
      if (variant === 'led') {
        out.led = createLedMaterial();
        continue;
      }
      const look = variant === 'inset' ? plan.extraLooks?.inset : variant === 'mirror' ? plan.extraLooks?.mirror : plan.looks[variant as MaterialSlot];
      if (look) out[variant] = createCabinetMaterial(look, environment, variant === 'carcass', EDGE_BAND_SLOTS.includes(slotOfVariant(variant)));
    }
    // The strips' soft light on the carcass around them (open and glass zones show it while closed too).
    if (out.carcass && used.includes('led')) applyLedGlow(out.carcass);
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `finishKey` names every input the materials read
  }, [finishKey, used, environment]);
  useCabinetEnvIntensity(materials);
  useEffect(() => () => Object.values(materials).forEach((m) => m.dispose()), [materials]);
  // CV3-10-2: the "Gizli LED" switch darkens the strip (a uniform; on = the 09r-6 look unchanged).
  const ledSwitchOn = useEditorStore((s) => builtInLedOn(s.scene?.lighting));
  // S7-07d: the LED glow (strip, carcass glow, the lift's LED raise) shows only while a bake is applied; the strip's switch intensity is
  // recorded ungated (`setLedOn`), so the bake and Render still see an on strip as an emitter.
  const glowShown = useLampGlowShown();
  useLayoutEffect(() => {
    if (materials.led) setLedOn(materials.led, ledSwitchOn, glowShown);
  }, [materials, ledSwitchOn, glowShown]);
  // CV3-09r-6: the open representation's carcass glows softly with its own colour (stronger with the LED option); a material of its own,
  // so the closed representation keeps the plain one. Built lazily: only once the item has been opened (a never-opened item pays nothing).
  const led = input.interior?.led === true && ledSwitchOn && glowShown;
  const showOpen = layout !== null && (wantOpen || !animator.closed);
  const [liftWanted, setLiftWanted] = useState(false);
  if (showOpen && !liftWanted) setLiftWanted(true);
  const liftedCarcass = useMemo(() => {
    const look = plan.looks.carcass;
    if (!liftWanted || !look || !used.includes('carcass')) return null;
    // The LED raise is set by the layout effect below (S7-07d D3: a switch or a bake gate flip never rebuilds the material).
    const lifted = applyInteriorLift(createCabinetMaterial(look, environment, true, EDGE_BAND_SLOTS.includes('carcass')), colorLuminance(look.def.color), false);
    return used.includes('led') ? applyLedGlow(lifted) : lifted;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `finishKey` names every input the materials read
  }, [finishKey, used, environment, liftWanted]);
  const carcassLuminance = plan.looks.carcass ? colorLuminance(plan.looks.carcass.def.color) : 0;
  useLayoutEffect(() => {
    if (!liftedCarcass) return;
    setInteriorLift(liftedCarcass, carcassLuminance, led);
    invalidate();
  }, [liftedCarcass, carcassLuminance, led, invalidate]);
  const lifted = useMemo(() => ({ carcass: liftedCarcass ?? undefined }), [liftedCarcass]);
  useCabinetEnvIntensity(lifted);
  useEffect(() => () => liftedCarcass?.dispose(), [liftedCarcass]);
  const openMaterials = useMemo<VariantMaterials>(() => (liftedCarcass ? { ...materials, carcass: liftedCarcass } : materials), [materials, liftedCarcass]);

  const glowCells = useMemo(() => (layout ? ledGlowCells(layout.parts) : []), [layout]);
  useLayoutEffect(() => {
    for (const m of [materials.carcass, liftedCarcass]) if (m) setLedGlow(m, glowCells, false);
  }, [materials, liftedCarcass, glowCells]);
  // The switch AND the S7-07d gate: one uniform (declared after the cells, so a cell change is followed by its strength in the same commit).
  useLayoutEffect(() => {
    for (const m of [materials.carcass, liftedCarcass]) if (m) setLedGlowStrength(m, ledSwitchOn && glowShown);
    invalidate();
  }, [materials, liftedCarcass, glowCells, ledSwitchOn, glowShown, invalidate]);

  // The representation: the open one is built while any group is open or still moving (read from the animator, so the closing
  // swing finishes before the swap back; the frame loop re-renders once when it has; `showOpen` is above, with the lift).
  const closedBuild = useMemo<StorageBuild | null>(() => {
    if (!layout || !input.interior) return null;
    const behindPanels = input.moduleType === 'STORAGE_SLIDING' && input.options.panelMix !== 'alt-glass';
    return buildClosed(layout.parts, closedStorageFilter(input.interior, behindPanels), materials, item.id);
  }, [layout, input.interior, input.moduleType, input.options.panelMix, materials, item.id]);
  const openBuild = useMemo<StorageBuild | null>(() => (layout && showOpen ? buildOpen(layout.parts, posed, openMaterials, item.id) : null), [layout, showOpen, posed, openMaterials, item.id]);
  useEffect(() => () => closedBuild?.geometries.forEach((g) => g.dispose()), [closedBuild]);
  useEffect(() => () => openBuild?.geometries.forEach((g) => g.dispose()), [openBuild]);
  // The lift lights the inside only: the static carcass box bounds the outward faces that stay unlit.
  useLayoutEffect(() => {
    if (!openBuild || !liftedCarcass) return;
    const shell = openBuild.root.children.find((c) => c.name === 'cabinet-carcass') as Mesh | undefined;
    if (shell) setLiftShell(liftedCarcass, new Box3().setFromBufferAttribute(shell.geometry.getAttribute('position') as BufferAttribute));
  }, [openBuild, liftedCarcass]);
  const active = showOpen && openBuild ? openBuild : closedBuild;
  useEffect(() => {
    requestLampShadowRefresh();
  }, [active]);

  // The fill: persists across the swap; rebuilt with the geometry or the decor option.
  const decor = input.options.decor === 'none' ? 'none' : 'auto';
  const glassTint = optionString(input.options.glassTint);
  // CV3-09s §3.6: the cells holding a shelf guest stay empty; a string selector, so only a guest entering or leaving a cell rebuilds.
  const reservedKey = useEditorStore((s) => (s.scene ? reservedShelfKey(s.scene.items, item.id) : ''));
  const fill = useMemo(() => {
    if (!layout || !input.interior) return null;
    const behindPanels = input.moduleType === 'STORAGE_SLIDING' && input.options.panelMix !== 'alt-glass';
    return new StorageFill({ parts: layout.parts, interior: input.interior, groups: motion, seed: item.id, decor, behindPanels, glassTint, environment, reserved: reservedShelfCells(reservedKey) });
  }, [layout, input.interior, input.moduleType, input.options.panelMix, motion, item.id, decor, glassTint, environment, reservedKey]);
  useEffect(() => () => fill?.dispose(), [fill]);
  const fillMaterials = useMemo(() => fill?.materialRecord() ?? {}, [fill]);
  useCabinetEnvIntensity(fillMaterials);
  useLayoutEffect(() => {
    if (!fill) return;
    fill.update(animator.step(performance.now()));
    requestFillCap();
  }, [fill, animator]);

  // Poses of a freshly built open representation (its groups start at rest).
  useLayoutEffect(() => {
    if (!openBuild) return;
    const values = animator.step(performance.now());
    for (const g of posed) {
      const holder = openBuild.groups.get(g.key);
      if (holder) applyPose(holder, g, values[g.key] ?? 0);
    }
  }, [openBuild, animator, posed]);

  const openRef = useRef<StorageBuild | null>(null);
  const fillRef = useRef<StorageFill | null>(null);
  useLayoutEffect(() => {
    openRef.current = openBuild;
    fillRef.current = fill;
  }, [openBuild, fill]);

  // A new target: start (or redirect) the transition from where it is; reduced motion is read now, live.
  useEffect(() => {
    animator.setTargets(targetsOf(motion, entry), performance.now(), prefersReducedMotion());
    // Reduced motion (or a no-op change) lands at once and leaves the frame loop idle: write that pose here.
    if (animator.idle) {
      const values = animator.step(performance.now());
      const build = openRef.current;
      if (build) for (const g of posed) applyPose(build.groups.get(g.key)!, g, values[g.key] ?? 0);
      fillRef.current?.update(values);
    }
    invalidate();
  }, [animator, motion, posed, entry, invalidate]);

  useEffect(() => {
    storagePerf.attach(() => ({ calls: gl.info.render.calls, triangles: gl.info.render.triangles, textureBytes: textureBytesOf(scene) }));
  }, [gl, scene]);

  useFrame((_, delta) => {
    if (animator.idle) {
      // At rest: the closed representation comes back once the last group has settled shut (one render).
      if (openBuild && animator.closed && !isEntryOpen(useStorageView.getState().open[item.id])) rerender();
      return;
    }
    const values = animator.step(performance.now());
    poses.current = values;
    if (openBuild) for (const g of posed) applyPose(openBuild.groups.get(g.key)!, g, values[g.key] ?? 0);
    if (fill) {
      const before = fill.wanted;
      fill.update(values);
      if (fill.wanted !== before) requestFillCap();
    }
    storagePerf.frame(delta * 1000);
    invalidate();
    if (animator.idle && animator.closed) rerender();
  });

  // Recess masks and the in-run pick stand-in follow the representation on screen.
  useRecessMasks(active?.root ?? null, cutouts);
  const idleRoot = useMemo(() => new Group(), []);
  const yieldToGuests = useMemo(() => (ray: Ray) => shelfGuestUnderRay(item.id, ray), [item.id]);
  const pickBox = useInRunPickBox(active?.root ?? idleRoot, input, cutouts, yieldToGuests);
  useEffect(
    () => () => {
      pickBox?.geometry.dispose();
      (pickBox?.material as MeshBasicMaterial | undefined)?.dispose();
    },
    [pickBox],
  );

  // Tap on a front of the item that was already selected when the pointer went down toggles that group; the first tap on an
  // unselected item only selects it, and a drag still moves the module.
  // The press is read on the canvas element in the capture phase, not from an R3F `onPointerDown`: a finger lands on the item's
  // enlarged touch hit box first, which takes the press (and stops it) before this group sees it.
  const wasSelected = useRef(false);
  useEffect(() => {
    const dom = gl.domElement;
    const down = () => {
      wasSelected.current = useEditorStore.getState().selectedId === item.id;
    };
    dom.addEventListener('pointerdown', down, true);
    return () => dom.removeEventListener('pointerdown', down, true);
  }, [gl, item.id]);
  const onClick = (event: ThreeEvent<MouseEvent>) => {
    // R3F calls this once per intersection, nearest first: the in-run pick box (the module's envelope, flush with the fronts)
    // names no part, so it must not use up the tap; the front behind it comes next.
    if (event.object.userData.pickBox) return;
    const armed = wasSelected.current;
    wasSelected.current = false;
    if (!armed || event.delta > TAP_SLOP_PX) return;
    const s = useEditorStore.getState();
    if (s.selectedId !== item.id || s.dragging) return;
    const group = groupAtHit(event.object, event.faceIndex, partAtFace);
    if (group) useStorageView.getState().toggleGroup(item.id, group);
  };

  if (!active) return <>{fallback}</>;
  return (
    <group name="storage-item" onClick={onClick}>
      <primitive object={active.root} />
      {fill && <StorageFillLayer fill={fill} />}
    </group>
  );
}
