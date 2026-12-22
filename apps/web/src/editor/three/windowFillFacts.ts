import {
  curtainLayerRole,
  type CurtainLayerRole,
  effectiveProduct,
  geometricSize,
  isCurtain,
  openGlazedShare,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type EditorProduct } from '../editor.api';
import { fittedOpeningIds, resolveOpeningProduct } from '../openings';
import { glassShare, type OpeningGlass } from './glazedOpenings';
import { doorIsOpen, slideSpecOf } from './slidingProduct';

/**
 * The web-only inputs of the window fills (`windowFillLights`), gathered in ONE place for the render hand-over
 * (`renderWebFacts`, LV-8i). S1-03a removed the live view's window fills; the render's daylight still uses these facts. Pure.
 *
 * - `fittedOpeningIds`: fitted openings whose model has LOADED (a report in `glass`); the draft opening is left out by `fittedOpeningIds`.
 * - `glazedOpenings` / `openGlazedOpenings`: glass share of a fitted door, shut / (sliding) open.
 * - `openDoors`: doors open NOW (a slide door counts only with a side set, whatever a stale flag says).
 * - `curtains` / `curtainRoles`: curtain item id to width / layer role (CV2-21 R4).
 */
export interface WindowFillFacts {
  fittedOpeningIds: ReadonlySet<string>;
  glazedOpenings: Map<string, number>;
  openGlazedOpenings: Map<string, number>;
  openDoors: Record<string, true>;
  curtains: Map<string, number>;
  curtainRoles: Map<string, CurtainLayerRole>;
}

export function windowFillFacts(
  room: RoomDocument,
  scene: SceneDocument,
  products: Record<string, EditorProduct>,
  input: { glass: ReadonlyMap<string, OpeningGlass>; openDoors: Readonly<Record<string, true | undefined>>; draftOpeningId: string | null },
): WindowFillFacts {
  const { glass, openDoors, draftOpeningId } = input;
  const loaded = new Set([...fittedOpeningIds(room, scene, products, draftOpeningId)].filter((id) => glass.has(id)));
  const glazedOpenings = new Map<string, number>();
  const openGlazedOpenings = new Map<string, number>();
  const openNow: Record<string, true> = {};
  for (const o of room.openings) {
    const share = loaded.has(o.id) ? glassShare(glass.get(o.id)!, o.width, o.height) : 0;
    if (share > 0) glazedOpenings.set(o.id, share);
    // CV2-16g1b-1b-render: a sürme keeps its fixed glazed pane when open and clears a strip as wide as the travel: opening never lowers the fill.
    const travel = loaded.has(o.id) ? glass.get(o.id)!.slideTravel : undefined;
    if (share > 0 && travel !== undefined) openGlazedOpenings.set(o.id, openGlazedShare(share, travel, o.width));
    // A slide door counts as open only with a side set (as its pose and caster), whatever a stale flag says.
    if (doorIsOpen(o, slideSpecOf(resolveOpeningProduct(scene, o, products)?.product), openDoors as Record<string, true>)) openNow[o.id] = true;
  }
  const curtains = new Map<string, number>();
  // CV2-21 R4: the role of each curtain (type first, name fallback until the catalogue type of 21a0 reaches the editor); only layered rails read it.
  const curtainRoles = new Map<string, CurtainLayerRole>();
  for (const item of scene.items) {
    const product = effectiveProduct(item, products[item.productId]);
    if (product && isCurtain({ anchor: item.anchor, categorySlug: product.categorySlug })) {
      curtains.set(item.id, geometricSize(product).width);
      curtainRoles.set(item.id, curtainLayerRole(product));
    }
  }
  return { fittedOpeningIds: loaded, glazedOpenings, openGlazedOpenings, openDoors: openNow, curtains, curtainRoles };
}
