import { RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { type MouseEvent, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  ensureCounterClockwise,
  findFreeOffsetOnWall,
  mmOf,
  offsetAtPoint,
  parseLength,
  polygonArea,
  roundToMm,
  setWallLength,
  validatePolygon,
  wallsOf,
  type LengthUnit,
  type PolygonIssue,
} from '@keyif/scene-engine';
import {
  type OpeningType,
  type RoomDocument,
  type RoomOpening,
  type SwingDirection,
  type Vec2,
} from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { useAuthStore, usePrincipal } from '../auth/auth.store';
import { SaveErrorAlert } from '../components/SaveErrorAlert';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Chip } from '../components/ui/Chip';
import { Field, Select } from '../components/ui/Field';
import { LengthField } from '../components/ui/LengthField';
import { LengthUnitSwitch } from '../components/ui/LengthUnitSwitch';
import { PageHeader } from '../components/ui/PageHeader';
import { openingFaults, resizeOpenings } from '../editor/resizeOpenings';
import { cn } from '../lib/cn';
import { useKeyboardInset } from '../lib/useKeyboardInset';
import { useMediaQuery } from '../lib/useMediaQuery';
import { mmInputEnabled, useLengthUnit } from '../lib/lengthUnit';
import { CEILING_M, MAX_OPENINGS, MAX_WALL_M, OPENING_WIDTH_M, ROOM_SIDE_M } from '../rooms/draw/limits';
import { DrawBar } from '../rooms/draw/DrawBar';
import { usePress } from '../rooms/draw/usePress';
import { useSay } from '../rooms/draw/useSay';
import { useWallDrawing } from '../rooms/draw/useWallDrawing';
import { WallDrawing, type DrawingHandle } from '../rooms/draw/WallDrawing';
import { crossingWalls } from '../rooms/draw/drawState';
import { WallTools } from '../rooms/draw/WallTools';
import { FloorPlanSvg } from '../rooms/FloorPlanSvg';
import { AiRoomDraftCard } from '../rooms/AiRoomDraftCard';
import {
  aiOpeningId,
  currentStructures,
  keepFittingAiOpenings,
  type DraftStructures,
} from '../rooms/aiDraft';
import {
  type AiRoomDraftResponse,
  type OpeningInput,
  useCreatePolygonRoom,
  useCreateRectRoom,
} from '../rooms/rooms.api';
import { clearRoomDraft, readRoomDraft, withoutDoubledCorners, writeRoomDraft, type RoomDraft } from '../rooms/roomDraft';
import { useNewRoomDesign } from '../rooms/useNewRoomDesign';

type Mode = 'quick' | 'freeform';
const SWINGS: SwingDirection[] = ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'];
const GRID_WIDTH = 600;
const GRID_HEIGHT = 480;
const GRID_SCALE = 50;
/** Keeps the pinned plan compact: about a quarter of the screen on phones/tablets, the viewport minus chrome on desktop. */
const PLAN_SVG_CLASS = 'max-h-[28vh] w-auto lg:max-h-[calc(100vh-14rem)]';

/** PRO-V2-14: a side of 44 px for the small controls of this page, with its flag only. */
const TAP = 'min-h-11 min-w-11';
/** PRO-V2-14: a control that gets the focus is scrolled clear of the pinned plan above and the save bar below. */
const CLEAR_OF_BARS =
  '[&_:is(input,select,button)]:scroll-mb-40 [&_:is(input,select,button)]:scroll-mt-[calc(32vh+9rem)] lg:[&_:is(input,select,button)]:scroll-mt-28';

/** The bar at the foot of the page. */
const BAR = 'bg-ink-50/95 p-3 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur';
/** The on-screen keyboard is measured against the window. */
const windowBox = () => null;

/** PRO-V2-14: a kept text in metres on the millimetre grid, or null when it is no length the page takes. `Number(text) / 100` leaves float remainders. */
function goodLength(cmText: string, { min, max }: { min: number; max: number }): number | null {
  const parsed = parseLength(cmText, 'cm');
  return parsed.ok && parsed.metres >= min && parsed.metres <= max ? parsed.metres : null;
}
/** The way back: `385` or `385.5`, always with a point, as the page before PRO-V2-14 reads it. */
const cmText = (metres: number) => String(mmOf(metres) / 10);
const rectangleOf = (width: number, depth: number): Vec2[] => [[0, 0], [width, 0], [width, depth], [0, depth]];

function roomDocument(
  floorPolygon: Vec2[],
  ceilingHeight: number,
  openings: RoomOpening[],
): RoomDocument {
  return {
    schemaVersion: 1,
    source: 'CONFIGURATOR_RECT',
    originClass: 'C',
    floorPolygon,
    ceilingHeight,
    openings,
    capturedObjects: [],
    raisedAreas: [],
    ceilingAreas: [],
  };
}

const newOpeningId = (count: number) => `opening-${Date.now()}-${count}`;

function openingInput(opening: RoomOpening): OpeningInput {
  const { id: _id, ...input } = opening;
  return input;
}

export function RoomConfiguratorPage() {
  // "Start over" mounts a fresh form.
  const [round, setRound] = useState(0);
  return <RoomConfigurator key={round} onStartOver={() => { clearRoomDraft(); setRound(round + 1); }} />;
}

