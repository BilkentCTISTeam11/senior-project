import {
  drawUnfolding, PAPER, PLAN_SHEET, planDrawingToDxf, planSheet, unfoldingPages, unfoldingView, wallUnfoldings,
  type DesignRoom, type PlanSheet, type ProductDims, type RoomStairView, type UnfoldingProduct, type UnfoldingSheetScale, type UnfoldingWall, type WallUnfoldingInput,
} from '@keyif/scene-engine';
import { sheetDate, unfoldingFileName, type SheetPaper } from '../rooms/planExport';
import type { TitleBlock } from '../rooms/planSheetForm';
import type { EditorProduct } from './editor.api';
import { dimsOf, selectEffectiveRoom, selectRunParts, type useEditorStore } from './editor.store';

/** PRO-V2-13: the unfolding of one wall of the open design, or of several in one file (§14), made in the browser from what is on the screen. */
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

/** Several walls in one file. */
export interface UnfoldingGroup { group: 'cabinets' | 'all'; walls: UnfoldingWall[] }
const isGroup = (what: UnfoldingWall | UnfoldingGroup): what is UnfoldingGroup => typeof what === 'object' && 'group' in what;
/** In the title and in the names of the files, which are in Turkish like the drawing. */
const GROUP_NAME = { cabinets: 'dolaplı duvarlar', all: 'bütün duvarlar' } as const;

/** The drawing and its files are in Turkish: the view has the name of the wall. */
export function unfoldingDxf(input: WallUnfoldingInput, wall: UnfoldingWall | UnfoldingGroup): { name: string; content: string } {
  if (isGroup(wall)) {
    const name = GROUP_NAME[wall.group];
    return { name: unfoldingFileName(input.roomName, name, 'dxf'), content: planDrawingToDxf(wallUnfoldings(input, wall.walls, { name })) };
  }
  const view = unfoldingView(input, wall);
  return { name: unfoldingFileName(input.roomName, view.name, 'dxf'), content: planDrawingToDxf(drawUnfolding(input, view)) };
}

/** The scales of this sheet, the largest first; 1/20 is only for a wall. */
export const UNFOLDING_SCALES = [20, 50, 100] as const satisfies readonly UnfoldingSheetScale[];
export type UnfoldingScale = UnfoldingSheetScale;
/** `wall`: which wall of a group does not fit on a page of its own; `alone`: in a file of its own, without the names and the notes of a group, it does. */
type SheetRefusal = Extract<ReturnType<typeof planSheet>, { ok: false }> & { wall: UnfoldingWall; alone?: boolean };
/** With `auto`, the first scale at which the wall fits on the paper; a refusal then has the sizes of the last one. A group can have several sheets (§14.4). */
export function unfoldingSheet(input: WallUnfoldingInput, wall: UnfoldingWall | UnfoldingGroup, request: { paper: SheetPaper; scale: 'auto' | UnfoldingScale; title: TitleBlock; date: Date }): { ok: true; sheets: PlanSheet[]; scale: UnfoldingScale; name: string; title: string } | SheetRefusal {
  const { project, client, drawnBy, revision } = request.title, fields = { project: project.trim(), client: client.trim(), date: sheetDate(request.date), drawnBy: drawnBy.trim(), revision: revision.trim() };
  if (isGroup(wall)) {
    const name = GROUP_NAME[wall.group], pages = unfoldingPages(input, wall.walls, { name, paper: request.paper, scale: request.scale, fields });
    return pages.ok ? { ...pages, name: unfoldingFileName(input.roomName, name, 'pdf') } : { ...pages, alone: unfoldingSheet(input, pages.wall, request).ok };
  }
  const view = unfoldingView(input, wall), frame = PAPER[request.paper].w - PLAN_SHEET.frameLeft - PLAN_SHEET.frameMargin;
  const make = (scale: UnfoldingScale) => {
    const drawing = drawUnfolding(input, view, { sheet: true, annotationScale: scale === 20 ? 0.4 : scale === 50 ? 1 : 2 });
    const result = planSheet(drawing, {
      paper: request.paper, scale,
      fields: { ...fields, sheetName: drawing.title, pageNo: 1, pageCount: 1 },
    });
    return result.ok ? { ok: true as const, sheets: [result.sheet], scale, name: unfoldingFileName(input.roomName, view.name, 'pdf'), title: drawing.title } : { ...result, wall };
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
