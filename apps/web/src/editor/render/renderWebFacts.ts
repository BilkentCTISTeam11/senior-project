import type { CeilingExposure, RenderWebFacts } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { getOpeningGlass, type OpeningGlass } from '../three/glazedOpenings';
import { useSkylightStatus } from '../three/skylight/skylightStatus';
import { windowFillFacts } from '../three/windowFillFacts';

/**
 * LV-8i-1b: the web-only inputs of the render inventory (`RenderWebFacts`, engine side), gathered by the SAME function the live window
 * fills use (`windowFillFacts`), so live and render agree on which openings are glazed, open or curtained. The two skylight gates are
 * `Lights.tsx`'s own (`ceilingExposure`, `skylightCutFailed`).
 */
export interface RenderWebFactsInput {
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  glass: ReadonlyMap<string, OpeningGlass>;
  openDoors: Readonly<Record<string, true | undefined>>;
  draftOpeningId: string | null;
  ceilingExposure: CeilingExposure | null;
  skylightCutFailed: boolean;
}

export function renderWebFacts(input: RenderWebFactsInput): RenderWebFacts {
  const facts = windowFillFacts(input.room, input.scene, input.products, { glass: input.glass, openDoors: input.openDoors, draftOpeningId: input.draftOpeningId });
  return {
    fittedOpeningIds: facts.fittedOpeningIds,
    glazedOpenings: facts.glazedOpenings,
    openGlazedOpenings: facts.openGlazedOpenings,
    openDoors: facts.openDoors,
    curtains: facts.curtains,
    curtainRoles: facts.curtainRoles,
    ceilingExposure: input.ceilingExposure,
    skylightCutFailed: input.skylightCutFailed,
  };
}

/** LV-8i: the facts of the editor as it is now (store, loaded-model reports, skylight status). The scene/room are the ones the view draws. */
export function currentRenderWebFacts(room: RoomDocument, scene: SceneDocument, products: Record<string, EditorProduct>): RenderWebFacts {
  const state = useEditorStore.getState();
  return renderWebFacts({
    room,
    scene,
    products,
    glass: getOpeningGlass(),
    openDoors: state.openDoors,
    draftOpeningId: state.draftOpeningId,
    ceilingExposure: state.ceilingExposure,
    skylightCutFailed: useSkylightStatus.getState().cutFailed,
  });
}
