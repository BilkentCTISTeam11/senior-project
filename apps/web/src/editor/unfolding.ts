import { planDrawingToDxf, planSheet, wallUnfolding, type DesignRoom, type PlanSheet, type ProductDims, type RoomStairView, type UnfoldingProduct, type WallUnfoldingInput } from '@keyif/scene-engine';
import { sheetDate, unfoldingFileName, type SheetPaper, type SheetScale } from '../rooms/planExport';
import type { TitleBlock } from '../rooms/planSheetForm';
import type { EditorProduct } from './editor.api';
import { dimsOf, selectEffectiveRoom, selectRunParts, type useEditorStore } from './editor.store';

/** PRO-V2-13: the unfolding of one wall of the open design, made in the browser from what is on the screen. */
type EditorState = ReturnType<typeof useEditorStore.getState>;

/** A web build flag (`.env.example`); empty = today's editor. */
export const wallUnfoldingEnabled = (flag: string | undefined = import.meta.env.VITE_WALL_UNFOLDING as string | undefined): boolean => flag === '1';

/** Why the export is refused now: what an open proposal or draft shows is not in the scene. */
export const unfoldingBlockReason = (s: Pick<EditorState, 'aiPhase' | 'kitchenDraft' | 'storageDraft'>): string | null =>
  s.aiPhase !== 'idle' ? 'editor.unfolding.aiOpen' : s.kitchenDraft !== null || s.storageDraft !== null ? 'editor.unfolding.draftOpen' : null;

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

/** The wall's name in the file name; the drawing and its files are in Turkish. */
const fileWall = (wallIndex: number): string => `Duvar ${wallIndex + 1}`;

export const unfoldingDxf = (input: WallUnfoldingInput, wallIndex: number): { name: string; content: string } =>
  ({ name: unfoldingFileName(input.roomName, fileWall(wallIndex), 'dxf'), content: planDrawingToDxf(wallUnfolding(input, wallIndex)) });

type SheetRefusal = Extract<ReturnType<typeof planSheet>, { ok: false }>;
export function unfoldingSheet(input: WallUnfoldingInput, wallIndex: number, request: { paper: SheetPaper; scale: SheetScale; title: TitleBlock; date: Date }): { ok: true; sheet: PlanSheet; name: string; title: string } | SheetRefusal {
  const drawing = wallUnfolding(input, wallIndex, { sheet: true, annotationScale: request.scale === 100 ? 2 : 1 });
  const { project, client, drawnBy, revision } = request.title;
  const result = planSheet(drawing, {
    paper: request.paper, scale: request.scale,
    fields: { project: project.trim(), client: client.trim(), sheetName: drawing.title, date: sheetDate(request.date), drawnBy: drawnBy.trim(), revision: revision.trim(), pageNo: 1, pageCount: 1 },
  });
  return result.ok ? { ok: true, sheet: result.sheet, name: unfoldingFileName(input.roomName, fileWall(wallIndex), 'pdf'), title: drawing.title } : result;
}
