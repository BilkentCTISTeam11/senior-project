import { describe, expect, it, vi } from 'vitest';
import {
  BoxGeometry,
  DataTexture,
  Group,
  Mesh,
  MeshStandardMaterial,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  UnsignedByteType,
} from 'three';
import { renderLighting } from '@keyif/scene-engine';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import { buildRenderScene } from '../render/buildRenderScene';
import { SELECTION_EMISSIVE_HEX } from '../render/renderMaterials';
import { renderExclude, renderKeep } from '../render/renderTags';
import type { DesignBakeRecord } from './bake.api';
import { createBakeBinding, type LoadedBakeTextures } from './applyBakedLightmaps';
import { collectBakeReceivers } from './bakeReceivers';

function makeTex(r: number, g: number, b: number): DataTexture {
  const tex = new DataTexture(new Uint8Array([r, g, b, 255]), 1, 1, RGBAFormat, UnsignedByteType);
  tex.flipY = false;
  tex.channel = 1;
  return tex;
}

function makeRoom(): RoomDocument {
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    ceilingHeight: 2.7,
    openings: [],
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
    floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
  };
}

function makeSceneDoc(): SceneDocument {
  return {
    schemaVersion: 1,
    roomId: 'r1',
    floor: { key: 'oak-warm' },
    defaultWall: { key: 'white-warm' },
    walls: [],
    openings: [],
    lighting: {
      preset: 'DAYLIGHT',
      fixtureItemId: null,
      exterior: { azimuth: 140, elevation: 45, intensity: 1, mode: 'SUN' },
      fixtures: [],
    },
    items: [],
  };
}

