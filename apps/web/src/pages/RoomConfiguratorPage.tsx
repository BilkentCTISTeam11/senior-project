import { RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { type MouseEvent, type PointerEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import {
  ensureCounterClockwise,
  findFreeOffsetOnWall,
  offsetAtPoint,
  polygonArea,
  validatePolygon,
  wallsOf,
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
import { PageHeader } from '../components/ui/PageHeader';
import { cn } from '../lib/cn';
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
import { clearRoomDraft, readRoomDraft, writeRoomDraft, type RoomDraft } from '../rooms/roomDraft';
import { useNewRoomDesign } from '../rooms/useNewRoomDesign';

type Mode = 'quick' | 'freeform';
const SWINGS: SwingDirection[] = ['INWARD_LEFT', 'INWARD_RIGHT', 'OUTWARD_LEFT', 'OUTWARD_RIGHT'];
const GRID_WIDTH = 600;
const GRID_HEIGHT = 480;
const GRID_SCALE = 50;
/** Keeps the pinned plan compact: about a quarter of the screen on phones/tablets, the viewport minus chrome on desktop. */
const PLAN_SVG_CLASS = 'max-h-[28vh] w-auto lg:max-h-[calc(100vh-14rem)]';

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
  const [restored] = useState(() => readRoomDraft(userId));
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

  const width = Number(widthCm) / 100;
  const depth = Number(depthCm) / 100;
  const ceiling = Number(ceilingCm) / 100;
  const quickPolygon: Vec2[] = [
    [0, 0],
    [width || 1, 0],
    [width || 1, depth || 1],
    [0, depth || 1],
  ];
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
  const busy = createRect.isPending || createPolygon.isPending || roomDesign.pending;

  const setActiveMode = (next: Mode) => {
    setMode(next);
    setError(undefined);
    setFieldError('');
  };

  /** Fills the form from a draft. Nothing is saved: the user edits and presses the normal save button. */
  const applyDraft = ({ draft }: AiRoomDraftResponse) => {
    const body = draft.body;
    const openings: RoomOpening[] = body.openings.map((opening, index) => ({
      ...opening,
      id: aiOpeningId(index),
    }));
    const next = {
      name: body.name,
      ceilingCm: String(Math.round(body.ceilingHeight * 100)),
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
      next.widthCm = String(Math.round(draft.body.width * 100));
      next.depthCm = String(Math.round(draft.body.depth * 100));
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
    setFreeformOpenings([]);
    setSelectedEdge(undefined);
    if (closed) setClosed(false);
    else setPoints((current) => current.slice(0, -1));
  };

  const clearPoints = () => {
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
    if (!freeformDoc || freeformOpenings.length >= 20) return;
    const wall = wallsOf(freeformDoc.floorPolygon)[edgeIndex];
    if (!wall) return;
    const openingWidth = Math.min(
      openingTool === 'DOOR' ? 0.9 : 1.2,
      Math.max(0.3, wall.length - 0.1),
    );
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
      id: `opening-${Date.now()}-${freeformOpenings.length}`,
      wallIndex: edgeIndex,
      type: openingTool,
      width: openingWidth,
      height: openingTool === 'DOOR' ? 2.1 : 1.2,
      sillHeight: openingTool === 'DOOR' ? 0 : 0.9,
      offset,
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
    setError(undefined);
    setFieldError('');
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
      setFieldError(t('rooms.validation.polygon'));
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
    }
  };

  if (roomDesign.retry) return roomDesign.retry;

  return (
    <section className="mx-auto max-w-4xl pb-4">
      <PageHeader title={t('rooms.configurator.title')} back="/rooms/new" />
      {restored && !error && (
        <Alert className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <span>{t('rooms.configurator.draftRestored')}</span>
          <Button size="sm" variant="secondary" disabled={busy || aiPending} onClick={onStartOver}>{t('rooms.configurator.startOver')}</Button>
        </Alert>
      )}
      {aiEnabled && (
        <AiRoomDraftCard
          autoFocus={search.get('ai') === '1'}
          dirty={formSignature !== filledSignature}
          onApply={applyDraft}
          structures={structureState.items}
          droppedStructures={structureState.dropped}
          hiddenStructures={structureState.hidden}
          structuresMode={draftStructures?.mode ?? mode}
          onPendingChange={setAiPending}
        />
      )}
      <fieldset
        disabled={aiPending}
        inert={aiPending}
        aria-busy={aiPending}
        className="m-0 min-w-0 border-0 p-0"
      >
      <div
        className="mb-4 flex gap-2"
        role="tablist"
        aria-label={t('rooms.configurator.modesLabel')}
      >
        <Chip
          role="tab"
          active={mode === 'quick'}
          aria-selected={mode === 'quick'}
          onClick={() => setActiveMode('quick')}
        >
          {t('rooms.configurator.quick')}
        </Chip>
        <Chip
          role="tab"
          active={mode === 'freeform'}
          aria-selected={mode === 'freeform'}
          onClick={() => setActiveMode('freeform')}
        >
          {t('rooms.configurator.freeform')}
        </Chip>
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
                onEdgeClick={addOpening}
                onDimensionClick={selectDimension}
                numberOpenings
                activeOpeningId={activeOpening}
                onOpeningClick={focusOpeningCard}
                className={PLAN_SVG_CLASS}
              />
            </div>
          ) : (
            <FreeformGrid points={points} invalidEdges={invalidEdges} onClick={handleGridClick} />
          )}
          {/* Below lg the pinned plan stays short: the type picker and the undo/clear buttons share one row. */}
          <div className="max-lg:flex max-lg:items-center max-lg:gap-2">
          {mode === 'freeform' && closed && freeformDoc && (
            // The type picker lives with the plan (which stays pinned), so a door or window can be picked and tapped
            // onto a wall while the opening cards are scrolled far below.
            <div data-testid="opening-tools" className="mt-3 flex items-center gap-2 max-lg:mt-3">
              <span className="text-sm text-ink-500">{t('rooms.openings.toolLabel')}</span>
              <Chip
                active={openingTool === 'DOOR'}
                onClick={() => {
                  setOpeningTool('DOOR');
                  setOpeningNotice(null);
                }}
              >
                {t('rooms.openings.DOOR')}
              </Chip>
              <Chip
                active={openingTool === 'WINDOW'}
                onClick={() => {
                  setOpeningTool('WINDOW');
                  setOpeningNotice(null);
                }}
              >
                {t('rooms.openings.WINDOW')}
              </Chip>
            </div>
          )}
          {mode === 'freeform' && (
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
        </div>

        <div className="space-y-5">
          <div className="space-y-4">
            <Field
              label={t('rooms.fields.name')}
              value={name}
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
            />
            {mode === 'quick' && (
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
            <Field
              label={t('rooms.fields.ceiling')}
              type="number"
              inputMode="decimal"
              min="200"
              max="600"
              value={ceilingCm}
              onChange={(event) => setCeilingCm(event.target.value)}
            />
            {mode === 'freeform' && selectedEdge !== undefined && (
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
      <div className="sticky bottom-[calc(4.25rem+env(safe-area-inset-bottom))] z-20 mt-5 rounded-2xl bg-ink-50/95 p-3 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur md:bottom-6">
        <Button block loading={busy} disabled={aiPending} onClick={() => void save()}>
          {t('rooms.configurator.save')}
        </Button>
      </div>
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
}: {
  polygon: Vec2[];
  openings: RoomOpening[];
  setOpenings: (openings: RoomOpening[]) => void;
  /** Reports the opening whose card is hovered or focused (null when none), so the plan can emphasise it. */
  onActiveChange?: (openingId: string | null) => void;
  allowWindowToggle?: boolean;
  embedded?: boolean;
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
      const width = Math.min(1.2, Math.max(0.3, wall.length - 0.1));
      setOpenings([
        ...openings,
        {
          id: 'quick-window',
          wallIndex: wall.index,
          type: 'WINDOW',
          width,
          height: 1.2,
          sillHeight: 0.9,
          offset: Math.max(0, (wall.length - width) / 2),
          swing: 'NONE',
        },
      ]);
    }
  };

  const content = (
    <>
      {!embedded && <SectionLabel>{t('rooms.openings.title')}</SectionLabel>}
      {allowWindowToggle && (
        <Button type="button" size="sm" variant="secondary" className="mt-3" onClick={toggleWindow}>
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
                  className="flex size-8 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10"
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
              <Field
                label={t('rooms.openings.width')}
                type="number"
                inputMode="decimal"
                min="30"
                max="600"
                value={Math.round(opening.width * 100)}
                onChange={(event) => update(index, { width: Number(event.target.value) / 100 })}
              />
              <Field
                label={t('rooms.openings.offset')}
                type="number"
                inputMode="decimal"
                min="0"
                value={Math.round(opening.offset * 100)}
                onChange={(event) => update(index, { offset: Number(event.target.value) / 100 })}
              />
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
