import { ArrowLeft, DoorOpen, Download, Edit3, MapPinned, MoreHorizontal, X } from 'lucide-react';
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { defaultPlanLevel, homePlan, homeViewAngle, polygonArea, sessionBlocks, type SpaceVoid } from '@keyif/scene-engine';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { TabPanel, Tabs } from '../components/ui/Tabs';
import { placementSearch } from '../editor/usePlaceProduct';
import { PerfMeter } from '../embed/PerfMeter';
import { toErrorText } from '../lib/errorText';
import { cn } from '../lib/cn';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { ExteriorCard, useExteriorDraft, type ExteriorDraft } from '../rooms/ExteriorCard';
import { exteriorSkinWanted } from '../rooms/exteriorFlag';
import { AreaTableCard } from '../rooms/AreaTableCard';
import { OverlapCard } from '../rooms/OverlapCard';
import { PlanExportDialog } from '../rooms/PlanExportDialog';
import { useCeilingPlanLoader } from '../rooms/planRooms.api';
import { HomePlacementPanel, PageLeaveGuard, PlacementConfirm } from '../rooms/HomePlacementPanel';
import { HomeDesignsCard } from '../rooms/HomeDesignsCard';
import { HomePlanSvg } from '../rooms/HomePlanSvg';
import { useZoneEditor } from '../rooms/useZoneEditor';
import { ZonePanel } from '../rooms/ZonePanel';
import { StairEditorPanel, type StairEditorCloseReason } from '../rooms/StairEditorPanel';
import { stairCardVisible, StairsCard } from '../rooms/StairsCard';
import { handleHomeChanged, invalidateAfterHomeRename, renameHome, renameHomeLevel, useHome, useHomeContents, type HomeDetail } from '../rooms/homes.api';
import { useOverviewContents } from '../rooms/overviewContents';
import { pageOverviewHome } from '../rooms/overviewHome';
import { useHomeSpaceVoids } from '../rooms/placementView';
import { leaveWalkParams, walkChangeParams, walkFromParams, type WalkRequest } from '../rooms/homeWalkUrl';
import {
  mergeStageParams, parseStageParams,
  type OverviewHome, type OverviewState,
} from '../rooms/overviewStage';
import { useDesigns, useUpdateRoom } from '../rooms/rooms.api';
import { useOpenRoom } from '../rooms/useOpenRoom';

type Dialog = { kind: 'home' | 'level' | 'room'; name: string; roomId?: string } | null;
const TABS = 'home-levels';
const VIEWS = 'home-view';
/** E31: the 3D view's extra level tab ("Tümü"): every level at once. A level tab shows that level alone. */
const ALL_LEVELS = 'all-levels';
// three.js and R3F load only when the 3D view is first opened (they stay out of the rooms chunk).
const HomeDollhouse = lazy(() => import('../rooms/HomeDollhouse'));
const HomeOverview = lazy(() => import('../rooms/HomeOverview'));

type View = 'overview' | 'plan' | '3d';

