import { drawUnfolding, PAPER, PLAN_SHEET, planDrawingToDxf, planSheet, unfoldingView, type DesignRoom, type PlanSheet, type ProductDims, type RoomStairView, type UnfoldingProduct, type UnfoldingWall, type WallUnfoldingInput } from '@keyif/scene-engine';
import { sheetDate, unfoldingFileName, type SheetPaper } from '../rooms/planExport';
import type { TitleBlock } from '../rooms/planSheetForm';
import type { EditorProduct } from './editor.api';
import { dimsOf, selectEffectiveRoom, selectRunParts, type useEditorStore } from './editor.store';

/** PRO-V2-13: the unfolding of one wall of the open design, made in the browser from what is on the screen. */
type EditorState = ReturnType<typeof useEditorStore.getState>;

const listed = (size: number, fallback: number): number => (Number.isFinite(size) && size > 0 ? size : fallback);

/** The listed size, as on the furniture plan; the engine applies a module's or a stretched product's own size on top. */
function listedDims(products: EditorState['products']): Map<string, ProductDims> {
  return new Map([...dimsOf(products)].map(([id, d]) => {
    const p = products[id]!;
    return [id, { ...d, width: listed(p.width, d.width), depth: listed(p.depth, d.depth), height: listed(p.height, d.height) }];
  }));
}
const productOf = (p: EditorProduct): UnfoldingProduct => ({ name: p.name, vendorName: p.configTemplate ? null : p.vendor.companyName || null, variants: p.variants });

export function unfoldingInputOf(s: EditorState, roomName: string, stairs: Pick<RoomStairView, 'planStairs' | 'ceilingRings'>): WallUnfoldingInput | null {
  const room = selectEffectiveRoom(s) as DesignRoom | null;
  if (!room || !s.scene) return null;
  // Only the runs are taken from this answer: it may hold a free product at an earlier place.
  const { layout, result } = selectRunParts(s);
  return {
    room, scene: s.scene, dims: listedDims(s.products), templates: s.customFurnitureBaseline.templates ?? new Map(), layout, parts: result, roomName,
    products: new Map(Object.values(s.products).map((p) => [p.id, productOf(p)])),
    stairs: stairs.planStairs.flatMap((st) => (st.role === 'up' ? [st.footprint] : [])),
    ceilingOpenings: stairs.ceilingRings,
  };
}

/** The drawing and its files are in Turkish: the view has the name of the wall. */
export function unfoldingDxf(input: WallUnfoldingInput, wall: UnfoldingWall): { name: string; content: string } {
  const view = unfoldingView(input, wall);
  return { name: unfoldingFileName(input.roomName, view.name, 'dxf'), content: planDrawingToDxf(drawUnfolding(input, view)) };
}

/** The scales of this sheet, the largest first; 1/20 is only for a wall. */
export const UNFOLDING_SCALES = [20, 50, 100] as const;
export type UnfoldingScale = (typeof UNFOLDING_SCALES)[number];
type SheetRefusal = Extract<ReturnType<typeof planSheet>, { ok: false }>;
/** With `auto`, the first scale at which the wall fits on the paper; a refusal then has the sizes of the last one. */
export function unfoldingSheet(input: WallUnfoldingInput, wall: UnfoldingWall, request: { paper: SheetPaper; scale: 'auto' | UnfoldingScale; title: TitleBlock; date: Date }): { ok: true; sheet: PlanSheet; scale: UnfoldingScale; name: string; title: string } | SheetRefusal {
  const { project, client, drawnBy, revision } = request.title;
  const view = unfoldingView(input, wall), frame = PAPER[request.paper].w - PLAN_SHEET.frameLeft - PLAN_SHEET.frameMargin;
  const make = (scale: UnfoldingScale) => {
    const drawing = drawUnfolding(input, view, { sheet: true, annotationScale: scale === 20 ? 0.4 : scale === 50 ? 1 : 2 });
    const result = planSheet(drawing, {
      paper: request.paper, scale,
      fields: { project: project.trim(), client: client.trim(), sheetName: drawing.title, date: sheetDate(request.date), drawnBy: drawnBy.trim(), revision: revision.trim(), pageNo: 1, pageCount: 1 },
    });
    return result.ok ? { ok: true as const, sheet: result.sheet, scale, name: unfoldingFileName(input.roomName, view.name, 'pdf'), title: drawing.title } : result;
  };
  if (request.scale !== 'auto') return make(request.scale);
  for (const scale of [20, 50] as const) {
    // Longer than the frame by itself: not worth drawing.
    if ((view.length * 1000) / scale > frame) continue;
    const made = make(scale);
    if (made.ok) return made;
  }
  return make(100);
}
