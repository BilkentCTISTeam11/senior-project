import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useBlocker, useLocation, useParams, useSearchParams } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { defaultPlanLevel, homeViewAngle, spaceFocus, stairFocus, stairSpaceFloorY } from '@keyif/scene-engine';
import { StairParamsSchema } from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { Tabs } from '../components/ui/Tabs';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import type { LevelMode } from '../rooms/dollhouseView';
import { useHome, type HomeDetail } from '../rooms/homes.api';
import { useOverviewContents } from '../rooms/overviewContents';
import { pageOverviewHome } from '../rooms/overviewHome';
import { initialState, normalizeState, stageUp, type OverviewHome, type OverviewState } from '../rooms/overviewStage';
import type { WalkRequest } from '../rooms/homeWalkUrl';
import { throttle } from '../lib/throttle';
import { isEmbedded, onHostMessage, postToHost } from './host';
import type { HostToWeb } from './protocol';

const HomeDollhouse = lazy(() => import('../rooms/HomeDollhouse'));
const HomeOverview = lazy(() => import('../rooms/HomeOverview'));
const TABS = 'embed-home-levels';
const CAMERA_THROTTLE_MS = 100;

type StairDraft = Extract<HostToWeb, { type: 'homeStair/draft' }>;
type StairView = Extract<HostToWeb, { type: 'homeStair/view' }>;

/** P3-6h: what the editor's 3D shows before the host sends a `homeStair/view` (the host re-sends it after `ready`). */
const DEFAULT_VIEW: Pick<StairView, 'levelId' | 'mode' | 'focus'> = { levelId: null, mode: 'only', focus: 'lower' };

/**
 * P3-6g: the home with the host's draft stair applied, or null when the draft is not valid for this home (schema, spaces
 * that exist, a connection id that is a STAIR of this home). Never trusts the draft beyond that.
 */
function applyStairDraft(home: HomeDetail, draft: StairDraft): HomeDetail | null {
  const params = StairParamsSchema.safeParse(draft.params);
  if (!params.success) return null;
  if (!home.spaces.some((s) => s.id === draft.spaceAId) || !home.spaces.some((s) => s.id === draft.spaceBId)) return null;
  const row = {
    id: draft.connectionId ?? 'stair-draft', kind: 'STAIR', openingAId: null, openingBId: null,
    params: params.data as unknown as Record<string, unknown>, source: 'USER', spaceAId: draft.spaceAId, spaceBId: draft.spaceBId, stale: false,
  };
  // The lower space must sit below the upper one (the editor enforces it; a draft that breaks it is not drawn).
  if (draft.spaceAId === draft.spaceBId) return null;
  const lowerY = stairSpaceFloorY(home, draft.spaceAId);
  const upperY = stairSpaceFloorY(home, draft.spaceBId);
  if (lowerY === null || upperY === null || !(lowerY < upperY)) return null;
  if (draft.connectionId === null) {
    // A new stair over a pair that already has one replaces it (the preview must not show two stairs).
    const same = (c: HomeDetail['connections'][number]) => c.kind === 'STAIR'
      && ((c.spaceAId === draft.spaceAId && c.spaceBId === draft.spaceBId) || (c.spaceAId === draft.spaceBId && c.spaceBId === draft.spaceAId));
    const at = home.connections.findIndex(same);
    if (at < 0) return { ...home, connections: [...home.connections, row] };
    return { ...home, connections: home.connections.map((c, i) => (i === at ? row : c)).filter((c, i) => i === at || !same(c)) };
  }
  if (!home.connections.some((c) => c.id === draft.connectionId && c.kind === 'STAIR')) return null;
  return { ...home, connections: home.connections.map((c) => (c.id === draft.connectionId ? row : c)) };
}

/**
 * The 3D home in the native app's WebView (P3-3c3a). Without `editor=1` (P3-3e C8) it is the home overview (outside -> level
 * -> room) with the stage in component state, a bar with **Tasarla** and "..." in the room stage, and `homeRoom/selected` with
 * `action` to the host; Back goes one stage up before it closes the screen. A home with no drawable room, and the stair editor
 * (`editor=1`), keep the classic dollhouse. Not EmbedHost: no editor.
 */
export function EmbedHomeView() {
  const { id } = useParams();
  // Outside the app's WebView this page has no host: send the browser to the normal home page.
  return isEmbedded() ? <EmbeddedHome id={id} /> : <Navigate to={`/homes/${id ?? ''}`} replace />;
}