/** P3-3b: the web home page — level tabs, the 2D plan, the level's rooms and a panel for the selected room. */
export function HomeDetailPage() {
  const { t, i18n } = useTranslation();
  const { id } = useParams();
  const location = useLocation();
  const queryClient = useQueryClient();
  const place = placementSearch(new URLSearchParams(location.search).get('place') ?? (location.state as { placeProductId?: string } | null)?.placeProductId);
  const query = useHome(id);
  const home = query.data;
  const updateRoom = useUpdateRoom();
  const { open, dialog: openDialog, ready: designsReady } = useOpenRoom();
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pickedView, setPickedView] = useState<View | null>(null);
  const [searchParams, setSearchParams] = useSearchParams();
  const [menuOpen, setMenuOpen] = useState(false);
  const [seenStage, setSeenStage] = useState('');
  const designs = useDesigns();
  /** E31: "Tümü" — the 3D view draws every level; otherwise the chosen level alone (the owner: two floors only when asked for). */
  const [allLevels, setAllLevels] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  /** P3-8c-1: the plan export dialog, and the level marked ±0,00 (null = the entrance level), shared with the area table. */
  const [exportOpen, setExportOpen] = useState(false);
  const loadCeiling = useCeilingPlanLoader(`/homes/${id ?? ''}`);
  const [zeroLevelId, setZeroLevelId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [stairEdit, setStairEdit] = useState<{ connectionId: string | null } | null>(null);
  const [stairGone, setStairGone] = useState(false);
  // P3-3d: the layout mode (rooms placed by hand on the plan); `placingDirty` = it holds unsaved changes; `pendingView` = a view switch it asked about.
  const [placing, setPlacing] = useState(false);
  const [placingDirty, setPlacingDirty] = useState(false);
  // P3-5 5b: the session key of the pending block the layout mode places; null = the ordinary single-room layout mode.
  const [placeBlock, setPlaceBlock] = useState<string | null>(null);
  const [pendingView, setPendingView] = useState<View | null>(null);
  // P3-9: the unsaved "Dış görünüm" draft lives here (not in the card) so it survives a change of view and the overview can preview it live.
  // The card and its only preview (the overview's exterior skin) are behind the SAME flag (`exteriorSkinWanted`), read once here and handed to both.
  const exteriorOn = exteriorSkinWanted(searchParams.toString());
  const exterior = useExteriorDraft(home, exteriorOn);
  const [leaveOpen, setLeaveOpen] = useState(false); // the page's leave prompt is showing (the layout panel pauses its keys meanwhile)
  const panelRef = useRef<HTMLElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);

  /** `returnTo`: where focus goes when the dialog closes, for an opener that unmounts when it is used (a menu item). */
  const openRename = (next: NonNullable<Dialog>, returnTo?: HTMLElement | null) => {
    trigger.current = returnTo ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setError(undefined);
    setDialog(next);
  };
  const closeRename = () => {
    setError(undefined);
    setDialog(null);
  };
  // Closing a rename dialog returns focus to the button that opened it.
  useEffect(() => {
    if (!dialog && trigger.current) {
      trigger.current.focus();
      trigger.current = null;
    }
  }, [dialog]);
  // A reload after a conflict clears the "changed" banner.
  useEffect(() => { setError((e: unknown) => (e === 'changed' && !dialog ? undefined : e)); }, [query.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps, react-hooks/set-state-in-effect

  useEffect(() => {
    if (!home) return;
    const previous = document.title;
    document.title = home.name;
    return () => { document.title = previous; };
  }, [home?.name]); // eslint-disable-line react-hooks/exhaustive-deps

  const levels = useMemo(() => [...(home?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home?.levels]);
  const levelId = home && (picked && home.levels.some((l) => l.id === picked) ? picked : defaultPlanLevel(home));
  const level = levels.find((l) => l.id === levelId);
  // P3-6q: the gallery voids are derived once per saved version and given to every plan and table below.
  const voids = useHomeSpaceVoids(home);
  const plan = useMemo(() => (home && levelId ? homePlan(home, levelId, { voids }) : null), [home, levelId, voids]);
  // The plan and the 3D default camera are aligned to the walls: one angle per home.
  const viewAngle = useMemo(() => (home ? homeViewAngle(home) : 0), [home?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedSpace = home?.spaces.find((s) => s.id === selected);
  // The 3D view draws lower levels too, so a selected room may sit on another level than the tab.
  const selectedPlan = useMemo(
    () => (home && selectedSpace && selectedSpace.levelId !== levelId ? homePlan(home, selectedSpace.levelId, { voids }) : plan),
    [home, selectedSpace, levelId, plan, voids],
  );
  const selectedRoom = selectedPlan?.rooms.find((r) => r.spaceId === selected && !r.invalid);

  // P3-3e: the overview is the first tab and the default when the home has rooms to draw; its stage lives in the URL.
  const overviewHome = useMemo(() => (home ? pageOverviewHome(home, viewAngle) : null), [home, viewAngle]);
  const hasOverview = !!overviewHome && overviewHome.rooms.length > 0;
  const view: View = pickedView === 'overview' && !hasOverview ? 'plan' : pickedView ?? (hasOverview ? 'overview' : 'plan');
  const stage = useMemo(() => (overviewHome ? parseStageParams(searchParams, overviewHome) : null), [overviewHome, searchParams]);
  const walk = useMemo(() => walkFromParams(searchParams), [searchParams]);
  // P3-4 S6: zone management of the selected room (drawing only on the plan view, outside the layout and stair modes).
  const zoneEditor = useZoneEditor({ home, spaceId: selected, canDraw: view === 'plan' && !placing && !stairEdit });
  const showAll = view === '3d' && allLevels && levels.length >= 2;
  // P3-3e-3 S3: the furniture boxes. `?boxes=0` turns them off (the A/B fps check); the classic 3D tab asks for the level it shows (the top
  // level in "Tümü"), only while that tab is open; the overview asks by its stage (see `OverviewTab`).
  const boxesOn = searchParams.get('boxes') !== '0';
  const dollhouseLevel = view === '3d' ? (showAll ? levels[levels.length - 1]?.id : levelId) ?? null : null;
  const dollhouseContents = useHomeContents(home?.id, dollhouseLevel, boxesOn && view === '3d').data ?? undefined;
  // "Tümü": the room list names the rooms of every level, lowest first.
  const allRooms = useMemo(() => (home && showAll ? levels.flatMap((l) => homePlan(home, l.id, { voids }).rooms) : null), [home, showAll, levels, voids]);
  // A stage change is a history entry (browser back goes one stage up); room to room replaces the entry. Other params and the router
  // state (the `place` intent can arrive in it) are kept.
  // The room menu belongs to one stage: it closes when the stage or the room changes, whatever caused it (browser back or forward too).
  const stageKey = stage ? `${stage.stage}|${stage.levelId}|${stage.spaceId}` : '';
  if (seenStage !== stageKey) {
    setSeenStage(stageKey);
    setMenuOpen(false);
  }
  const goStage = useCallback((next: OverviewState) => {
    if (!stage) return;
    const same = next.stage === stage.stage && next.levelId === stage.levelId && next.spaceId === stage.spaceId;
    if (same && !walk) return;
    setMenuOpen(false);
    // P3-7 S11d: a stage change leaves the walk (no stale `walk=1` / `at` on a stage address).
    setSearchParams(leaveWalkParams(mergeStageParams(searchParams, next)), { replace: stage.stage === 'room' && next.stage === 'room', state: location.state });
  }, [stage, searchParams, setSearchParams, location.state, walk]);
  // P3-7 S11d: the walk lives in the address (`walk=1`, `at`). Entering is a history entry (back leaves the walk); a teleport replaces it; leaving
  // deletes both and may land on a stage in the same step.
  const goWalk = useCallback((next: WalkRequest | null, exitTo?: OverviewState) => {
    setMenuOpen(false);
    setSearchParams(walkChangeParams(searchParams, next, exitTo), { replace: next !== null && walk !== null, state: location.state });
  }, [searchParams, setSearchParams, location.state, walk]);

  // Moving focus to the panel when it opens keeps a keyboard user from tabbing through the whole plan and list.
  // (Not in the layout mode: there the keyboard stays on the plan, where the arrow keys nudge the selected room.)
  useEffect(() => { if (selectedRoom && !placing) panelRef.current?.focus(); }, [selectedRoom?.spaceId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (query.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (!home || !plan || !level || !levelId) {
    const gone = isApiError(query.error) && (query.error.statusCode === 404 || query.error.statusCode === 403);
    return (
      <section className="space-y-4">
        <Link to={`/rooms${place}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{t('homes.back')}</Link>
        {gone ? <Alert tone="danger">{t('homes.notFound')}</Alert> : (
          <Alert tone="danger">
            <div className="flex items-center justify-between gap-3">
              <span>{t('common.error')}</span>
              <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
            </div>
          </Alert>
        )}
      </section>
    );
  }

  const fmtArea = (n: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  const typeOf = (room: { roomType: string | null; kind: string }) => (room.roomType ? t(`roomType.${room.roomType}`) : t(`homes.kind.${room.kind}`));
  const linkCount = (spaceId: string) => home.connections.filter((c) => !c.stale && c.spaceBId && (c.spaceAId === spaceId || c.spaceBId === spaceId)).length;

  // P3-5 5b: the scans that still wait to be placed (unplaced rooms with a session pose), one block per scan session.
  const blocks = sessionBlocks(home.spaces);
  /** "Yerleştir": the plan view on the lowest level the block's rooms are on, in block mode. */
  const startBlock = (key: string) => {
    const block = blocks.find((b) => b.key === key);
    const first = levels.find((l) => block?.members.some((m) => m.levelId === l.id));
    setPickedView('plan');
    if (first) setPicked(first.id);
    setAllLevels(false);
    setSelected(null);
    setPlaceBlock(key);
    setPlacing(true);
  };

  const closePanel = () => {
    const spaceId = selected;
    setSelected(null);
    if (spaceId) [...(planRef.current?.querySelectorAll<SVGElement>('[data-space-id]') ?? [])].find((el) => el.getAttribute('data-space-id') === spaceId)?.focus();
  };

  const submit = async () => {
    if (!dialog) return;
    setError(undefined);
    setBusy(true);
    const name = dialog.name.trim();
    try {
      if (dialog.kind === 'home') {
        await renameHome(home.id, name, home.updatedAt);
        await invalidateAfterHomeRename(queryClient);
      } else if (dialog.kind === 'level') {
        await renameHomeLevel(home.id, levelId, name, home.updatedAt);
        await invalidateAfterHomeRename(queryClient);
      } else if (dialog.roomId) {
        await updateRoom.mutateAsync({ id: dialog.roomId, input: { name } });
      }
      closeRename();
    } catch (e) {
      if (handleHomeChanged(queryClient, home.id, e)) setError('changed');
      else setError(e);
    } finally {
      setBusy(false);
    }
  };

  const listRooms = allRooms ?? plan.rooms;
  const overviewListRooms = view === 'overview' ? home.levels.flatMap((l) => homePlan(home, l.id, { voids }).rooms) : [];
  const tabItems = [...levels.map((l) => ({ id: l.id, label: l.name })), ...(view === '3d' ? [{ id: ALL_LEVELS, label: t('homes.dollhouse.allLevels') }] : [])];
  const tabValue = showAll ? ALL_LEVELS : levelId;
  const viewTabs = (
    <Tabs
      tabs={[
        ...(hasOverview ? [{ id: 'overview', label: t('homes.overview.tab') }] : []),
        { id: 'plan', label: t('homes.dollhouse.tabPlan') },
        { id: '3d', label: t('homes.dollhouse.tab3d') },
      ]}
      value={view}
      onChange={(next) => {
        // Leaving the plan ends the layout mode; with unsaved changes it asks first.
        if (placing && next !== 'plan') {
          if (placingDirty) { setPendingView(next as View); return; }
          setPlacing(false);
          setPlaceBlock(null);
        }
        setPickedView(next as View);
      }}
      label={t('homes.dollhouse.views')}
      idPrefix={VIEWS}
    />
  );
  /** The stairs card and the rooms list: shared by the plan tab (a room click selects it) and the overview tab (a room click opens its stage). */
  const listsOf = (rooms: typeof listRooms, onPick: (room: (typeof listRooms)[number]) => void, showPlacing: boolean, selectedId: string | null) => (
    <>
      {stairGone && <Alert tone="danger" className="mt-3">{t('homes.stairs.gone')}</Alert>}
      {stairCardVisible(home) && !showPlacing && <StairsCard home={home} onAdd={() => { setStairGone(false); setStairEdit({ connectionId: null }); }} onEdit={(connectionId) => { setStairGone(false); setStairEdit({ connectionId }); }} />}
      <h2 className="mt-5 text-sm font-semibold">{t('homes.roomsHeading')}</h2>
      {rooms.length === 0 ? (
        <p className="mt-2 text-sm text-ink-500">{t('homes.noRooms')}</p>
      ) : (
        <ul className="mt-2 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white" data-testid="home-room-list">
          {rooms.map((room) => {
            const links = linkCount(room.spaceId);
            return (
              <li key={room.spaceId}>
                <button
                  type="button"
                  disabled={room.invalid}
                  aria-pressed={room.spaceId === selectedId}
                  onClick={() => onPick(room)}
                  className={cn('flex w-full items-center gap-3 p-3 text-left hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:text-ink-500', room.spaceId === selectedId && 'bg-copper-100')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{room.name}</span>
                    <span className="block text-xs text-ink-500">
                      {room.invalid
                        ? t('homes.invalidRoom')
                        : [typeOf(room), t('homes.areaNet', { area: fmtArea(room.netArea) }), links > 0 ? t('homes.doorLinks', { count: links }) : '', room.placed ? '' : t('homes.plan.notPlaced')].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
  const content = (
    <>
      <TabPanel idPrefix={VIEWS} id={view}>
        {view === 'plan' ? (
          <div ref={planRef}>
            {placing ? (
              <HomePlacementPanel
                home={home}
                levelId={levelId}
                viewAngle={viewAngle}
                selectedSpaceId={selected}
                onSelect={setSelected}
                onClose={() => { setPlacing(false); setPlacingDirty(false); setPlaceBlock(null); }}
                onDirtyChange={setPlacingDirty}
                blockKey={placeBlock}
                pageGuard={{ open: leaveOpen }}
              />
            ) : (
              <>
                {plan.rooms.some((r) => !r.invalid && r.polygon.length >= 3) && (
                  <div className="mb-2 flex justify-end">
                    <Button size="sm" variant="secondary" data-testid="home-placement-toggle" disabled={!!stairEdit || zoneEditor.drawing} onClick={() => { setPlaceBlock(null); setPlacing(true); }}>
                      <MapPinned className="size-4" aria-hidden />{t('homes.placement.toggle')}
                    </Button>
                  </div>
                )}
                <HomePlanSvg
                  key={levelId}
                  home={home}
                  levelId={levelId}
                  selectedSpaceId={selected}
                  onSelect={zoneEditor.drawing ? undefined : setSelected}
                  onPlanPoint={zoneEditor.drawing ? zoneEditor.onPlanPoint : undefined}
                  onPlanHover={zoneEditor.drawing ? zoneEditor.onPlanHover : undefined}
                  zoneDraw={zoneEditor.overlay}
                  viewAngle={viewAngle}
                  voids={voids}
                />
              </>
            )}
          </div>
        ) : (
          <DollhouseBoundary>
            <Suspense fallback={<p className="text-ink-500">{t('common.loading')}</p>}>
              <HomeDollhouse home={home} levelId={showAll ? levels[levels.length - 1]!.id : levelId} levelMode={showAll ? 'upTo' : 'only'} outerWalls="tall" openSelected selectedSpaceId={selected} onSelect={setSelected} viewAngle={viewAngle} contents={dollhouseContents} />
            </Suspense>
          </DollhouseBoundary>
        )}
      </TabPanel>
      {listsOf(listRooms, (room) => setSelected(room.spaceId), placing, selected)}
    </>
  );

  const overview = view === 'overview' && stage && overviewHome ? (
    <OverviewTab
      home={home}
      voids={voids}
      overviewHome={overviewHome}
      stage={stage}
      goStage={goStage}
      walk={walk}
      goWalk={goWalk}
      viewAngle={viewAngle}
      boxesOn={boxesOn}
      designs={designs.data}
      designsReady={designs.isSuccess}
      openReady={designsReady}
      menuOpen={menuOpen}
      setMenuOpen={setMenuOpen}
      onDesign={open}
      onRename={(roomId, name, returnTo) => { setMenuOpen(false); openRename({ kind: 'room', name, roomId }, returnTo); }}
      exterior={exterior.value}
      skin={exteriorOn}
    />
  ) : null;

  return (
    <section
      className="space-y-4"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        if (menuOpen && !dialog) setMenuOpen(false);
        else if (selected && !dialog && !stairEdit && !zoneEditor.drawing) closePanel(); // Escape while a zone is drawn cancels the drawing only
      }}
    >
      {/* B7: link to project if home is linked to one, otherwise back to rooms */}
      {home.project ? (
        <Link to={`/projects/${home.project.id}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{home.project.name}</Link>
      ) : (
        <Link to={`/rooms${place}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{t('homes.back')}</Link>
      )}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{home.name}</h1>
          <p className="text-xs text-ink-500">
            {home.project && <Link to={`/projects/${home.project.id}`} className="text-ink-700 hover:underline">{home.project.name}</Link>}
            {home.project && ' · '}
            {t('homes.meta', { rooms: t('homes.roomCount', { count: home.spaces.length }), levels: t('homes.levelCount', { count: home.levels.length }) })}
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="secondary" disabled={placing} onClick={() => openRename({ kind: 'home', name: home.name })}>
            <Edit3 className="size-4" aria-hidden />{t('homes.renameHome')}
          </Button>
          <Button size="sm" variant="secondary" disabled={placing} onClick={() => setExportOpen(true)}>
            <Download className="size-4" aria-hidden />{t('homes.export.button')}
          </Button>
          {levels.length >= 2 && !showAll && (
            <Button size="sm" variant="ghost" disabled={placing} aria-label={t('homes.renameLevelNamed', { name: level.name })} onClick={() => openRename({ kind: 'level', name: level.name })}>
              <Edit3 className="size-4" aria-hidden />{t('homes.renameLevel')}
            </Button>
          )}
        </div>
      </div>
      {query.isError && (
        <Alert tone="danger">
          <div className="flex items-center justify-between gap-3">
            <span>{t('common.error')}</span>
            <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
          </div>
        </Alert>
      )}
      {error === 'changed' && !dialog && <Alert tone="danger">{t('homes.changed')}</Alert>}

      {!placing && <OverlapCard home={home} />}
      {!placing && blocks.length > 0 && (
        <section data-testid="home-block-card" aria-label={t('homes.block.label')} className="space-y-2 rounded-xl border border-ink-200 bg-white p-3">
          {blocks.map((b, i) => (
            <div key={b.key} data-testid={`home-block-${b.key}`} className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-sm font-medium text-ink-950">{t('homes.block.pending', { count: b.members.length })}</p>
              <Button
                size="sm"
                data-testid={`home-block-place-${b.key}`}
                disabled={!!stairEdit}
                {...(blocks.length > 1 ? { 'aria-label': t('homes.block.placeNth', { n: i + 1, count: b.members.length }) } : {})}
                onClick={() => startBlock(b.key)}
              >
                <MapPinned className="size-4" aria-hidden />{t('homes.block.place')}
              </Button>
            </div>
          ))}
        </section>
      )}
      {/* The view tabs are rendered once, above both branches, so a stage change (or a switch of view) never remounts the focused tab. */}
      {viewTabs}
      {overview ? (
        <>
          {overview}
          {/* P3-9: the exterior settings (owner's own home page only; hidden when the API has no `home-exterior@1`). Not while the layout mode runs. */}
          {!placing && <ExteriorCard home={home} ext={exterior} />}
          {/* Same lists as under the plan: the stairs card and every room of the home; a room opens its overview stage. */}
          <div data-testid="overview-lists">
            {listsOf(
              overviewListRooms,
              (room) => { const sp = home.spaces.find((x) => x.id === room.spaceId); if (sp) goStage({ stage: 'room', levelId: sp.levelId, spaceId: sp.id }); },
              false,
              stage?.stage === 'room' ? stage.spaceId : null,
            )}
          </div>
        </>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0">
            {levels.length >= 2 ? (
              <>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <Tabs
                    tabs={tabItems}
                    value={tabValue}
                    onChange={(next) => {
                      if (next === ALL_LEVELS) setAllLevels(true);
                      else { setPicked(next); setAllLevels(false); }
                      setSelected(null);
                    }}
                    label={t('homes.plan.levels')}
                    idPrefix={TABS}
                  />
                </div>
                <TabPanel idPrefix={TABS} id={tabValue}>{content}</TabPanel>
              </>
            ) : content}
          </div>
          <aside
            ref={panelRef}
            tabIndex={-1}
            aria-label={t('homes.panel.label')}
            data-testid="home-room-panel"
            className="h-fit rounded-xl border border-ink-200 bg-ink-50 p-4 outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 lg:sticky lg:top-4"
          >
            {selectedRoom && selectedSpace ? (
              <>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate text-base font-semibold">{selectedRoom.name}</h2>
                    <p className="text-xs text-ink-500">{typeOf(selectedRoom)} · {t('homes.areaNet', { area: fmtArea(selectedRoom.netArea) })}</p>
                  </div>
                  <Button size="sm" variant="ghost" aria-label={t('homes.panel.close')} onClick={closePanel}><X className="size-4" aria-hidden /></Button>
                </div>
                <div className="mt-4 flex flex-col gap-2">
                  <Button size="sm" aria-disabled={!designsReady || undefined} onClick={() => open({ id: selectedSpace.room.id, name: selectedRoom.name })}>
                    <DoorOpen className="size-4" aria-hidden />{t('homes.openInEditor')}
                  </Button>
                  <Button size="sm" variant="secondary" onClick={() => openRename({ kind: 'room', name: selectedRoom.name, roomId: selectedSpace.room.id })}>
                    <Edit3 className="size-4" aria-hidden />{t('homes.renameRoom')}
                  </Button>
                </div>
                <ZonePanel editor={zoneEditor} />
              </>
            ) : (
              <p className="text-sm text-ink-500">{t('homes.panel.empty')}</p>
            )}
          </aside>
        </div>
      )}

      {openDialog}
      {/* The ONE leave guard of the page (a router keeps one active blocker): unsaved layout and/or unsaved exterior, each with its own text. */}
      <PageLeaveGuard placementDirty={placing && placingDirty} exteriorDirty={exterior.dirty} onOpenChange={setLeaveOpen} />
      {!placing && <HomeDesignsCard homeId={home.id} />}
      {!placing && <AreaTableCard home={home} zeroLevelId={zeroLevelId} voids={voids} />}
      {exportOpen && <PlanExportDialog home={home} zeroLevelId={zeroLevelId} onZeroLevelChange={setZeroLevelId} onClose={() => setExportOpen(false)} loadCeiling={loadCeiling} />}
      {pendingView && (
        <PlacementConfirm
          title={t('homes.placement.discardTitle')}
          confirm={t('homes.placement.discardConfirm')}
          cancel={t('homes.placement.keepEditing')}
          tone="danger"
          onCancel={() => setPendingView(null)}
          onConfirm={() => { const next = pendingView; setPendingView(null); setPlacing(false); setPlacingDirty(false); setPlaceBlock(null); setPickedView(next); }}
        >
          <p>{t('homes.placement.discardBody')}</p>
        </PlacementConfirm>
      )}
      {stairEdit && (
        <StairEditorPanel
          home={home}
          connectionId={stairEdit.connectionId}
          onClose={(reason: StairEditorCloseReason) => {
            if (reason === 'gone') setStairGone(true);
            setStairEdit(null);
          }}
        />
      )}
      {dialog && (
        <div
          className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="home-dialog-title"
          onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); closeRename(); } }}
        >
          <Card className="w-full max-w-md rounded-[20px] bg-ink-50 p-5 shadow-xl">
            <h2 id="home-dialog-title" className="text-[17px] font-semibold">{t(`homes.dialogs.${dialog.kind}`)}</h2>
            <Field className="mt-4" autoFocus label={t('rooms.dialogs.name')} value={dialog.name} maxLength={80} onChange={(event) => setDialog({ ...dialog, name: event.target.value })} />
            {Boolean(error) && <Alert tone="danger" className="mt-3">{error === 'changed' ? t('homes.changed') : toErrorText(t, error)}</Alert>}
            <div className="mt-5 flex justify-end gap-2">
              <Button size="sm" variant="secondary" onClick={closeRename}>{t('common.cancel')}</Button>
              <Button size="sm" loading={busy} disabled={!dialog.name.trim()} onClick={() => void submit()}>{t('common.save')}</Button>
            </div>
          </Card>
        </div>
      )}
      {/* Dev instrumentation (P3-3e-3 S3, spec section 4): `?perf=1` shows the fps meter over the page; `?boxes=0` is its A/B switch. */}
      {searchParams.get('perf') === '1' && <PerfMeter />}
    </section>
  );
}

interface OverviewTabProps {
  home: HomeDetail;
  /** The gallery voids of `home` (derived once by the page). */
  voids: readonly SpaceVoid[];
  overviewHome: OverviewHome;
  stage: OverviewState;
  goStage: (next: OverviewState) => void;
  /** P3-7 S11d: the walk of the address and the way to change it. */
  walk: WalkRequest | null;
  goWalk: (next: WalkRequest | null, exitTo?: OverviewState) => void;
  viewAngle: number;
  /** P3-3e-3 S3: false with `?boxes=0`: the overview asks for no furniture boxes. */
  boxesOn: boolean;
  designs: { roomId: string; name: string; updatedAt: string }[] | undefined;
  designsReady: boolean;
  /** `useOpenRoom().ready`: the designs have loaded, so "no design yet" can be told from "not loaded". */
  openReady: boolean;
  menuOpen: boolean;
  setMenuOpen: (open: boolean) => void;
  onDesign: (room: { id: string; name: string }) => void;
  /** `returnTo`: the "..." button, where focus goes back to when the rename dialog closes. */
  onRename: (roomId: string, name: string, returnTo: HTMLElement | null) => void;
  /** P3-9: the exterior settings to draw (the unsaved draft, else the saved ones); `undefined` = the API has none (the overview reads the home). */
  exterior: ExteriorDraft['value'];
  /** P3-9: draw the exterior skin (the page's reading of the flag, also what shows the card). */
  skin: boolean;
}

/**
 * P3-3e C7: the overview tab — the 3D overview (outside, level, room; its navigation bar is inside it), the stair chip and the room strip on
 * a level, and the room card (name, area, design, **Tasarla**, "...") in the room stage. Single column at every width: on a phone the
 * card sits under the 3D view with the page's gutter and sticks to the bottom of the screen.
 */
function OverviewTab({ home, voids, overviewHome, stage, goStage, walk, goWalk, viewAngle, boxesOn, designs, designsReady, openReady, menuOpen, setMenuOpen, onDesign, onRename, exterior, skin }: OverviewTabProps) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  // P3-3e-3 S3: the furniture boxes of the chosen level; nothing is asked outside (the building stage loads no interiors).
  const contents = useOverviewContents(home.id, stage, boxesOn);
  const levelOf = (id: string | null) => home.levels.find((l) => l.id === id);
  /** `homePlan`'s net area (P3-8c); the polygon area when the plan does not carry the room. */
  const netAreas = useMemo(() => {
    const byRoom = new Map<string, number>();
    for (const l of home.levels) for (const r of homePlan(home, l.id, { voids }).rooms) byRoom.set(r.spaceId, r.netArea);
    return byRoom;
  }, [home, voids]);
  const netAreaOf = (s: HomeDetail['spaces'][number]) =>
    netAreas.get(s.id) ?? polygonArea(s.room.floorPolygon.map((p) => [p[0], p[1]] as [number, number]));
  const level = stage.stage === 'out' ? undefined : levelOf(stage.levelId);
  const drawable = new Set(overviewHome.rooms.map((r) => r.spaceId));
  const levelRooms = level ? home.spaces.filter((s) => s.levelId === level.id && drawable.has(s.id)) : [];
  const roomName = (s: HomeDetail['spaces'][number]) => s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`));
  const space = stage.stage === 'room' ? home.spaces.find((s) => s.id === stage.spaceId) : undefined;
  const latest = space ? [...(designs ?? [])].filter((d) => d.roomId === space.room.id).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] : undefined;
  // The stairs of this level lead to another level: one chip per other level.
  const stairTargets = level
    ? [...new Set((overviewHome.stairs ?? []).flatMap((s) => (s.lowerLevelId === level.id ? [s.upperLevelId] : s.upperLevelId === level.id ? [s.lowerLevelId] : [])))]
        .map((id) => levelOf(id))
        .filter((l): l is HomeDetail['levels'][number] => !!l && overviewHome.rooms.some((r) => r.levelId === l.id))
    : [];
  const announce = stage.stage === 'out' ? t('homes.overview.announceOut') : stage.stage === 'level' ? t('homes.overview.announceLevel', { name: level?.name ?? '' }) : t('homes.overview.announceRoom', { name: space ? roomName(space) : '' });
  const cardRef = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  // A stage change moves focus to the navigation bar (outside, level: `HomeOverview` does it, `focusNav`) or the room card: the control
  // that was used (a level button, a chip) is gone or no longer the point. Not on the first render, and not when the tab was opened.
  const stageKey = `${stage.stage}|${stage.levelId}|${stage.spaceId}`;
  const seenKey = useRef(stageKey);
  useEffect(() => {
    if (seenKey.current === stageKey) return;
    seenKey.current = stageKey;
    if (stage.stage === 'room') cardRef.current?.focus();
  }, [stageKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // The menu closed without anything taking the focus (Escape, a second press on the button): it goes back to the button.
  const wasOpen = useRef(menuOpen);
  useEffect(() => {
    if (wasOpen.current && !menuOpen && (!document.activeElement || document.activeElement === document.body)) menuButton.current?.focus();
    wasOpen.current = menuOpen;
  }, [menuOpen]);
  const chip = 'inline-flex min-h-11 shrink-0 items-center rounded-full border border-ink-200 bg-white px-3 text-sm font-medium text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-emerald-600';

  return (
    <div className="min-w-0" data-testid="home-overview-tab">
      <TabPanel idPrefix={VIEWS} id="overview">
        {/* Announces where the overview is (the 3D view says nothing to a screen reader). */}
        <p role="status" aria-live="polite" data-testid="overview-announce" className="sr-only">{announce}</p>
        <div className="mt-3">
          <DollhouseBoundary>
            <Suspense fallback={<p className="text-ink-500">{t('common.loading')}</p>}>
              <HomeOverview home={home} state={stage} onStateChange={goStage} viewAngle={viewAngle} focusNav contents={contents} exterior={exterior} skin={skin} walk={walk} onWalk={goWalk} />
            </Suspense>
          </DollhouseBoundary>
        </div>

        {stage.stage === 'level' && level && (
          <section className="mt-3 space-y-2" data-testid="overview-level-panel">
            {stairTargets.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {stairTargets.map((target) => (
                  <button key={target.id} type="button" data-testid="overview-stair-chip" className={chip} onClick={() => goStage({ stage: 'level', levelId: target.id, spaceId: null })}>
                    {t('homes.overview.stairTo', { name: target.name })}
                  </button>
                ))}
              </div>
            )}
            <h2 className="text-sm font-semibold">{t('homes.overview.levelRooms')}</h2>
            <ul className="-mx-1 flex max-h-16 gap-2 overflow-x-auto overflow-y-hidden px-1 pb-1" data-testid="overview-strip">
              {levelRooms.map((s) => (
                <li key={s.id}>
                  <button type="button" className={chip} onClick={() => goStage({ stage: 'room', levelId: s.levelId, spaceId: s.id })}>{roomName(s)}</button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {stage.stage === 'room' && space && (
          <aside
            ref={cardRef}
            tabIndex={-1}
            aria-label={t('homes.overview.cardLabel')}
            data-testid="overview-room-card"
            className="mt-3 rounded-xl border border-ink-200 bg-white p-3 outline-none"
          >
            {/* Only this row sticks to the bottom of a phone screen; the design line and the strip scroll with the page. */}
            <div data-testid="overview-room-actions" className="flex items-center gap-2 max-lg:sticky max-lg:bottom-2 max-lg:z-10 max-lg:rounded-xl max-lg:border max-lg:border-ink-200 max-lg:bg-white max-lg:p-2 max-lg:shadow-lg">
              <div className="min-w-0 flex-1">
                <h2 data-testid="overview-room-name" className="truncate text-base font-semibold">{roomName(space)}</h2>
                <p className="truncate text-xs text-ink-500">
                  {space.roomType ? t(`roomType.${space.roomType}`) : t(`homes.kind.${space.kind}`)} · {t('homes.areaNet', { area: fmt(netAreaOf(space)) })}
                </p>
              </div>
              <Button data-testid="overview-design" aria-disabled={!openReady || undefined} onClick={() => onDesign({ id: space.room.id, name: roomName(space) })}>
                <DoorOpen className="size-4" aria-hidden />{t('homes.overview.design')}
              </Button>
              <div className="relative">
                <Button ref={menuButton} variant="secondary" aria-label={t('homes.overview.menu')} aria-haspopup="menu" aria-expanded={menuOpen} data-testid="overview-menu" onClick={() => setMenuOpen(!menuOpen)}>
                  <MoreHorizontal className="size-4" aria-hidden />
                </Button>
                {menuOpen && (
                  <div role="menu" className="absolute bottom-full right-0 z-20 mb-2 min-w-48 rounded-xl border border-ink-200 bg-white p-1 shadow-lg">
                    <button type="button" role="menuitem" className="flex min-h-11 w-full items-center gap-2 rounded-lg px-3 text-left text-sm hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-emerald-600" onClick={() => onRename(space.room.id, roomName(space), menuButton.current)}>
                      <Edit3 className="size-4" aria-hidden />{t('homes.renameRoom')}
                    </button>
                  </div>
                )}
              </div>
            </div>
            <p data-testid="overview-room-design" className="mt-2 min-h-5 text-sm text-ink-700">{designsReady ? latest?.name ?? t('homes.overview.noDesign') : ''}</p>
            {levelRooms.length > 1 && (
              <ul className="-mx-1 mt-2 flex max-h-16 gap-2 overflow-x-auto overflow-y-hidden px-1 pb-1" aria-label={t('homes.overview.levelRooms')} data-testid="overview-strip">
                {levelRooms.filter((s) => s.id !== space.id).map((s) => (
                  <li key={s.id}>
                    <button type="button" className={chip} onClick={() => goStage({ stage: 'room', levelId: s.levelId, spaceId: s.id })}>{roomName(s)}</button>
                  </li>
                ))}
              </ul>
            )}
          </aside>
        )}
      </TabPanel>
    </div>
  );
}
