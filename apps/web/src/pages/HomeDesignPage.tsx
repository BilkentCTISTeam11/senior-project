import { ArrowLeft, DoorOpen, Download } from 'lucide-react';
import { lazy, Suspense, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { homeViewAngle } from '@keyif/scene-engine';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { toErrorText } from '../lib/errorText';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { ensureHomeDesignMember, loadHomeDesignFurniture, useHomeDesign, useHomeDesignApplySupported, useHomeDesignContents, useHomeDesignCost, useHomeDesignFurnitureSupported, useHomeDesignsSupported, type HomeDesignMember } from '../rooms/homeDesigns.api';
import { BulkFinish } from '../rooms/BulkFinish';
import type { BulkTarget } from '../rooms/bulkFinishOps';
import { HomeDesignCostSheet } from '../rooms/HomeDesignCostSheet';
import { useHome, type HomeDetail } from '../rooms/homes.api';
import { pageOverviewHome } from '../rooms/overviewHome';
import { areaCsvFileName } from '../rooms/planExport';
import { PlanExportDialog } from '../rooms/PlanExportDialog';
import { useCeilingPlanLoader } from '../rooms/planRooms.api';
import { mergeStageParams, parseStageParams, type OverviewState } from '../rooms/overviewStage';
import { leaveWalkParams, walkChangeParams, walkFromParams, type WalkRequest } from '../rooms/homeWalkUrl';

const HomeOverview = lazy(() => import('../rooms/HomeOverview'));

type Space = HomeDetail['spaces'][number];
/** The scope of the cost sheet (P3-7 §4): the whole home, one level, or chosen rooms. Choosing never changes data. */
type Scope = { kind: 'home' } | { kind: 'level'; levelId: string } | { kind: 'rooms'; roomIds: string[] };

/**
 * P3-7 S3/S4: one home design set on the web (`/homes/:id/designs/:setId`). The home overview draws the set's contents (the scan with
 * this set's member edits and the member designs' items as boxes); every room has "Tasarla" (ensure-member, then the editor with
 * `?hd=<set>`; the editor ignores `hd` until S5, browser back returns here); the scope (whole home, a level, chosen rooms) feeds the
 * cost sheet. Hidden behind `home-design@1`.
 */
export function HomeDesignPage() {
  const { t } = useTranslation();
  const { id, setId } = useParams();
  const { supported, pending, failed, retry } = useHomeDesignsSupported();
  const homeQuery = useHome(id, supported);
  const home = homeQuery.data;
  const set = useHomeDesign(setId, supported);
  const back = (
    <Link to={`/homes/${id}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{t('homeDesigns.back')}</Link>
  );

  if (pending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (!supported) {
    return (
      <section className="space-y-4">
        {back}
        <Alert tone="info">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>{t('homeDesigns.notAvailable')}</span>
            {failed && <Button size="sm" variant="secondary" data-testid="home-design-capability-retry" onClick={retry}>{t('homeDesigns.cost.retry')}</Button>}
          </div>
        </Alert>
      </section>
    );
  }
  if (homeQuery.isPending || set.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  const isGone = (error: unknown) => isApiError(error) && (error.statusCode === 404 || error.statusCode === 403);
  // A set deleted (or a home lost) while the page is open: the refetch's 404 wins over the data kept from before.
  const lost = (set.isError && isGone(set.error)) || (homeQuery.isError && isGone(homeQuery.error));
  if (lost || !home || !set.data) {
    const error = homeQuery.error ?? set.error;
    const gone = lost || isGone(error);
    return (
      <section className="space-y-4">
        {back}
        <Alert tone="danger">{gone ? t('homeDesigns.notFound') : t('common.error')}</Alert>
      </section>
    );
  }
  // A set of another home is not shown under this home's address.
  if (set.data.homeId !== home.id) return <section className="space-y-4">{back}<Alert tone="danger">{t('homeDesigns.notFound')}</Alert></section>;
  return <SetView home={home} setId={set.data.id} name={set.data.name} members={set.data.members} />;
}

function SetView({ home, setId, name, members }: { home: HomeDetail; setId: string; name: string; members: HomeDesignMember[] }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [scope, setScope] = useState<Scope>({ kind: 'home' });
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<unknown>();
  // PRO-V1-3: the furniture layout plan (the P3-8c export dialog with this set's products).
  const furnitureSupported = useHomeDesignFurnitureSupported().supported;
  const loadCeiling = useCeilingPlanLoader(`/home-designs/${setId}`);
  const [planOpen, setPlanOpen] = useState(false);
  const [zeroLevelId, setZeroLevelId] = useState<string | null>(null);

  const levels = useMemo(() => [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder), [home.levels]);
  const spaces = useMemo(() => home.spaces.filter((s) => !s.room.invalid), [home.spaces]);
  const viewAngle = useMemo(() => homeViewAngle(home), [home.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const overviewHome = useMemo(() => pageOverviewHome(home, viewAngle), [home, viewAngle]);
  const hasOverview = overviewHome.rooms.length > 0;
  const stage = useMemo(() => parseStageParams(searchParams, overviewHome), [overviewHome, searchParams]);
  const walk = useMemo(() => walkFromParams(searchParams), [searchParams]);
  const goStage = useCallback((next: OverviewState) => {
    const same = next.stage === stage.stage && next.levelId === stage.levelId && next.spaceId === stage.spaceId;
    if (same && !walk) return;
    // P3-7 S11d: a stage change leaves the walk (no stale `walk=1` / `at` on a stage address).
    setSearchParams(leaveWalkParams(mergeStageParams(searchParams, next)), { replace: stage.stage === 'room' && next.stage === 'room' });
  }, [stage, searchParams, setSearchParams, walk]);
  // P3-7 S11d: the walk lives in the address; entering is a history entry, a teleport replaces it, leaving deletes `walk` / `at` (and may land on a stage).
  const goWalk = useCallback((next: WalkRequest | null, exitTo?: OverviewState) => {
    setSearchParams(walkChangeParams(searchParams, next, exitTo), { replace: next !== null && walk !== null });
  }, [searchParams, setSearchParams, walk]);

  // The set's contents: only for the level or room stage, never the outside (the same rule as the home page's overview).
  const chosenLevel = stage.stage !== 'out' ? stage.levelId : null;
  const [keptLevel, setKeptLevel] = useState<string | null>(chosenLevel);
  if (chosenLevel && chosenLevel !== keptLevel) setKeptLevel(chosenLevel);
  const contents = useHomeDesignContents(setId, chosenLevel ?? keptLevel, chosenLevel !== null).data ?? undefined;

  const roomName = (s: Space) => s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`));
  // Every room the API may price, also the ones the page hides (`room.invalid`): a row never has an empty name.
  const roomNames = useMemo(() => new Map(home.spaces.map((s) => [s.room.id, s.room.name.trim() || (s.roomType ? t(`roomType.${s.roomType}`) : t(`homes.kind.${s.kind}`))])), [home.spaces, t]);
  const memberOf = (roomId: string) => members.find((m) => m.roomId === roomId);

  const scopeRoomIds = (): string[] | null => {
    if (scope.kind === 'home') return null;
    if (scope.kind === 'level') return spaces.filter((s) => s.levelId === scope.levelId).map((s) => s.room.id);
    // A room deleted since the choice is dropped; the API would answer 404 for it.
    const current = new Set(spaces.map((s) => s.room.id));
    return scope.roomIds.filter((id) => current.has(id));
  };
  const roomIds = scopeRoomIds();
  const cost = useHomeDesignCost(setId, roomIds);
  const applySupported = useHomeDesignApplySupported().supported;
  // The rooms a bulk finish would touch: the placed rooms of the scope (the API skips unplaced ones the same way); a level goes as the level.
  const bulkSpaces = spaces.filter((s) => s.placed !== false && (scope.kind === 'home' || (scope.kind === 'level' ? s.levelId === scope.levelId : (roomIds ?? []).includes(s.room.id))));
  const bulkTarget: BulkTarget = scope.kind === 'level' ? { levelId: scope.levelId, roomIds: bulkSpaces.map((s) => s.room.id) } : { roomIds: bulkSpaces.map((s) => s.room.id) };
  const selectedIds = new Set(scope.kind === 'home' ? spaces.map((s) => s.room.id) : roomIds ?? []);
  const toggle = (roomId: string) => {
    const next = new Set(selectedIds);
    if (next.has(roomId)) next.delete(roomId); else next.add(roomId);
    setScope({ kind: 'rooms', roomIds: spaces.filter((s) => next.has(s.room.id)).map((s) => s.room.id) });
  };

  const design = async (s: Space) => {
    if (opening) return;
    setError(undefined);
    setOpening(s.room.id);
    try {
      const member = await ensureHomeDesignMember(setId, s.room.id);
      navigate(`/editor/${member.designId}?hd=${setId}`);
    } catch (e) {
      setError(e);
      setOpening(null);
    }
  };

  const chip = (active: boolean) => `inline-flex min-h-9 items-center rounded-full border px-3 text-sm font-medium ${active ? 'border-emerald-500 bg-emerald-50 text-emerald-700' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100'}`;

  return (
    <section className="space-y-4" data-testid="home-design-page">
      <Link to={`/homes/${home.id}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{t('homeDesigns.back')}</Link>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 data-testid="home-design-title" className="text-xl font-semibold">{name}</h1>
          <p className="text-sm text-ink-500">{home.name}</p>
        </div>
        {furnitureSupported && (
          <Button size="sm" variant="secondary" data-testid="home-design-furniture-plan" onClick={() => setPlanOpen(true)}>
            <Download className="size-4" aria-hidden />{t('homeDesigns.furniturePlan.button')}
          </Button>
        )}
      </header>
      {planOpen && <PlanExportDialog home={home} zeroLevelId={zeroLevelId} onZeroLevelChange={setZeroLevelId} onClose={() => setPlanOpen(false)} loadFurniture={() => loadHomeDesignFurniture(setId, t)} loadCeiling={loadCeiling} projectName={name} />}

      {hasOverview && (
        <div data-testid="home-design-stage" aria-label={t('homeDesigns.stageTitle')}>
          <DollhouseBoundary>
            <Suspense fallback={<p className="text-ink-500">{t('common.loading')}</p>}>
              <HomeOverview home={home} state={stage} onStateChange={goStage} viewAngle={viewAngle} contents={contents} skin={false} walk={walk} onWalk={goWalk} />
            </Suspense>
          </DollhouseBoundary>
        </div>
      )}

      <section data-testid="home-design-scope" aria-labelledby="home-design-scope-title" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
        <h2 id="home-design-scope-title" className="text-base font-semibold">{t('homeDesigns.scope.title')}</h2>
        <p className="text-sm text-ink-500">{t('homeDesigns.scope.hint')}</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" data-testid="scope-home" aria-pressed={scope.kind === 'home'} className={chip(scope.kind === 'home')} onClick={() => setScope({ kind: 'home' })}>{t('homeDesigns.scope.wholeHome')}</button>
          {levels.filter((l) => spaces.some((s) => s.levelId === l.id)).map((l) => (
            <button key={l.id} type="button" data-testid={`scope-level-${l.id}`} aria-pressed={scope.kind === 'level' && scope.levelId === l.id} className={chip(scope.kind === 'level' && scope.levelId === l.id)} onClick={() => setScope({ kind: 'level', levelId: l.id })}>
              {t('homeDesigns.scope.level', { name: l.name })}
            </button>
          ))}
        </div>
        <p data-testid="scope-summary" className="text-xs text-ink-500">{selectedIds.size === 0 ? t('homeDesigns.scope.none') : t('homeDesigns.scope.summary', { count: selectedIds.size })}</p>

        {Boolean(error) && <div data-testid="home-design-open-error"><Alert tone="danger">{toErrorText(t, error, 'homeDesigns')}</Alert></div>}

        <div className="space-y-3">
          {levels.map((l) => {
            const rooms = spaces.filter((s) => s.levelId === l.id);
            if (rooms.length === 0) return null;
            return (
              <div key={l.id}>
                <h3 className="mb-1 text-sm font-semibold">{t('homeDesigns.scope.levelGroup', { name: l.name })}</h3>
                <ul className="space-y-1.5">
                  {rooms.map((s) => {
                    const member = memberOf(s.room.id);
                    return (
                      <li key={s.id} data-testid={`set-room-${s.room.id}`} className="flex items-center gap-3 rounded-lg border border-ink-200 px-3 py-2">
                        <Checkbox
                          className="min-w-0 flex-1"
                          data-testid={`scope-room-${s.room.id}`}
                          checked={selectedIds.has(s.room.id)}
                          aria-label={t('homeDesigns.scope.select', { name: roomName(s) })}
                          onChange={() => toggle(s.room.id)}
                        >
                          <span className="block truncate font-medium">{roomName(s)}</span>
                          <span data-testid={`set-room-state-${s.room.id}`} className="block text-xs text-ink-500">{member ? t('homeDesigns.room.hasDesign', { count: member.itemCount }) : t('homeDesigns.room.noDesign')}</span>
                        </Checkbox>
                        <Button
                          size="sm"
                          data-testid={`set-room-design-${s.room.id}`}
                          aria-label={t('homeDesigns.room.designNamed', { name: roomName(s) })}
                          loading={opening === s.room.id}
                          disabled={opening !== null}
                          onClick={() => void design(s)}
                        >
                          <DoorOpen className="size-4" aria-hidden />{t('homeDesigns.room.design')}
                        </Button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            );
          })}
        </div>
      </section>

      {applySupported && (
        <BulkFinish setId={setId} target={bulkTarget} rooms={bulkSpaces.map((s) => ({ roomId: s.room.id, name: roomName(s) }))} members={members} roomName={(roomId) => roomNames.get(roomId) || t('homes.kind.ROOM')} />
      )}

      {roomIds !== null && roomIds.length === 0 ? null : cost.isPending ? (
        <p data-testid="home-design-cost-loading" className="text-sm text-ink-500">{t('homeDesigns.cost.loading')}</p>
      ) : cost.isError ? (
        <Alert tone="danger">
          <div className="flex items-center justify-between gap-3">
            <span>{toErrorText(t, cost.error, 'homeDesigns')}</span>
            <Button size="sm" variant="secondary" onClick={() => void cost.refetch()}>{t('homeDesigns.cost.retry')}</Button>
          </div>
        </Alert>
      ) : (
        <HomeDesignCostSheet cost={cost.data} roomName={(roomId) => roomNames.get(roomId) || t('homes.kind.ROOM')} csvName={areaCsvFileName(`${name} ${home.name}`).replace(/-alan-tablosu\.csv$/, '-maliyet.csv')} />
      )}
    </section>
  );
}
