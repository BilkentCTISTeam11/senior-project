import { useMemo } from 'react';
import { useEditorStore } from '../editor.store';
import { useFloorQuestion } from '../floorQuestion/floorQuestion';
import { placedKeySet } from '../pendingPlacements';
import { buildLightRows, type LightRow } from './lightRows';
import { useMatchStore } from './match.store';
import { buildRows, openRows, type MatchRow } from './matchPlan';
import type { MatchEntry } from './matchTypes';
import { buildOpeningRows, openOpeningRows, type OpeningRow } from './openingRows';
import { buildSurfaceRows, openSurfaceRows, type SurfaceRow } from './surfaceRows';

/**
 * One definition of "what is waiting" for the banner, the entry chip and the review sheet (M9-5 W: the three used to count differently). `open` is
 * the work still to decide: objects to choose or answer, doors/windows with a style or product, small items with a product. `unreviewed` is the
 * number of placed items nobody has confirmed. Pure: the rows are passed in.
 */
export interface MatchCounts {
  objects: number;
  questions: number;
  openings: number;
  surface: number;
  /** M9-9: 1 while "Zemin ne?" waits for an answer (counted in `open`, so the banner, the chip and the sheet say one number). */
  floor: number;
  open: number;
  placed: number;
  unreviewed: number;
}

export function matchCounts(rows: readonly MatchRow[], openingRows: readonly OpeningRow[], surfaceRows: readonly SurfaceRow[], floor = 0): MatchCounts {
  const open = openRows(rows);
  const questions = open.filter((r) => r.kind === 'question').length;
  const objects = open.length - questions;
  const openings = openOpeningRows(openingRows).length;
  const surface = openSurfaceRows(surfaceRows).length;
  return {
    objects,
    questions,
    openings,
    surface,
    floor,
    open: open.length + openings + surface + floor,
    placed: rows.filter((r) => r.state === 'placed' || r.state === 'reviewed').reduce((n, r) => n + r.itemIds.length, 0),
    unreviewed: rows.filter((r) => r.state === 'placed').length,
  };
}

/** The scanned kitchen boxes the matcher flagged (`kitchen-config`): the sheet shows one plain line, they are never open work. */
export const kitchenEntries = (entries: readonly MatchEntry[], aliveIds: ReadonlySet<string>): MatchEntry[] => entries.filter((e) => e.kind === 'kitchen-config' && aliveIds.has(e.capturedId));

export interface MatchModel {
  rows: MatchRow[];
  openingRows: OpeningRow[];
  surfaceRows: SurfaceRow[];
  lightRows: LightRow[];
  kitchen: MatchEntry[];
  counts: MatchCounts;
  /** Something to show in the sheet at all (the rows or the floor question). */
  hasContent: boolean;
  /** The proposal has rows of its own (the floor question aside). */
  hasRows: boolean;
  /** M9-9: the floor question is on for this design. */
  floorShown: boolean;
}

/** The review model of the proposal on show, built from the stores (the banner, the chip and the sheet read the same one). */
export function useMatchModel(): MatchModel {
  const proposal = useMatchStore((s) => s.proposal);
  const design = useMatchStore((s) => s.design);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const designId = useEditorStore((s) => s.designId);
  const tray = useEditorStore((s) => s.pendingPlacements);
  const rows = useMemo(() => (proposal && room && scene ? buildRows(proposal, room, scene, design) : []), [proposal, room, scene, design]);
  const openingRows = useMemo(() => (proposal && room && scene ? buildOpeningRows(proposal.openings, room, scene, products, design) : []), [proposal, room, scene, products, design]);
  const surfaceRows = useMemo(
    () => (proposal ? buildSurfaceRows(proposal.surface, { decisions: design, trayKeys: new Set(tray.flatMap((e) => (e.key ? [e.key] : []))), isPlaced: ((placed) => (key: string) => placed.has(key))(designId ? placedKeySet(designId) : new Set<string>()) }) : []),
    [proposal, design, tray, designId],
  );
  const lightRows = useMemo(() => (proposal && room && scene ? buildLightRows(room, proposal, scene, rows) : []), [proposal, room, scene, rows]);
  const kitchen = useMemo(() => (proposal && room ? kitchenEntries(proposal.entries, new Set(room.capturedObjects.filter((o) => o.visible).map((o) => o.id))) : []), [proposal, room]);
  const floorQuestion = useFloorQuestion();
  const counts = useMemo(() => matchCounts(rows, openingRows, surfaceRows, floorQuestion.open), [rows, openingRows, surfaceRows, floorQuestion.open]);
  const hasRows = rows.length + openingRows.length + surfaceRows.length + lightRows.length + kitchen.length > 0;
  return { rows, openingRows, surfaceRows, lightRows, kitchen, counts, hasRows, floorShown: floorQuestion.shown, hasContent: hasRows || floorQuestion.shown };
}