describe('S7-05 bakeReceivers & applyBakedLightmaps', () => {
  it('produces exact key parity between live scene and buildRenderScene(bakeMode: true) output (Architect B1)', () => {
    const live = new Scene();

    // Excluded helper subtree (e.g. SunHandle / FixtureHalos)
    const excludedGroup = new Group();
    excludedGroup.userData = { ...renderExclude('helper').userData };
    excludedGroup.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    live.add(excludedGroup);

    // Invisible subtree (not renderKeep)
    const hiddenGroup = new Group();
    hiddenGroup.visible = false;
    hiddenGroup.add(new Mesh(new BoxGeometry(1, 1, 1), new MeshStandardMaterial()));
    live.add(hiddenGroup);

    // Faded wall marked renderKeep (visible=false, transparent=true, opacity=0.1, resting opacity=1)
    const fadedWallMat = new MeshStandardMaterial({ color: 0xeeeeee, transparent: true, opacity: 0.1 });
    fadedWallMat.userData = { renderRest: { opacity: 1 } };
    const keptWall = new Mesh(new BoxGeometry(4, 2.7, 0.2), fadedWallMat);
    keptWall.name = 'wall-0';
    keptWall.visible = false;
    keptWall.userData = { ...renderKeep().userData };
    live.add(keptWall);

    // Selected opaque floor (has SELECTION_EMISSIVE_HEX — must still be included as a receiver!)
    const selectedFloorMat = new MeshStandardMaterial({
      color: 0xbb9977,
      emissive: SELECTION_EMISSIVE_HEX,
      emissiveIntensity: 0.5,
    });
    const floor = new Mesh(new BoxGeometry(4, 0.1, 3), selectedFloorMat);
    floor.name = 'floor';
    live.add(floor);

    // Material named glass on a generic mesh name (must be excluded on both)
    const glassMat = new MeshStandardMaterial({ color: 0xffffff });
    glassMat.name = 'ClearGlass';
    const glassByMat = new Mesh(new BoxGeometry(1, 1, 0.02), glassMat);
    glassByMat.name = 'pane-1';
    live.add(glassByMat);

    // ledWash (raster stand-in)
    const ledWash = new Mesh(new BoxGeometry(1, 0.1, 0.1), new MeshStandardMaterial());
    ledWash.userData.ledWash = true;
    live.add(ledWash);

    // Behind-wall positive polygonOffset mesh
    const behindWall = new Mesh(
      new BoxGeometry(1, 1, 0.1),
      new MeshStandardMaterial({ polygonOffset: true, polygonOffsetFactor: 2 }),
    );
    live.add(behindWall);

    // Glass-named mesh & Glow mesh (excluded on both)
    const glass = new Mesh(new BoxGeometry(1, 1, 0.02), new MeshStandardMaterial());
    glass.name = 'WindowGlass';
    live.add(glass);

    const glow = new Mesh(new BoxGeometry(0.1, 0.1, 0.1), new MeshStandardMaterial());
    glow.name = 'Glow';
    live.add(glow);

    // Placed item with opaque body + glass door
    const itemGroup = new Group();
    itemGroup.name = 'placed-item-sofa-1';
    itemGroup.add(new Mesh(new BoxGeometry(2, 0.8, 0.9), new MeshStandardMaterial({ color: 0x888888 })));
    const itemGlass = new Mesh(new BoxGeometry(0.5, 0.5, 0.02), new MeshStandardMaterial());
    itemGlass.name = 'GlassTop';
    itemGroup.add(itemGlass);
    live.add(itemGroup);

    const room = makeRoom();
    const doc = makeSceneDoc();
    const lighting = renderLighting({ room, scene: doc, fixtures: new Map() });
    const built = buildRenderScene(live, {
      camera: new OrthographicCamera(-5, 5, 5, -5, 0.1, 100),
      room,
      lighting,
      bakeMode: true,
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;

    const liveRec = collectBakeReceivers(live);
    const builtRec = collectBakeReceivers(built.scene);

    expect(liveRec.shellMeshes.map((e) => e.key)).toEqual(builtRec.shellMeshes.map((e) => e.key));
    expect(liveRec.itemMeshes.map((e) => e.key)).toEqual(builtRec.itemMeshes.map((e) => e.key));
    expect(liveRec.shellMeshes.map((e) => e.key)).toEqual(['shell:wall-0:0', 'shell:floor:1']);
    expect(liveRec.itemMeshes.map((e) => e.key)).toEqual(['item:sofa-1:mesh:0']);

    built.dispose();
  });

  it('binds lightmaps idempotently across async GLB sync(), swaps Day/Night in place, and restores cleanly (Architect B2)', () => {
    const scene = new Scene();
    const origFloorGeom = new BoxGeometry(4, 0.1, 3);
    const floorMat = new MeshStandardMaterial({ color: 0xdddddd });
    const floor = new Mesh(origFloorGeom, floorMat);
    floor.name = 'floor';
    scene.add(floor);

    const textures: LoadedBakeTextures = {
      dayShell: makeTex(255, 240, 220),
      nightShell: makeTex(80, 70, 50),
      dayItems: makeTex(220, 220, 220),
      nightItems: makeTex(60, 50, 40),
    };

    const bake: DesignBakeRecord = {
      id: 'b1',
      designId: 'd1',
      designVersion: 1,
      sceneSignature: 'a'.repeat(64),
      resolution: 1024,
      itemResolution: 512,
      manifest: {
        version: 1,
        day: { shellExposure: 2.5, itemsExposure: 1.8 },
        night: { shellExposure: 1.4, itemsExposure: 1.1 },
        shellCharts: [{ key: 'shell:floor:0', u0: 0, v0: 0, u1: 1, v1: 1 }],
        itemCharts: [{ key: 'item:chair-1:mesh:0', u0: 0, v0: 0, u1: 1, v1: 1 }],
        samplesPerTexel: 32,
        durationMs: 1000,
        nightHasLitFixtures: true,
      },
      dayShellUrl: 'https://r2.test/day-shell.webp',
      nightShellUrl: 'https://r2.test/night-shell.webp',
      dayItemsUrl: 'https://r2.test/day-items.webp',
      nightItemsUrl: 'https://r2.test/night-items.webp',
      totalBytes: 4096,
      createdAt: '2026-12-08T00:00:00.000Z',
    };

    const handle = createBakeBinding(bake, textures, 'day');
    expect(handle.sync(scene)).toBe(1);
    expect(handle.boundCount).toBe(1);

    // Original shared geometry untouched; cloned geometry has uv1
    expect(origFloorGeom.getAttribute('uv1')).toBeUndefined();
    expect(floor.geometry).not.toBe(origFloorGeom);
    expect(floor.geometry.getAttribute('uv1')).toBeDefined();
    expect(floorMat.lightMap).toBe(textures.dayShell);
    expect(floorMat.lightMapIntensity).toBe(2.5);

    const floorClonedGeom = floor.geometry;
    const disposeSpy = vi.spyOn(floorClonedGeom, 'dispose');

    // Simulate async GLB mount arriving later
    const chairGroup = new Group();
    chairGroup.name = 'placed-item-chair-1';
    const origChairGeom = new BoxGeometry(0.6, 0.9, 0.6);
    const chairMat = new MeshStandardMaterial({ color: 0x999999 });
    const chair = new Mesh(origChairGeom, chairMat);
    chairGroup.add(chair);
    scene.add(chairGroup);

    // Re-sync binds ONLY the new chair (does NOT re-clone floor!)
    expect(handle.sync(scene)).toBe(1);
    expect(handle.boundCount).toBe(2);
    expect(floor.geometry).toBe(floorClonedGeom);
    expect(chairMat.lightMap).toBe(textures.dayItems);
    expect(chairMat.lightMapIntensity).toBe(1.8);

    // Instant Day -> Night swap
    handle.setMode('night');
    expect(floorMat.lightMap).toBe(textures.nightShell);
    expect(floorMat.lightMapIntensity).toBe(1.4);
    expect(chairMat.lightMap).toBe(textures.nightItems);
    expect(chairMat.lightMapIntensity).toBe(1.1);

    // buildRenderScene strips lightMap so WebGPU path-tracer is never double-lit (Architect B5)
    const room = makeRoom();
    const doc = makeSceneDoc();
    const built = buildRenderScene(scene, {
      camera: new OrthographicCamera(-5, 5, 5, -5, 0.1, 100),
      room,
      lighting: renderLighting({ room, scene: doc, fixtures: new Map() }),
      bakeMode: true,
    });
    expect(built.ok).toBe(true);
    if (built.ok) {
      let builtFloorMat: MeshStandardMaterial | null = null;
      built.scene.traverse((o) => {
        if ((o as Mesh).isMesh && o.name === 'floor') builtFloorMat = (o as Mesh).material as MeshStandardMaterial;
      });
      expect(builtFloorMat).not.toBeNull();
      expect((builtFloorMat as unknown as MeshStandardMaterial).lightMap).toBeNull();
      built.dispose();
    }

    // Restore cleanly reverts geometry & materials and disposes cloned geometries
    handle.restore();
    expect(handle.boundCount).toBe(0);
    expect(floor.geometry).toBe(origFloorGeom);
    expect(chair.geometry).toBe(origChairGeom);
    expect(floorMat.lightMap).toBeNull();
    expect(floorMat.lightMapIntensity).toBe(1);
    expect(chairMat.lightMap).toBeNull();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    textures.dayShell.dispose();
    textures.nightShell.dispose();
    textures.dayItems?.dispose();
    textures.nightItems?.dispose();
  });

  it('restores shared MeshStandardMaterial across multiple meshes cleanly to null without leaking disposed textures', () => {
    const scene = new Scene();
    const sharedWallMat = new MeshStandardMaterial({ color: 0xeeeeee });
    const wall0 = new Mesh(new BoxGeometry(4, 2.7, 0.2), sharedWallMat);
    wall0.name = 'wall-0';
    const wall1 = new Mesh(new BoxGeometry(3, 2.7, 0.2), sharedWallMat);
    wall1.name = 'wall-1';
    scene.add(wall0, wall1);

    const textures: LoadedBakeTextures = {
      dayShell: makeTex(255, 240, 220),
      nightShell: makeTex(80, 70, 50),
      dayItems: null,
      nightItems: null,
    };
    const bake: DesignBakeRecord = {
      id: 'b-shared',
      designId: 'd1',
      designVersion: 1,
      sceneSignature: 'b'.repeat(64),
      resolution: 1024,
      itemResolution: 0,
      manifest: {
        version: 1,
        day: { shellExposure: 2.2, itemsExposure: 1 },
        night: { shellExposure: 1.3, itemsExposure: 1 },
        shellCharts: [
          { key: 'shell:wall-0:0', u0: 0, v0: 0, u1: 0.5, v1: 1 },
          { key: 'shell:wall-1:1', u0: 0.5, v0: 0, u1: 1, v1: 1 },
        ],
        itemCharts: [],
        samplesPerTexel: 32,
        durationMs: 500,
        nightHasLitFixtures: true,
      },
      dayShellUrl: 'https://r2.test/day.webp',
      nightShellUrl: 'https://r2.test/night.webp',
      dayItemsUrl: null,
      nightItemsUrl: null,
      totalBytes: 1024,
      createdAt: '2026-12-08T00:00:00.000Z',
    };

    const handle = createBakeBinding(bake, textures, 'day');
    expect(handle.sync(scene)).toBe(2);
    expect(sharedWallMat.lightMap).toBe(textures.dayShell);
    expect(sharedWallMat.lightMapIntensity).toBe(2.2);

    handle.restore();
    expect(sharedWallMat.lightMap).toBeNull();
    expect(sharedWallMat.lightMapIntensity).toBe(1);

    textures.dayShell.dispose();
    textures.nightShell.dispose();
  });
});