function RoomConfigurator({ onStartOver }: { onStartOver: () => void }) {
  const { t, i18n } = useTranslation();
  const userId = usePrincipal()?.id ?? null;
  const [search] = useSearchParams();
  const createRect = useCreateRectRoom();
  const createPolygon = useCreatePolygonRoom();
  const me = useMe();
  const aiEnabled = me.data?.entitlements?.aiEnabled === true;
  // GENEL-02: the drawing of an earlier visit that the full room quota refused.
  const [restored] = useState(() => {
    const kept = readRoomDraft(userId);
    return kept && mmInputEnabled() ? withoutDoubledCorners(kept) : kept;
  });
  // The refused drawing is kept in the tab: every later edit is written too, until the room is created.
  const [draftKept, setDraftKept] = useState(restored !== null);
  const [mode, setMode] = useState<Mode>(restored?.mode ?? 'quick');
  const [name, setName] = useState(restored?.name ?? t('rooms.configurator.defaultName'));
  const [ceilingCm, setCeilingCm] = useState(restored?.ceilingCm ?? '270');
  const [widthCm, setWidthCm] = useState(restored?.widthCm ?? '420');
  const [depthCm, setDepthCm] = useState(restored?.depthCm ?? '360');
  const [quickOpenings, setQuickOpenings] = useState<RoomOpening[]>(restored?.quickOpenings ?? [
    {
      id: 'quick-door',
      wallIndex: 0,
      type: 'DOOR',
      width: 0.9,
      height: 2.1,
      sillHeight: 0,
      offset: 0.9,
      swing: 'INWARD_LEFT',
    },
  ]);
  const [points, setPoints] = useState<Vec2[]>(restored?.points ?? []);
  const [closed, setClosed] = useState(restored?.closed ?? false);
  const [freeformOpenings, setFreeformOpenings] = useState<RoomOpening[]>(restored?.freeformOpenings ?? []);
  const [openingTool, setOpeningTool] = useState<OpeningType>('DOOR');
  // The door/window whose card is hovered or being edited; the plan emphasises the same opening (and the reverse).
  const [activeOpening, setActiveOpening] = useState<string | null>(null);
  // "No room on this wall" after a tap that could not place the picked opening; fades after a few seconds.
  const [openingNotice, setOpeningNotice] = useState<string | null>(null);
  useEffect(() => {
    if (!openingNotice) return;
    const timer = window.setTimeout(() => setOpeningNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [openingNotice]);
  const [selectedEdge, setSelectedEdge] = useState<number>();
  const [edgeLengthCm, setEdgeLengthCm] = useState('');
  const [serverEdges, setServerEdges] = useState<number[]>([]);
  const [error, setError] = useState<unknown>();
  const [fieldError, setFieldError] = useState('');
  // AI-05: columns and interior walls of the last draft. They have no editor here; they are carried along
  // while the geometry changes and sent on save (see `currentStructures`).
  const [draftStructures, setDraftStructures] = useState<DraftStructures | null>(restored?.structures ?? null);
  // A draft request is running: the form is locked so its answer can never overwrite edits made meanwhile.
  const [aiPending, setAiPending] = useState(false);
  // The same two at once, not with the next render: a second press in between must not create a second room.
  const aiRunning = useRef(false);
  const saving = useRef(false);
  const noteAiPending = useCallback((pending: boolean) => {
    aiRunning.current = pending;
    setAiPending(pending);
  }, []);
  const formSignature = JSON.stringify([
    mode,
    name,
    ceilingCm,
    widthCm,
    depthCm,
    quickOpenings,
    points,
    closed,
    freeformOpenings,
  ]);
  // What the form looked like when it was last filled (start, or the last AI draft); any difference is a user edit.
  const [filledSignature, setFilledSignature] = useState(restored ? '' : formSignature);
  // The form as it is now: a refused save must not write the values of the moment it was clicked over newer edits.
  const current = useRef<RoomDraft | null>(null);
  useEffect(() => {
    current.current = { mode, name, ceilingCm, widthCm, depthCm, quickOpenings, points, closed, freeformOpenings, structures: draftStructures };
    if (draftKept) writeRoomDraft(userId, current.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `formSignature` stands for the form fields
  }, [draftKept, formSignature, draftStructures]);
  const roomDesign = useNewRoomDesign({ title: t('rooms.configurator.title'), onRoomGone: setError });

  // PRO-V2-14: length fields in mm or cm, wall tools and doors that stay in their place. Off: the page as it was.
  const lengths = mmInputEnabled();
  const unitChoice = useLengthUnit();
  const unit = unitChoice.unit;
  const form = useRef<HTMLFieldSetElement>(null);
  // Counts how often the form was filled (an AI draft): the length fields then start over, also with the same value.
  const [filled, setFilled] = useState(0);
  // The fields on the screen whose text is refused; a field that goes leaves the set.
  const [refusedFields, setRefusedFields] = useState<ReadonlySet<string>>(new Set());
  // The walls the refusal of a wall length is about.
  const [refusedWalls, setRefusedWalls] = useState<number[]>([]);
  const noteRefused = useCallback((field: string, refused: boolean) => {
    setRefusedFields((all) => new Set(refused ? [...all, field] : [...all].filter((other) => other !== field)));
    if (field === 'wall' && !refused) setRefusedWalls([]);
  }, []);
  // How many doors and windows the last change of a length moved back onto their wall.
  const [movedOpenings, setMovedOpenings] = useState(0);

  const width = lengths ? (goodLength(widthCm, ROOM_SIDE_M) ?? 0) : Number(widthCm) / 100;
  const depth = lengths ? (goodLength(depthCm, ROOM_SIDE_M) ?? 0) : Number(depthCm) / 100;
  const ceiling = lengths ? (goodLength(ceilingCm, CEILING_M) ?? 0) : Number(ceilingCm) / 100;
  const quickPolygon = rectangleOf(width || 1, depth || 1);
  const quickDoc = roomDocument(quickPolygon, ceiling || 2.7, quickOpenings);
  const polygonIssues = useMemo(
    () => (points.length >= 3 ? validatePolygon(points) : []),
    [points],
  );
  const invalidEdges = useMemo(() => {
    const edges = new Set(serverEdges);
    polygonIssues.forEach((issue) => {
      if ('edgeIndex' in issue) edges.add(issue.edgeIndex);
      if ('edgeA' in issue) edges.add(issue.edgeA);
      if ('edgeB' in issue) edges.add(issue.edgeB);
    });
    return [...edges];
  }, [polygonIssues, serverEdges]);
  const normalizedPoints = closed ? ensureCounterClockwise(points) : points;
  const freeformDoc = closed
    ? roomDocument(normalizedPoints, ceiling || 2.7, freeformOpenings)
    : null;
  const structureState = currentStructures(
    draftStructures,
    mode,
    mode === 'quick' ? quickPolygon : closed ? normalizedPoints : null,
    mode === 'quick' ? quickOpenings : freeformOpenings,
  );
  // The opening cards exist (and the plan must stay visible beside them) in quick mode and once a freeform room is closed.
  const hasOpeningEditor = mode === 'quick' || (closed && freeformDoc !== null);
  const shownOpenings = mode === 'quick' ? quickOpenings : closed ? freeformOpenings : [];
  // One check on the walls and openings as they are now, however they came to be so.
  const faults = lengths ? openingFaults(shownOpenings, wallsOf(mode === 'quick' ? quickPolygon : normalizedPoints)) : null;
  const doNotFit = faults ? [...faults.tooWide, ...faults.offWall] : [];
  const overlapping = faults ? faults.overlapping.filter((id) => !doNotFit.includes(id)) : [];
  const faulty = new Set([...doNotFit, ...overlapping]);
  const openingNames = (ids: readonly string[]) =>
    shownOpenings
      .flatMap((o, index) => (ids.includes(o.id) ? [t('rooms.openings.numbered', { number: index + 1, type: t(`rooms.openings.${o.type}`) })] : []))
      .join(', ');
  const chosenWall = Math.min(selectedEdge ?? 0, Math.max(0, normalizedPoints.length - 1));
  // PRO-V2-14 (2b): the exact drawing of an open outline. The sheet keeps the pointer and the view to itself; here is what the page needs of it.
  const { say, region } = useSay();
  const wide = useMediaQuery('(min-width: 768px)');
  const canTouch = useMediaQuery('(any-pointer: coarse)');
  const isDrawing = lengths && mode === 'freeform' && !closed;
  const crossing = useMemo(() => isDrawing && crossingWalls(points).length > 0, [isDrawing, points]);
  const keyboard = useKeyboardInset(isDrawing && !wide, windowBox);
  /** Where the focus goes once the outline was closed or opened again: what had it is gone then. */
  const focusNext = useRef<'walls' | 'walls-still' | 'sheet' | null>(null);
  const sheet = useRef<DrawingHandle>(null);
  const lengthField = useRef<HTMLInputElement>(null);
  const focusedRef = useRef<'length' | 'angle' | null>(null);
  const drawing = useWallDrawing({
    outline: points,
    unit,
    say,
    onOutline: setPoints,
    onClosed: (outline, byPointer) => {
      focusNext.current = byPointer ? 'walls-still' : 'walls';
      focusedRef.current = null;
      setPoints(outline);
      setClosed(true);
      setServerEdges([]);
    },
  });
  useEffect(() => {
    const next = focusNext.current;
    focusNext.current = null;
    if (next === 'sheet') sheet.current?.focus();
    else if (next) form.current?.querySelector<HTMLElement>('[data-testid="wall-tools"] select')?.focus({ preventScroll: next === 'walls-still' });
  }, [closed]);
  const keyboardOpen = keyboard.inset > 0;
  useEffect(() => {
    if (keyboardOpen) sheet.current?.show();
  }, [keyboardOpen]);
  const busy = createRect.isPending || createPolygon.isPending || roomDesign.pending;

  const setActiveMode = (next: Mode) => {
    setMode(next);
    setMovedOpenings(0);
    setError(undefined);
    setFieldError('');
  };

  /** Doors and windows stay where they are when walls change; none is dropped (PRO-V2-14 D5c). */
  const carryOpenings = (openings: RoomOpening[], from: Vec2[], to: Vec2[]): RoomOpening[] => {
    const resized = resizeOpenings(openings, from, to, { anchor: 'sheet' });
    setMovedOpenings(resized.moved);
    // One that is too wide blocks the save; it begins at the start of its wall, not before it.
    return resized.openings.map((opening) => (opening.offset < 0 ? { ...opening, offset: 0 } : opening));
  };

  const changeSide = (side: 'width' | 'depth', metres: number) => {
    (side === 'width' ? setWidthCm : setDepthCm)(cmText(metres));
    // Without a good length before there is no place to keep: the openings stay as they are written down.
    if (width && depth) setQuickOpenings(carryOpenings(quickOpenings, quickPolygon, side === 'width' ? rectangleOf(metres, depth) : rectangleOf(width, metres)));
    return undefined;
  };

  /** A sentence when the length is refused; then nothing has moved. */
  const changeWallLength = (wall: number, metres: number): string | undefined => {
    const result = setWallLength(normalizedPoints, wall, metres, { keep: 'walls' });
    if (!result.ok) {
      const other = 'otherWallIndex' in result ? result.otherWallIndex : undefined;
      setRefusedWalls(other === undefined ? [result.wallIndex] : [result.wallIndex, other]);
      const reason = result.reason === 'NO_AREA' || result.reason === 'TOO_LONG' ? 'INVALID' : result.reason;
      const why = t(`rooms.wallTools.${reason}`, { wall: result.wallIndex + 1, other: (other ?? 0) + 1, min: unit === 'mm' ? 100 : 10, unit });
      return `${why} ${t('rooms.wallTools.wayOut')}`;
    }
    setPoints(result.outline);
    setFreeformOpenings(carryOpenings(freeformOpenings, normalizedPoints, result.outline));
    setServerEdges([]);
    return undefined;
  };

  /** Fills the form from a draft. Nothing is saved: the user edits and presses the normal save button. */
  const applyDraft = ({ draft }: AiRoomDraftResponse) => {
    const body = draft.body;
    const draftText = (metres: number) => (lengths ? cmText(metres) : String(Math.round(metres * 100)));
    const openings: RoomOpening[] = body.openings.map((opening, index) => ({
      ...opening,
      id: aiOpeningId(index),
    }));
    const next = {
      name: body.name,
      ceilingCm: draftText(body.ceilingHeight),
      widthCm,
      depthCm,
      quickOpenings,
      points,
      closed,
      freeformOpenings,
    };
    let nextMode: Mode;
    if (draft.kind === 'RECT') {
      nextMode = 'quick';
      next.widthCm = draftText(draft.body.width);
      next.depthCm = draftText(draft.body.depth);
      next.quickOpenings = openings;
      setDraftStructures({
        items: body.structures ?? [],
        mode: 'quick',
        polygon: [
          [0, 0],
          [draft.body.width, 0],
          [draft.body.width, draft.body.depth],
          [0, draft.body.depth],
        ],
      });
    } else {
      nextMode = 'freeform';
      next.points = draft.body.floorPolygon;
      next.closed = true;
      next.freeformOpenings = openings;
      setDraftStructures({
        items: body.structures ?? [],
        mode: 'freeform',
        polygon: draft.body.floorPolygon,
      });
    }
    setFilled((count) => count + 1);
    setMovedOpenings(0);
    setMode(nextMode);
    setName(next.name);
    setCeilingCm(next.ceilingCm);
    setWidthCm(next.widthCm);
    setDepthCm(next.depthCm);
    setQuickOpenings(next.quickOpenings);
    setPoints(next.points);
    setClosed(next.closed);
    setFreeformOpenings(next.freeformOpenings);
    setSelectedEdge(undefined);
    setServerEdges([]);
    setError(undefined);
    setFieldError('');
    setFilledSignature(
      JSON.stringify([
        nextMode,
        next.name,
        next.ceilingCm,
        next.widthCm,
        next.depthCm,
        next.quickOpenings,
        next.points,
        next.closed,
        next.freeformOpenings,
      ]),
    );
  };

  /** Plan -> card: bring the tapped opening's card into view (below the pinned plan) and focus its first field. */
  const focusOpeningCard = (openingId: string) => {
    const card = document.getElementById(`opening-card-${openingId}`);
    if (!card) return;
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    card.querySelector<HTMLElement>('select, input')?.focus({ preventScroll: true });
  };

  const handleGridClick = (event: MouseEvent<SVGSVGElement>) => {
    if (closed) return;
    const snapped = snapToGrid(event);
    if (
      points.length >= 3 &&
      Math.hypot(snapped[0] - points[0]![0], snapped[1] - points[0]![1]) <= 0.3
    ) {
      const normalized = ensureCounterClockwise(points);
      setPoints(normalized);
      setClosed(true);
      setServerEdges([]);
      return;
    }
    if (points.some((point) => point[0] === snapped[0] && point[1] === snapped[1])) return;
    setPoints((current) => [...current, snapped]);
    setServerEdges([]);
  };

  const undoPoint = () => {
    setMovedOpenings(0);
    setFreeformOpenings([]);
    setSelectedEdge(undefined);
    if (closed) {
      if (lengths) focusNext.current = 'sheet';
      setClosed(false);
    }
    else setPoints((current) => current.slice(0, -1));
  };

  const clearPoints = () => {
    setMovedOpenings(0);
    setPoints([]);
    setClosed(false);
    setFreeformOpenings([]);
    setSelectedEdge(undefined);
    setServerEdges([]);
  };

  const edgeText = (metres: number) => String(Math.round(metres * 100));

  const selectDimension = (edgeIndex: number) => {
    const wall = wallsOf(normalizedPoints)[edgeIndex];
    if (!wall) return;
    setSelectedEdge(edgeIndex);
    setEdgeLengthCm(edgeText(wall.length));
  };

  const applyEdgeLength = () => {
    if (selectedEdge === undefined) return;
    const value = Number(edgeLengthCm) / 100;
    const walls = wallsOf(normalizedPoints);
    const wall = walls[selectedEdge];
    // PRO-V2-14: the field shows whole centimetres. Left alone (or already applied) it moves no corner and drops no opening.
    if (!wall || edgeLengthCm === edgeText(wall.length) || Math.abs(value - wall.length) < 1e-9) return;
    if (!Number.isFinite(value) || value < 0.1 || value > 30) return;
    const next = [...normalizedPoints] as Vec2[];
    const endpoint = (selectedEdge + 1) % next.length;
    next[endpoint] = [wall.start[0] + wall.dir[0] * value, wall.start[1] + wall.dir[1] * value];
    setPoints(next);
    // AI openings that still fit survive (a draft can carry several); anything else resets as before.
    setFreeformOpenings((current) => keepFittingAiOpenings(current, wallsOf(next)));
    setServerEdges([]);
  };

  /**
   * A tap on a wall adds the picked type where the user tapped. If that spot is taken the opening goes to the nearest
   * free gap on the wall, and if the wall has no room left nothing is added (a stacked pair would be refused on save).
   */
  const addOpening = (edgeIndex: number, along?: number) => {
    if (!freeformDoc) return;
    if (freeformOpenings.length >= MAX_OPENINGS) {
      if (lengths) setOpeningNotice(t('rooms.openings.full'));
      return;
    }
    const wall = wallsOf(freeformDoc.floorPolygon)[edgeIndex];
    if (!wall) return;
    const toGrid = (metres: number) => (lengths ? roundToMm(metres) : metres);
    const openingWidth = toGrid(Math.min(
      openingTool === 'DOOR' ? 0.9 : 1.2,
      Math.max(0.3, wall.length - 0.1),
    ));
    const onWall = freeformOpenings.filter((existing) => existing.wallIndex === edgeIndex);
    const offset =
      (along === undefined ? null : offsetAtPoint(onWall, wall.length, openingWidth, along)) ??
      findFreeOffsetOnWall(onWall, wall.length, openingWidth);
    if (offset === null) {
      setOpeningNotice(t('rooms.openings.wallFull', { number: edgeIndex + 1 }));
      return;
    }
    setOpeningNotice(null);
    const opening: RoomOpening = {
      id: newOpeningId(freeformOpenings.length),
      wallIndex: edgeIndex,
      type: openingTool,
      width: openingWidth,
      height: openingTool === 'DOOR' ? 2.1 : 1.2,
      sillHeight: openingTool === 'DOOR' ? 0 : 0.9,
      offset: toGrid(offset),
      swing: openingTool === 'DOOR' ? 'INWARD_LEFT' : 'NONE',
    };
    setFreeformOpenings((current) => [...current, opening]);
  };

  const mapPolygonError = (value: unknown) => {
    if (!isApiError(value) || value.code !== 'POLYGON_INVALID' || !Array.isArray(value.details))
      return;
    const edges = new Set<number>();
    (value.details as PolygonIssue[]).forEach((issue) => {
      if ('edgeIndex' in issue) edges.add(issue.edgeIndex);
      if ('edgeA' in issue) edges.add(issue.edgeA);
      if ('edgeB' in issue) edges.add(issue.edgeB);
    });
    setServerEdges([...edges]);
  };

  const save = async () => {
    if (saving.current || aiRunning.current) return;
    setError(undefined);
    setFieldError('');
    // PRO-V2-14: a refused text is never saved as something else. Its field already says why.
    const refusedField = lengths ? form.current?.querySelector<HTMLElement>('[data-refused]') : null;
    if (refusedField) {
      refusedField.focus();
      return;
    }
    if (
      !name.trim() ||
      name.trim().length > 80 ||
      !Number.isFinite(ceiling) ||
      ceiling < 2 ||
      ceiling > 6
    ) {
      setFieldError(t('rooms.validation.basics'));
      return;
    }
    if (
      mode === 'quick' &&
      (!Number.isFinite(width) ||
        !Number.isFinite(depth) ||
        width < 1 ||
        width > 30 ||
        depth < 1 ||
        depth > 30)
    ) {
      setFieldError(t('rooms.validation.dimensions'));
      return;
    }
    if (
      mode === 'freeform' &&
      (!closed || normalizedPoints.length < 3 || polygonIssues.length > 0)
    ) {
      setFieldError(t(lengths && closed && polygonIssues.some((issue) => issue.code === 'SELF_INTERSECTING') ? 'rooms.validation.crossing' : 'rooms.validation.polygon'));
      return;
    }
    // The message above the button says what is wrong; the press leads to the first card it names.
    const firstFaulty = shownOpenings.find((opening) => faulty.has(opening.id));
    if (firstFaulty) {
      focusOpeningCard(firstFaulty.id);
      return;
    }
    const activePolygon = mode === 'quick' ? quickPolygon : normalizedPoints;
    const activeOpenings = mode === 'quick' ? quickOpenings : freeformOpenings;
    const activeWalls = wallsOf(activePolygon);
    const openingsValid = activeOpenings.every((opening) => {
      const wall = activeWalls[opening.wallIndex];
      return (
        wall &&
        opening.width >= 0.3 &&
        opening.width <= 6 &&
        opening.offset >= 0 &&
        opening.offset + opening.width <= wall.length + 1e-6
      );
    });
    if (!openingsValid) {
      setFieldError(t('rooms.validation.openings'));
      return;
    }
    saving.current = true;
    try {
      const room =
        mode === 'quick'
          ? await createRect.mutateAsync({
              name: name.trim(),
              ceilingHeight: ceiling,
              width,
              depth,
              openings: quickOpenings.map(openingInput),
              ...(structureState.items.length > 0 ? { structures: structureState.items } : {}),
            })
          : await createPolygon.mutateAsync({
              name: name.trim(),
              ceilingHeight: ceiling,
              floorPolygon: normalizedPoints,
              openings: freeformOpenings.map(openingInput),
              ...(structureState.items.length > 0 ? { structures: structureState.items } : {}),
            });
      setDraftKept(false);
      clearRoomDraft();
      await roomDesign.openDesign(room);
    } catch (value) {
      // The answer can arrive after a sign-out, which has already deleted the drawing.
      const signedIn = useAuthStore.getState().principal?.id === userId;
      if (isApiError(value) && value.code === 'QUOTA_EXCEEDED' && signedIn && current.current) setDraftKept(writeRoomDraft(userId, current.current));
      setError(value);
      mapPolygonError(value);
    } finally {
      saving.current = false;
    }
  };

  const savePress = usePress(() => void save());

  if (roomDesign.retry) return roomDesign.retry;

  const drawBar = isDrawing && (
    <DrawBar
      controls={drawing}
      unit={unit}
      corners={points.length}
      wide={wide}
      arrows={canTouch}
      lengthField={lengthField}
      focusedRef={focusedRef}
      onAdd={() => sheet.current?.add()}
      onZoom={(factor) => sheet.current?.zoom(factor)}
      onFit={() => sheet.current?.fit()}
    />
  );

  return (
    <section className="mx-auto max-w-4xl pb-4">
      <PageHeader title={t('rooms.configurator.title')} back="/rooms/new" />
      {restored && !error && (
        <Alert className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <span>{t('rooms.configurator.draftRestored')}</span>
          <Button size="sm" variant="secondary" className={cn(lengths && TAP)} disabled={busy || aiPending} onClick={onStartOver}>{t('rooms.configurator.startOver')}</Button>
        </Alert>
      )}
      {aiEnabled && (
        <AiRoomDraftCard
          autoFocus={search.get('ai') === '1'}
          dirty={formSignature !== filledSignature || refusedFields.size > 0}
          onApply={applyDraft}
          structures={structureState.items}
          droppedStructures={structureState.dropped}
          hiddenStructures={structureState.hidden}
          structuresMode={draftStructures?.mode ?? mode}
          onPendingChange={noteAiPending}
        />
      )}
      <fieldset
        ref={form}
        disabled={aiPending}
        inert={aiPending}
        aria-busy={aiPending}
        className="m-0 min-w-0 border-0 p-0"
      >
      <div className={cn(lengths && 'mb-4 flex flex-wrap items-center justify-between gap-3')}>
      <div
        className={cn('flex gap-2', !lengths && 'mb-4')}
        role="tablist"
        aria-label={t('rooms.configurator.modesLabel')}
      >
        <Chip
          role="tab"
          active={mode === 'quick'}
          className={cn(lengths && TAP)}
          aria-selected={mode === 'quick'}
          onClick={() => setActiveMode('quick')}
        >
          {t('rooms.configurator.quick')}
        </Chip>
        <Chip
          role="tab"
          active={mode === 'freeform'}
          className={cn(lengths && TAP)}
          aria-selected={mode === 'freeform'}
          onClick={() => setActiveMode('freeform')}
        >
          {t('rooms.configurator.freeform')}
        </Chip>
      </div>
      <LengthUnitSwitch choice={unitChoice} />
      </div>

      {fieldError && <Alert tone="danger" className="mb-4">{fieldError}</Alert>}
      {!fieldError && Boolean(error) && (
        <SaveErrorAlert error={error} className="mb-4">
          {draftKept && <p className="mt-1">{t('rooms.configurator.draftKept')}</p>}
        </SaveErrorAlert>
      )}
      {/* Single column below lg is a flex column (not a grid) so the plan can stay pinned while the opening cards scroll. */}
      <div className="flex flex-col gap-5 lg:grid lg:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
        <div
          data-testid="plan-panel"
          className={cn(
            'overflow-hidden rounded-2xl bg-ink-100 p-3',
            // Wide screens: the plan column stays in view while the right column (opening cards) scrolls.
            'lg:sticky lg:top-24 lg:self-start',
            // Narrow screens: once there are walls to put openings on, the plan stays pinned as a compact preview
            // under the (fixed height) app header; before that, the drawing grid scrolls normally.
            hasOpeningEditor &&
              'sticky top-[3.6rem] z-10 shadow-[0_6px_14px_rgba(26,23,20,0.12)] md:top-[4.6rem] lg:shadow-none',
          )}
        >
          {mode === 'quick' ? (
            <div className="flex min-h-72 items-center justify-center rounded-xl bg-ink-50 max-lg:min-h-0">
              <FloorPlanSvg
                document={quickDoc}
                width={600}
                height={400}
                showDimensions
                lengthUnit={lengths ? unit : undefined}
                numberOpenings
                activeOpeningId={activeOpening}
                onOpeningClick={focusOpeningCard}
                className={PLAN_SVG_CLASS}
              />
            </div>
          ) : closed && freeformDoc ? (
            <div className="relative flex min-h-72 items-center justify-center max-lg:min-h-0 bg-[linear-gradient(to_right,#d9d2c8_1px,transparent_1px),linear-gradient(to_bottom,#d9d2c8_1px,transparent_1px)] bg-[size:50px_50px]">
              <FloorPlanSvg
                document={freeformDoc}
                width={GRID_WIDTH}
                height={GRID_HEIGHT}
                showDimensions
                highlightEdges={invalidEdges}
                markedWalls={lengths ? [{ index: chosenWall, as: 'chosen' }, ...refusedWalls.map((index) => ({ index, as: 'refused' as const }))] : undefined}
                lengthUnit={lengths ? unit : undefined}
                onEdgeClick={addOpening}
                onDimensionClick={selectDimension}
                numberOpenings
                activeOpeningId={activeOpening}
                onOpeningClick={focusOpeningCard}
                className={PLAN_SVG_CLASS}
              />
            </div>
          ) : lengths ? (
            <WallDrawing
              key={filled}
              ref={sheet}
              outline={points}
              input={drawing.state}
              unit={unit}
              onPlaced={drawing.placed}
              onPointing={drawing.setPointing}
              onArrow={drawing.byKey.arrow}
              onDigit={(digit) => {
                drawing.act({ type: 'length', text: drawing.state.length + digit, unit });
                // No further than needed: the sheet has to stay in sight while the number is typed.
                lengthField.current?.focus({ preventScroll: true });
                lengthField.current?.scrollIntoView({ block: 'nearest' });
              }}
              onUndo={drawing.undo}
              onOrtho={drawing.byKey.ortho}
              onEscape={() => {
                if (!drawing.byKey.takeBack()) lengthField.current?.focus();
              }}
              refused={drawing.refusal !== null}
              onCalm={drawing.calm}
              alarm={(wide && drawing.refusal && <span data-testid="draw-refusal">{drawing.refusal}</span>) || (crossing && t('rooms.validation.crossing'))}
              hint={t(points.length === 0 ? 'rooms.draw.empty' : !wide && points.length === 1 ? 'rooms.draw.hold' : 'rooms.draw.next')}
            />
          ) : (
            <FreeformGrid points={points} invalidEdges={invalidEdges} onClick={handleGridClick} />
          )}
          {isDrawing && wide && <div className="mt-2">{drawBar}</div>}
          {lengths && mode === 'freeform' && closed && drawing.lastWall(points) && <p data-testid="last-wall" className="mt-2 text-sm text-ink-700">{drawing.lastWall(points)}</p>}
          {/* Below lg the pinned plan stays short: the type picker and the undo/clear buttons share one row. */}
          <div className="max-lg:flex max-lg:items-center max-lg:gap-2">
          {mode === 'freeform' && closed && freeformDoc && (
            // The type picker lives with the plan (which stays pinned), so a door or window can be picked and tapped
            // onto a wall while the opening cards are scrolled far below.
            <div data-testid="opening-tools" className="mt-3 flex items-center gap-2 max-lg:mt-3">
              <span className="text-sm text-ink-500">{t('rooms.openings.toolLabel')}</span>
              <Chip
                active={openingTool === 'DOOR'}
                className={cn(lengths && TAP)}
                onClick={() => {
                  setOpeningTool('DOOR');
                  setOpeningNotice(null);
                }}
              >
                {t('rooms.openings.DOOR')}
              </Chip>
              <Chip
                active={openingTool === 'WINDOW'}
                className={cn(lengths && TAP)}
                onClick={() => {
                  setOpeningTool('WINDOW');
                  setOpeningNotice(null);
                }}
              >
                {t('rooms.openings.WINDOW')}
              </Chip>
            </div>
          )}
          {mode === 'freeform' && !isDrawing && (
            <div
              className={cn(
                'mt-3 flex flex-wrap items-center justify-between gap-2 max-lg:flex-1',
                closed && 'max-lg:justify-end',
              )}
            >
              <p className={cn('text-sm text-ink-500', closed && 'max-lg:hidden')}>
                {closed
                  ? t('rooms.configurator.area', {
                      area: polygonArea(normalizedPoints).toLocaleString(
                        i18n.resolvedLanguage ?? 'tr',
                        {
                          minimumFractionDigits: 1,
                          maximumFractionDigits: 1,
                        },
                      ),
                    })
                  : t('rooms.configurator.gridHint')}
              </p>
              <div className="flex gap-1">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className={cn(lengths && TAP)}
                  disabled={points.length === 0}
                  onClick={undoPoint}
                >
                  <Undo2 className="size-4" aria-hidden />
                  <span className={cn(closed && 'max-lg:sr-only')}>{t('rooms.configurator.undo')}</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className={cn(lengths && TAP)}
                  disabled={points.length === 0}
                  onClick={clearPoints}
                >
                  <RotateCcw className="size-4" aria-hidden />
                  <span className={cn(closed && 'max-lg:sr-only')}>{t('rooms.configurator.clear')}</span>
                </Button>
              </div>
            </div>
          )}
          </div>
          {openingNotice && (
            <p data-testid="opening-notice" role="status" className="mt-2 text-sm text-danger-600">
              {openingNotice}
            </p>
          )}
          {movedOpenings > 0 && (
            <p data-testid="openings-moved" role="status" className="mt-2 text-sm text-ink-700">
              {t('editor.resizeOpenings.moved', { count: movedOpenings })}
            </p>
          )}
        </div>

        <div className={cn('space-y-5', lengths && CLEAR_OF_BARS)}>
          <div className="space-y-4">
            <Field
              label={t('rooms.fields.name')}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
            {lengths && mode === 'quick' && (
              <div className="grid grid-cols-2 items-start gap-3">
                {(['width', 'depth'] as const).map((side) => (
                  <LengthField
                    key={`${side}-${filled}`}
                    name={side}
                    label={(shown) => t(`rooms.lengths.${side}`, { unit: shown })}
                    value={(side === 'width' ? width : depth) || null}
                    text={side === 'width' ? widthCm : depthCm}
                    unit={unit}
                    {...ROOM_SIDE_M}
                    onCommit={(metres) => changeSide(side, metres)}
                    onRefused={noteRefused}
                    onSay={say}
                  />
                ))}
              </div>
            )}
            {!lengths && mode === 'quick' && (
              <div className="grid grid-cols-2 gap-3">
                <Field
                  label={t('rooms.fields.width')}
                  type="number"
                  inputMode="decimal"
                  min="100"
                  max="3000"
                  value={widthCm}
                  onChange={(event) => setWidthCm(event.target.value)}
                />
                <Field
                  label={t('rooms.fields.depth')}
                  type="number"
                  inputMode="decimal"
                  min="100"
                  max="3000"
                  value={depthCm}
                  onChange={(event) => setDepthCm(event.target.value)}
                />
              </div>
            )}
            {lengths && (
              <LengthField
                key={`ceiling-${filled}`}
                name="ceiling"
                label={(shown) => t('rooms.lengths.ceiling', { unit: shown })}
                value={ceiling || null}
                text={ceilingCm}
                unit={unit}
                {...CEILING_M}
                onCommit={(metres) => {
                  setCeilingCm(cmText(metres));
                  return undefined;
                }}
                onRefused={noteRefused}
                onSay={say}
              />
            )}
            {!lengths && <Field
              label={t('rooms.fields.ceiling')}
              type="number"
              inputMode="decimal"
              min="200"
              max="600"
              value={ceilingCm}
              onChange={(event) => setCeilingCm(event.target.value)}
            />}
            {lengths && mode === 'freeform' && closed && (
              <WallTools
                key={`walls-${filled}`}
                outline={normalizedPoints}
                wall={chosenWall}
                onWall={setSelectedEdge}
                unit={unit}
                onLength={changeWallLength}
                onRefused={noteRefused}
                onSay={say}
                onAdd={addOpening}
              />
            )}
            {!lengths && mode === 'freeform' && selectedEdge !== undefined && (
              <Field
                label={t('rooms.fields.edgeLength', { number: selectedEdge + 1 })}
                type="number"
                inputMode="decimal"
                min="10"
                max="3000"
                value={edgeLengthCm}
                onChange={(event) => setEdgeLengthCm(event.target.value)}
                onBlur={applyEdgeLength}
              />
            )}
          </div>

          {mode === 'quick' ? (
            <OpeningEditors
              polygon={quickPolygon}
              openings={quickOpenings}
              setOpenings={setQuickOpenings}
              lengthFields={lengths ? { unit, filled, faulty, onRefused: noteRefused, onSay: say } : undefined}
              onActiveChange={setActiveOpening}
              allowWindowToggle
            />
          ) : closed && freeformDoc ? (
            <Card className="p-4">
              <SectionLabel>{t('rooms.openings.title')}</SectionLabel>
              <p className="mt-2 text-sm text-ink-500">{t('rooms.openings.tapEdge')}</p>
              {freeformOpenings.length > 0 && (
                <OpeningEditors
                  polygon={normalizedPoints}
                  openings={freeformOpenings}
                  setOpenings={setFreeformOpenings}
                  lengthFields={lengths ? { unit, filled, faulty, onRefused: noteRefused, onSay: say } : undefined}
                  onActiveChange={setActiveOpening}
                  embedded
                />
              )}
            </Card>
          ) : null}
        </div>
      </div>
      </fieldset>

      {/* Below md the bar stays above the fixed bottom navigation (AppLayout: 3.5rem plus the safe area). */}
      {isDrawing && !wide ? (
        // An open outline cannot be saved, so the bar of the drawing takes the place of the save bar. The on-screen keyboard carries it; the page
        // then keeps the room of both below it, or it would be too short to bring the sheet up.
        <>
        {keyboardOpen && <div aria-hidden style={{ height: keyboard.inset + 200 }} />}
        <div
          inert={aiPending}
          className={cn(BAR, 'mt-5 rounded-2xl', keyboardOpen ? 'fixed inset-x-0 z-30 rounded-b-none' : 'sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20')}
          style={keyboardOpen ? { bottom: keyboard.inset } : undefined}
        >
          {drawBar}
        </div>
        </>
      ) : (
      <div className={cn(BAR, 'sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 mt-5 rounded-2xl md:bottom-6')}>
        {faulty.size > 0 && (
          <div id="opening-faults" role="alert" className="mb-2 space-y-1 text-sm text-danger-600">
            {doNotFit.length > 0 && <p>{t('rooms.openings.doNotFit', { list: openingNames(doNotFit) })}</p>}
            {overlapping.length > 0 && <p>{t('rooms.openings.overlap', { list: openingNames(overlapping) })}</p>}
          </div>
        )}
        <Button
          block
          loading={busy}
          disabled={aiPending}
          className={cn(faulty.size > 0 && 'bg-ink-300 hover:bg-ink-300')}
          aria-disabled={faulty.size > 0 || undefined}
          aria-describedby={faulty.size > 0 ? 'opening-faults' : undefined}
          {...(lengths ? savePress : { onClick: () => void save() })}
        >
          {t('rooms.configurator.save')}
        </Button>
      </div>
      )}
      {lengths && region}
    </section>
  );
}

/** Pointer position on the grid in metres, snapped to 10 cm like a click. */
function snapToGrid(event: {
  clientX: number;
  clientY: number;
  currentTarget: SVGSVGElement;
}): Vec2 {
  const rect = event.currentTarget.getBoundingClientRect();
  const x = (((event.clientX - rect.left) / rect.width) * GRID_WIDTH) / GRID_SCALE;
  const z = (((event.clientY - rect.top) / rect.height) * GRID_HEIGHT) / GRID_SCALE;
  return [Math.round(x * 10) / 10, Math.round(z * 10) / 10];
}

function EdgeLength({ from, to, live = false }: { from: Vec2; to: Vec2; live?: boolean }) {
  const { t } = useTranslation();
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  if (length < 0.05) return null;
  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  // Offset the label to the side of the segment so it never sits on the stroke.
  const nx = -dy / (length || 1);
  const ny = dx / (length || 1);
  const x = ((from[0] + to[0]) / 2) * GRID_SCALE + nx * 20;
  const y = ((from[1] + to[1]) / 2) * GRID_SCALE + ny * 20;
  return (
    <text
      data-testid={live ? 'freeform-live-length' : 'freeform-edge-length'}
      x={x}
      y={y}
      textAnchor="middle"
      dominantBaseline="middle"
      className={cn(
        'pointer-events-none select-none text-[17px] font-semibold [paint-order:stroke] stroke-ink-50 stroke-[5]',
        live ? 'fill-emerald-700' : 'fill-ink-700',
      )}
    >
      {t('rooms.units.metres', { value: length.toFixed(2) })}
    </text>
  );
}

function FreeformGrid({
  points,
  invalidEdges,
  onClick,
}: {
  points: Vec2[];
  invalidEdges: number[];
  onClick: (event: MouseEvent<SVGSVGElement>) => void;
}) {
  const { t } = useTranslation();
  const edgeSet = new Set(invalidEdges);
  const [cursor, setCursor] = useState<Vec2 | null>(null);
  const first = points[0];
  const last = points[points.length - 1];
  const closing =
    cursor !== null &&
    first !== undefined &&
    points.length >= 3 &&
    Math.hypot(cursor[0] - first[0], cursor[1] - first[1]) <= 0.3;
  // While hovering the first corner the live segment snaps onto it, showing what a click will close.
  const target = closing ? first! : cursor;
  const onMove = (event: PointerEvent<SVGSVGElement>) => setCursor(snapToGrid(event));
  return (
    <svg
      data-testid="freeform-grid"
      viewBox={`0 0 ${GRID_WIDTH} ${GRID_HEIGHT}`}
      className="aspect-[5/4] w-full cursor-crosshair touch-none rounded-xl bg-ink-50"
      onClick={onClick}
      onPointerMove={onMove}
      onPointerDown={onMove}
      onPointerLeave={() => setCursor(null)}
      role="application"
      aria-label={t('rooms.configurator.gridLabel')}
    >
      <defs>
        <pattern id="minor-grid" width="5" height="5" patternUnits="userSpaceOnUse">
          <path d="M 5 0 L 0 0 0 5" fill="none" className="stroke-ink-100 stroke-[0.5]" />
        </pattern>
        <pattern id="major-grid" width="50" height="50" patternUnits="userSpaceOnUse">
          <rect width="50" height="50" fill="url(#minor-grid)" />
          <path d="M 50 0 L 0 0 0 50" fill="none" className="stroke-ink-300 stroke-[1]" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill="url(#major-grid)" />
      {points.map((point, index) => {
        const next = points[index + 1];
        return next ? (
          <line
            key={`edge-${index}`}
            x1={point[0] * GRID_SCALE}
            y1={point[1] * GRID_SCALE}
            x2={next[0] * GRID_SCALE}
            y2={next[1] * GRID_SCALE}
            strokeLinecap="round"
            className={cn('stroke-ink-900 stroke-[4]', edgeSet.has(index) && 'stroke-danger-600')}
          />
        ) : null;
      })}
      {points.map((point, index) => {
        const next = points[index + 1];
        return next ? <EdgeLength key={`len-${index}`} from={point} to={next} /> : null;
      })}
      {last && target && (
        <g>
          <line
            data-testid="freeform-live-line"
            x1={last[0] * GRID_SCALE}
            y1={last[1] * GRID_SCALE}
            x2={target[0] * GRID_SCALE}
            y2={target[1] * GRID_SCALE}
            strokeLinecap="round"
            strokeDasharray="8 6"
            className="pointer-events-none stroke-emerald-600 stroke-[3]"
          />
          <EdgeLength from={last} to={target} live />
        </g>
      )}
      {cursor && !closing && (
        <circle
          cx={cursor[0] * GRID_SCALE}
          cy={cursor[1] * GRID_SCALE}
          r={4}
          className="pointer-events-none fill-emerald-600/60"
        />
      )}
      {closing && first && (
        <circle
          data-testid="freeform-close-hint"
          cx={first[0] * GRID_SCALE}
          cy={first[1] * GRID_SCALE}
          r={14}
          className="pointer-events-none fill-emerald-500/20 stroke-emerald-600 stroke-[2]"
        />
      )}
      {points.map((point, index) => (
        <circle
          key={`point-${index}`}
          cx={point[0] * GRID_SCALE}
          cy={point[1] * GRID_SCALE}
          r={index === 0 ? 8 : 6}
          className="fill-emerald-500 stroke-white stroke-[2]"
        />
      ))}
      {points.length === 0 && (
        <text x="300" y="240" textAnchor="middle" className="fill-ink-500 text-[16px]">
          {t('rooms.configurator.tapCorners')}
        </text>
      )}
    </svg>
  );
}

function OpeningEditors({
  polygon,
  openings,
  setOpenings,
  onActiveChange,
  allowWindowToggle = false,
  embedded = false,
  lengthFields,
}: {
  polygon: Vec2[];
  openings: RoomOpening[];
  setOpenings: (openings: RoomOpening[]) => void;
  /** Reports the opening whose card is hovered or focused (null when none), so the plan can emphasise it. */
  onActiveChange?: (openingId: string | null) => void;
  allowWindowToggle?: boolean;
  embedded?: boolean;
  /** PRO-V2-14: lengths in the unit of the account, and the cards that block the save. Without it the fields are whole centimetres. */
  lengthFields?: { unit: LengthUnit; filled: number; faulty: ReadonlySet<string>; onRefused: (field: string, refused: boolean) => void; onSay: (sentence: string) => void };
}) {
  const { t } = useTranslation();
  const walls = wallsOf(polygon);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  // A removed card never fires blur/leave, so an id that is no longer in the list counts as nothing.
  const liveId = (id: string | null) => (id && openings.some((opening) => opening.id === id) ? id : null);
  const activeId = liveId(hoveredId) ?? liveId(focusedId);
  useEffect(() => {
    onActiveChange?.(activeId);
  }, [activeId, onActiveChange]);
  useEffect(() => () => onActiveChange?.(null), [onActiveChange]);
  const update = (index: number, patch: Partial<RoomOpening>) =>
    setOpenings(
      openings.map((opening, itemIndex) =>
        itemIndex === index ? { ...opening, ...patch } : opening,
      ),
    );
  const windowCount = openings.filter((opening) => opening.type === 'WINDOW').length;
  const hasWindow = windowCount > 0;
  const toggleWindow = () => {
    if (hasWindow) {
      // One tap removes one window (the last), so an AI draft with several windows does not lose them all at once.
      const last = openings.map((opening) => opening.type).lastIndexOf('WINDOW');
      setOpenings(openings.filter((_, itemIndex) => itemIndex !== last));
    } else {
      const wall = walls[2] ?? walls[0];
      if (!wall) return;
      const exact = Math.min(1.2, Math.max(0.3, wall.length - 0.1));
      const width = lengthFields ? roundToMm(exact) : exact;
      setOpenings([
        ...openings,
        {
          id: 'quick-window',
          wallIndex: wall.index,
          type: 'WINDOW',
          width,
          height: 1.2,
          sillHeight: 0.9,
          offset: lengthFields ? roundToMm(Math.max(0, (wall.length - width) / 2)) : Math.max(0, (wall.length - width) / 2),
          swing: 'NONE',
        },
      ]);
    }
  };

  const content = (
    <>
      {!embedded && <SectionLabel>{t('rooms.openings.title')}</SectionLabel>}
      {allowWindowToggle && (
        <Button type="button" size="sm" variant="secondary" className={cn('mt-3', lengthFields && TAP)} onClick={toggleWindow}>
          {hasWindow ? t('rooms.openings.removeWindow') : t('rooms.openings.addWindow')}
        </Button>
      )}
      <div className="mt-3 space-y-4">
        {openings.map((opening, index) => (
          <div
            key={opening.id}
            id={`opening-card-${opening.id}`}
            data-testid="opening-card"
            data-active={opening.id === activeId || undefined}
            // Below lg the plan is pinned above the cards, so a card scrolled into view must stop under it.
            className={cn(
              'scroll-mt-[calc(32vh+9rem)] space-y-3 rounded-xl border p-3 transition-colors lg:scroll-mt-28',
              opening.id === activeId
                ? 'border-emerald-600 bg-emerald-100/40 ring-1 ring-emerald-600'
                : 'border-ink-200',
              lengthFields?.faulty.has(opening.id) && 'border-danger-600 ring-1 ring-danger-600',
            )}
            onPointerEnter={() => setHoveredId(opening.id)}
            onPointerLeave={() => setHoveredId((current) => (current === opening.id ? null : current))}
            onFocus={() => setFocusedId(opening.id)}
            onBlur={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                setFocusedId((current) => (current === opening.id ? null : current));
              }
            }}
          >
            <div className="flex items-center justify-between">
              <p className="font-medium">
                {t('rooms.openings.numbered', {
                  number: index + 1,
                  type: t(`rooms.openings.${opening.type}`),
                })}
              </p>
              {(embedded || (allowWindowToggle && opening.type === 'WINDOW' && windowCount > 1)) && (
                <button
                  type="button"
                  aria-label={t('rooms.openings.remove')}
                  onClick={() =>
                    setOpenings(openings.filter((_, itemIndex) => itemIndex !== index))
                  }
                  className={cn('flex size-8 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10', lengthFields && 'size-11')}
                >
                  <Trash2 className="size-4" aria-hidden />
                </button>
              )}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Select
                label={t('rooms.openings.wall')}
                value={opening.wallIndex}
                onChange={(event) =>
                  update(index, { wallIndex: Number(event.target.value), offset: 0 })
                }
              >
                {walls.map((wall) => (
                  <option key={wall.index} value={wall.index}>
                    {t('rooms.openings.wallNumber', { number: wall.index + 1 })}
                  </option>
                ))}
              </Select>
              {lengthFields && (
                <>
                  <LengthField
                    key={`width-${lengthFields.filled}`}
                    name={`${opening.id}-width`}
                    label={(shown) => t('rooms.lengths.openingWidth', { unit: shown })}
                    // The page before PRO-V2-14 took any number: a kept draft can hold a width no room is saved with. It is said here.
                    value={opening.width >= OPENING_WIDTH_M.min && opening.width <= OPENING_WIDTH_M.max ? opening.width : null}
                    text={String(Number((opening.width * 100).toFixed(4)))}
                    unit={lengthFields.unit}
                    {...OPENING_WIDTH_M}
                    onCommit={(metres) => {
                      update(index, { width: metres });
                      return undefined;
                    }}
                    onRefused={lengthFields.onRefused}
                    onSay={lengthFields.onSay}
                  />
                  <LengthField
                    // Another wall puts the opening at its start: what was typed for the old one goes.
                    key={`offset-${lengthFields.filled}-${opening.wallIndex}`}
                    name={`${opening.id}-offset`}
                    label={(shown) => t('rooms.lengths.openingOffset', { unit: shown })}
                    value={opening.offset}
                    unit={lengthFields.unit}
                    min={0}
                    max={MAX_WALL_M}
                    onCommit={(metres) => {
                      update(index, { offset: metres });
                      return undefined;
                    }}
                    onRefused={lengthFields.onRefused}
                    onSay={lengthFields.onSay}
                  />
                </>
              )}
              {!lengthFields && <Field
                label={t('rooms.openings.width')}
                type="number"
                inputMode="decimal"
                min="30"
                max="600"
                value={Math.round(opening.width * 100)}
                onChange={(event) => update(index, { width: Number(event.target.value) / 100 })}
              />}
              {!lengthFields && <Field
                label={t('rooms.openings.offset')}
                type="number"
                inputMode="decimal"
                min="0"
                value={Math.round(opening.offset * 100)}
                onChange={(event) => update(index, { offset: Number(event.target.value) / 100 })}
              />}
              {opening.type === 'DOOR' && (
                <Select
                  label={t('rooms.openings.swing')}
                  value={opening.swing}
                  onChange={(event) =>
                    update(index, { swing: event.target.value as SwingDirection })
                  }
                >
                  {SWINGS.map((swing) => (
                    <option key={swing} value={swing}>
                      {t(`rooms.openings.swings.${swing}`)}
                    </option>
                  ))}
                </Select>
              )}
            </div>
          </div>
        ))}
      </div>
    </>
  );
  return embedded ? <div className="mt-4">{content}</div> : <Card className="p-4">{content}</Card>;
}