function EmbeddedHome({ id }: { id: string | undefined }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const query = useHome(id, Boolean(principal));
  const fetched = query.data;
  const editor = useSearchParams()[0].get('editor') === '1';
  const location = useLocation();
  const [draft, setDraft] = useState<StairDraft | null>(null);
  // P3-6h: the editor's view (level, mode, focus). Sent by the host; `levelId` is checked against the home where it is used.
  const [view, setView] = useState<Pick<StairView, 'levelId' | 'mode' | 'focus'>>(DEFAULT_VIEW);
  // Non-editor page: the "only this level" switch (the dollhouse shows every level up to the chosen one by default).
  const [onlyLevel, setOnlyLevel] = useState(false);
  // The draft is merged into the fetched home here, so a refetch keeps it (P3-6g R5). Invalid drafts change nothing.
  const candidate = useMemo(() => (editor && fetched && draft ? applyStairDraft(fetched, draft) : null), [editor, fetched, draft]);
  // An invalid newer draft keeps the last valid one on screen (no flicker mid-edit) and is not acknowledged.
  type Good = { fetched: HomeDetail; home: HomeDetail; draft: StairDraft };
  const [lastGood, setLastGood] = useState<Good | null>(null);
  if (!draft || !editor) { if (lastGood) setLastGood(null); }
  else if (candidate && fetched && lastGood?.home !== candidate) setLastGood({ fetched, home: candidate, draft });
  const shown = candidate && draft ? { home: candidate, draft } : lastGood && lastGood.fetched === fetched ? lastGood : null;
  const drafted = shown?.home ?? null;
  const shownDraft = shown?.draft ?? null;
  const home = drafted ?? fetched;
  const appliedRev = shownDraft ? shownDraft.rev : null;
  const spaceAId = shownDraft?.spaceAId, spaceBId = shownDraft?.spaceBId;
  const viewFocus = view.focus;
  const focus = useMemo(() => {
    if (!drafted || !spaceAId || !spaceBId) return null;
    if (viewFocus === 'pair') return stairFocus(drafted, { spaceAId, spaceBId });
    return spaceFocus(drafted, viewFocus === 'upper' ? spaceBId : spaceAId);
  }, [drafted, spaceAId, spaceBId, viewFocus]);
  // The stair's lower room (blue) and upper room (amber) are tinted in the editor.
  const highlight = useMemo(() => (spaceAId && spaceBId ? { lower: spaceAId, upper: spaceBId } : undefined), [spaceAId, spaceBId]);
  // Lets the host-message handler check a view's level against the latest home without re-subscribing.
  const levelIdsRef = useRef<ReadonlySet<string> | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  // The open room, readable from the host-message subscription (subscribed once) and from event handlers without a stale closure.
  const selectedRef = useRef<string | null>(null);
  const select = useCallback((spaceId: string | null) => { selectedRef.current = spaceId; setSelected(spaceId); }, []);
  // The one way the open room closes (second tap, level change, host `homeRoom/deselect`): the walls close and the host hears it once.
  // With nothing open it does nothing and says nothing, so a host that answers the report can never start a loop.
  const clearSelection = useCallback(() => {
    if (selectedRef.current === null) return;
    select(null);
    postToHost({ type: 'homeRoom/cleared' });
  }, [select]);
  const sentReady = useRef(false);
  const authenticated = useRef(false);
  const sentLogin = useRef(false);

  // The default camera is measured from the walls (like the host's plan): one angle per home.
  const viewAngle = useMemo(() => (fetched ? homeViewAngle(fetched) : 0), [fetched?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // P3-3e C8: the overview's stage lives here, not in the URL (`useBlocker` turns every navigation into a host `nav`). `null` means
  // "not moved yet": the initial state of the home. A stale or missing id is repaired against the current home.
  const overviewHome = useMemo<OverviewHome | null>(() => (!editor && fetched ? pageOverviewHome(fetched, viewAngle) : null), [editor, fetched, viewAngle]);
  const overviewOn = !!overviewHome && overviewHome.rooms.length > 0;
  const [stageState, setStageState] = useState<OverviewState | null>(null);
  const stage = useMemo(() => (overviewHome && overviewOn ? normalizeState(overviewHome, stageState ?? initialState(overviewHome)) : null), [overviewHome, overviewOn, stageState]);
  // The back handler is subscribed once; it reads the latest stage, home and the page's own path from here.
  // P3-7 S11e: the walk of a villa (the same `HomeOverview` mode as the web page; here its state is a component state, like the stage, so no
  // new bridge message is needed: Gez / Çık are inside the page and the host's Back is the existing `host/back`). Back leaves the walk first.
  const [walk, setWalk] = useState<WalkRequest | null>(null);
  const backContext = useRef<{ overviewHome: OverviewHome | null; stage: OverviewState | null; path: string; walking: boolean }>({ overviewHome: null, stage: null, path: '/', walking: false });
  useEffect(() => { backContext.current = { overviewHome, stage, path: location.pathname + location.search, walking: walk !== null }; });
  // `exitTo` is the room the walker stood in: leaving lands the overview there; a teleport (`next` set) keeps the stage.
  const onWalk = useCallback((next: WalkRequest | null, exitTo?: OverviewState) => {
    setWalk(next);
    if (!next && exitTo) setStageState(exitTo);
  }, []);

  // The page only ever shows this home: any other navigation is handed to the host instead.
  const blocker = useBlocker(true);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    postToHost({ type: 'nav', path: blocker.location.pathname + blocker.location.search });
    blocker.reset();
  }, [blocker]);

  // Like EmbeddedPanel: no principal yet means wait for the host's token; losing it (or a 401) sends the app to sign-in.
  const unauthorized = isApiError(query.error) && query.error.statusCode === 401;
  useEffect(() => {
    if (principal) authenticated.current = true;
    else if (authenticated.current) {
      authenticated.current = false;
      postToHost({ type: 'nav', path: '/login' });
    }
  }, [principal]);
  useEffect(() => {
    if (!unauthorized || sentLogin.current) return;
    sentLogin.current = true;
    postToHost({ type: 'nav', path: '/login' });
  }, [unauthorized]);

  // No in-page history. Back in the overview goes one stage up and answers with `nav` of this page's own path: the host treats a path
  // inside its prefix as a no-op that cancels its close timer, so the screen stays. At the top stage (and in every other mode) Back
  // asks the host to close the screen.
  useEffect(() => onHostMessage((message) => {
    if (message.type === 'host/back') {
      const { overviewHome: oh, stage: current, path, walking } = backContext.current;
      // The walk covers the screen: Back (Android back, iOS swipe-back) leaves it first and keeps the screen; the next Back climbs the stages.
      if (walking) { backContext.current.walking = false; setWalk(null); postToHost({ type: 'nav', path }); return; }
      const up = oh && current ? stageUp(current, oh) : null;
      if (up) { backContext.current.stage = up; setStageState(up); postToHost({ type: 'nav', path }); return; } // two quick Backs climb two stages
      setDraft(null);
      postToHost({ type: 'nav', path: '/' });
    }
    else if (message.type === 'homeRoom/deselect') clearSelection();
    else if (message.type === 'homeStair/draft' && editor) setDraft((current) => (current && message.rev < current.rev ? current : message));
    else if (message.type === 'homeStair/view' && editor) {
      // An unknown level is ignored. While the home is still loading the check waits until the level is used (see `levelId`).
      if (message.levelId !== null && levelIdsRef.current && !levelIdsRef.current.has(message.levelId)) return;
      setView({ levelId: message.levelId, mode: message.mode, focus: message.focus });
    }
  }), [editor, clearSelection]);
  // The host's home version (`homeUpdatedAt` on a draft) is newer than the cached home (the host saved a change, e.g. "Align to floor"):
  // refetch the home, once per value, so the preview never keeps an old floor height.
  const wantedAt = editor ? draft?.homeUpdatedAt : undefined;
  const refetchedFor = useRef<string | null>(null);
  const refetchHome = useRef(query.refetch);
  useEffect(() => { refetchHome.current = query.refetch; });
  useEffect(() => {
    if (!wantedAt || !fetched || fetched.updatedAt === wantedAt || refetchedFor.current === wantedAt) return;
    refetchedFor.current = wantedAt;
    void refetchHome.current();
  }, [wantedAt, fetched]);
  // Tell the host which draft revision is now on screen.
  useEffect(() => {
    if (appliedRev !== null) postToHost({ type: 'homeStair/draftApplied', rev: appliedRev });
  }, [appliedRev]);

  // The editor's arrows follow the screen: the host gets the 3B camera azimuth, throttled (the dollhouse throttles too; this is the wire's own limit).
  const cameraOut = useMemo(() => throttle((azimuth: number) => postToHost({ type: 'homeStair/camera', azimuth }), CAMERA_THROTTLE_MS), []);
  useEffect(() => () => cameraOut.cancel(), [cameraOut]);
  // 3B drag of the draft stair (editor mode): the dollhouse reports the pointer on the stair's floor plane (already one move per animation frame).
  const dragOut = useCallback((point: [number, number], phase: 'start' | 'move' | 'end' | 'cancel') => postToHost({ type: 'homeStair/drag', phase, point }), []);
  useEffect(() => {
    if (sentReady.current) return;
    sentReady.current = true;
    postToHost({ type: 'ready' });
  }, []);

  const levels = useMemo(() => [...(home?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home?.levels]);
  useEffect(() => { levelIdsRef.current = home ? new Set(home.levels.map((l) => l.id)) : null; }, [home]);
  // Editor mode: no level switch; the host's chosen level, else the drafted stair's lower level.
  const draftLevel = drafted && shownDraft ? drafted.spaces.find((sp) => sp.id === shownDraft.spaceAId)?.levelId ?? null : null;
  const viewLevel = home && view.levelId && home.levels.some((l) => l.id === view.levelId) ? view.levelId : null;
  const levelId = home && (editor && (viewLevel ?? draftLevel) ? viewLevel ?? draftLevel : picked && home.levels.some((l) => l.id === picked) ? picked : (defaultPlanLevel(home) ?? levels[0]?.id ?? null));
  const levelMode: LevelMode = editor ? view.mode : onlyLevel ? 'only' : 'upTo';
  // P3-3e-3 S3: the furniture boxes of the overview, by its stage (level and room stages only, the chosen level); the data is only passed
  // through, the view owns the rest. The classic 3D below (no drawable room, or `editor=1`) gets none: its rooms are the overview's rooms, so
  // there is nothing to box, and the stair editor never draws boxes.
  const overviewContents = useOverviewContents(fetched?.id, overviewOn ? stage : null, Boolean(principal) && Boolean(fetched));

  if (!principal || unauthorized || query.isPending) return <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
  if (overviewOn && stage && fetched) {
    const roomPicked = (spaceId: string, action: 'design' | 'menu') => postToHost({ type: 'homeRoom/selected', spaceId, action });
    return (
      <main className="flex h-dvh flex-col bg-ink-50 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]" data-testid="embed-home-overview">
        <div className="min-h-0 flex-1 px-3">
          <DollhouseBoundary>
            <Suspense fallback={<p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>}>
              <HomeOverview
                fill
                home={fetched}
                state={stage}
                onStateChange={setStageState}
                viewAngle={viewAngle}
                contents={overviewContents}
                lowDetail
                onDesign={(spaceId) => roomPicked(spaceId, 'design')}
                onMenu={(spaceId) => roomPicked(spaceId, 'menu')}
                walk={walk}
                onWalk={onWalk}
              />
            </Suspense>
          </DollhouseBoundary>
        </div>
      </main>
    );
  }
  if (home && !levelId) {
    return <p className="p-4 text-sm text-ink-500">{t('homes.dollhouse.empty')}</p>;
  }
  if (!home || !levelId) {
    const gone = isApiError(query.error) && (query.error.statusCode === 404 || query.error.statusCode === 403);
    return (
      <div className="p-4">
        {gone ? <Alert tone="danger">{t('homes.notFound')}</Alert> : (
          <Alert tone="danger">
            <div className="flex items-center justify-between gap-3">
              <span>{t('common.error')}</span>
              <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
            </div>
          </Alert>
        )}
      </div>
    );
  }

  return (
    <main className="flex h-dvh flex-col gap-3 bg-ink-50 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]">
      {!editor && levels.length >= 2 ? (
        <div className="flex flex-col gap-2">
          <Tabs
            tabs={levels.map((l) => ({ id: l.id, label: l.name }))}
            value={levelId}
            onChange={(level) => { setPicked(level); clearSelection(); }}
            label={t('homes.plan.levels')}
            idPrefix={TABS}
          />
          <Checkbox checked={onlyLevel} onChange={(event) => setOnlyLevel(event.target.checked)}>{t('homes.embed.onlyThisLevel')}</Checkbox>
        </div>
      ) : null}
      <div className="min-h-0 flex-1">
        <DollhouseBoundary>
          <Suspense fallback={<p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>}>
            <HomeDollhouse
              fill
              home={home}
              levelId={levelId}
              selectedSpaceId={editor ? null : selected}
              openSelected={!editor}
              outerWalls={editor ? undefined : 'tall'}
              // A tap on the already open room closes it again (back to every wall low) and tells the host (`homeRoom/cleared`).
              onSelect={(spaceId) => { if (editor) return; if (spaceId === selected) { clearSelection(); return; } select(spaceId); postToHost({ type: 'homeRoom/selected', spaceId }); }}
              draft={editor ? { rev: appliedRev ?? 0 } : undefined}
              focus={editor ? focus ?? undefined : undefined}
              levelMode={levelMode}
              highlightSpaceIds={editor ? highlight : undefined}
              onCameraAzimuth={editor ? cameraOut.call : undefined}
              viewAngle={viewAngle}
              {...(editor && shownDraft ? { dragStairId: shownDraft.connectionId ?? 'stair-draft', onStairDrag: dragOut } : {})}
            />
          </Suspense>
        </DollhouseBoundary>
      </div>
    </main>
  );
}
