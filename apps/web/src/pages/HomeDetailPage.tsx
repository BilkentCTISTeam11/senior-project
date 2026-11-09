import { ArrowLeft, DoorOpen, Edit3, X } from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { defaultPlanLevel, homePlan, homeViewAngle } from '@keyif/scene-engine';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { TabPanel, Tabs } from '../components/ui/Tabs';
import { placementSearch } from '../editor/usePlaceProduct';
import { toErrorText } from '../lib/errorText';
import { cn } from '../lib/cn';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { HomePlanSvg } from '../rooms/HomePlanSvg';
import { StairEditorPanel, type StairEditorCloseReason } from '../rooms/StairEditorPanel';
import { stairCardVisible, StairsCard } from '../rooms/StairsCard';
import { handleHomeChanged, invalidateAfterHomeRename, renameHome, renameHomeLevel, useHome } from '../rooms/homes.api';
import { useUpdateRoom } from '../rooms/rooms.api';
import { useOpenRoom } from '../rooms/useOpenRoom';

type Dialog = { kind: 'home' | 'level' | 'room'; name: string; roomId?: string } | null;
const TABS = 'home-levels';
const VIEWS = 'home-view';
// three.js and R3F load only when the 3D view is first opened (they stay out of the rooms chunk).
const HomeDollhouse = lazy(() => import('../rooms/HomeDollhouse'));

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
  const [view, setView] = useState<'plan' | '3d'>('plan');
  /** P3-6h h2.1: "Sadece bu kat" — the 3D view draws the chosen level alone instead of it and the ones below. */
  const [onlyLevel, setOnlyLevel] = useState(false);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [stairEdit, setStairEdit] = useState<{ connectionId: string | null } | null>(null);
  const [stairGone, setStairGone] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const planRef = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement | null>(null);

  const openRename = (next: NonNullable<Dialog>) => {
    trigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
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
  const plan = useMemo(() => (home && levelId ? homePlan(home, levelId) : null), [home, levelId]);
  // The plan and the 3D default camera are aligned to the walls: one angle per home.
  const viewAngle = useMemo(() => (home ? homeViewAngle(home) : 0), [home?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectedSpace = home?.spaces.find((s) => s.id === selected);
  // The 3D view draws lower levels too, so a selected room may sit on another level than the tab.
  const selectedPlan = useMemo(
    () => (home && selectedSpace && selectedSpace.levelId !== levelId ? homePlan(home, selectedSpace.levelId) : plan),
    [home, selectedSpace, levelId, plan],
  );
  const selectedRoom = selectedPlan?.rooms.find((r) => r.spaceId === selected && !r.invalid);

  // Moving focus to the panel when it opens keeps a keyboard user from tabbing through the whole plan and list.
  useEffect(() => { if (selectedRoom) panelRef.current?.focus(); }, [selectedRoom?.spaceId]); // eslint-disable-line react-hooks/exhaustive-deps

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

  const tabItems = levels.map((l) => ({ id: l.id, label: l.name }));
  const content = (
    <>
      <Tabs
        tabs={[{ id: 'plan', label: t('homes.dollhouse.tabPlan') }, { id: '3d', label: t('homes.dollhouse.tab3d') }]}
        value={view}
        onChange={(next) => setView(next as 'plan' | '3d')}
        label={t('homes.dollhouse.views')}
        idPrefix={VIEWS}
        className="mb-3"
      />
      <TabPanel idPrefix={VIEWS} id={view}>
        {view === 'plan' ? (
          <div ref={planRef}>
            <HomePlanSvg key={levelId} home={home} levelId={levelId} selectedSpaceId={selected} onSelect={setSelected} viewAngle={viewAngle} />
          </div>
        ) : (
          <DollhouseBoundary>
            <Suspense fallback={<p className="text-ink-500">{t('common.loading')}</p>}>
              <HomeDollhouse home={home} levelId={levelId} levelMode={onlyLevel ? 'only' : 'upTo'} selectedSpaceId={selected} onSelect={setSelected} viewAngle={viewAngle} />
            </Suspense>
          </DollhouseBoundary>
        )}
      </TabPanel>
      {stairGone && <Alert tone="danger" className="mt-3">{t('homes.stairs.gone')}</Alert>}
      {stairCardVisible(home) && <StairsCard home={home} onAdd={() => { setStairGone(false); setStairEdit({ connectionId: null }); }} onEdit={(connectionId) => { setStairGone(false); setStairEdit({ connectionId }); }} />}
      <h2 className="mt-5 text-sm font-semibold">{t('homes.roomsHeading')}</h2>
      {plan.rooms.length === 0 ? (
        <p className="mt-2 text-sm text-ink-500">{t('homes.noRooms')}</p>
      ) : (
        <ul className="mt-2 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white" data-testid="home-room-list">
          {plan.rooms.map((room) => {
            const links = linkCount(room.spaceId);
            return (
              <li key={room.spaceId}>
                <button
                  type="button"
                  disabled={room.invalid}
                  aria-pressed={room.spaceId === selected}
                  onClick={() => setSelected(room.spaceId)}
                  className={cn('flex w-full items-center gap-3 p-3 text-left hover:bg-ink-50 focus-visible:outline-2 focus-visible:outline-emerald-600 disabled:cursor-not-allowed disabled:text-ink-500', room.spaceId === selected && 'bg-copper-100')}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{room.name}</span>
                    <span className="block text-xs text-ink-500">
                      {room.invalid
                        ? t('homes.invalidRoom')
                        : [typeOf(room), t('homes.area', { area: fmtArea(room.area) }), links > 0 ? t('homes.doorLinks', { count: links }) : '', room.placed ? '' : t('homes.plan.notPlaced')].filter(Boolean).join(' · ')}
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

  return (
    <section className="space-y-4" onKeyDown={(event) => { if (event.key === 'Escape' && selected && !dialog && !stairEdit) closePanel(); }}>
      <Link to={`/rooms${place}`} className="inline-flex items-center gap-1 text-sm text-ink-700 hover:underline"><ArrowLeft className="size-4" aria-hidden />{t('homes.back')}</Link>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">{home.name}</h1>
          <p className="text-xs text-ink-500">
            {t('homes.meta', { rooms: t('homes.roomCount', { count: home.spaces.length }), levels: t('homes.levelCount', { count: home.levels.length }) })}
          </p>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={() => openRename({ kind: 'home', name: home.name })}>
            <Edit3 className="size-4" aria-hidden />{t('homes.renameHome')}
          </Button>
          {levels.length >= 2 && (
            <Button size="sm" variant="ghost" aria-label={t('homes.renameLevelNamed', { name: level.name })} onClick={() => openRename({ kind: 'level', name: level.name })}>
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

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="min-w-0">
          {levels.length >= 2 ? (
            <>
              <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <Tabs tabs={tabItems} value={levelId} onChange={(next) => { setPicked(next); setSelected(null); }} label={t('homes.plan.levels')} idPrefix={TABS} />
                {view === '3d' && (
                  <label className="inline-flex min-h-11 items-center gap-2 text-sm text-ink-700">
                    <input type="checkbox" role="switch" data-testid="home-only-level" checked={onlyLevel} className="size-4" onChange={(e) => setOnlyLevel(e.target.checked)} />
                    {t('homes.dollhouse.onlyLevel')}
                  </label>
                )}
              </div>
              <TabPanel idPrefix={TABS} id={levelId}>{content}</TabPanel>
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
                  <p className="text-xs text-ink-500">{typeOf(selectedRoom)} · {t('homes.area', { area: fmtArea(selectedRoom.area) })}</p>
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
            </>
          ) : (
            <p className="text-sm text-ink-500">{t('homes.panel.empty')}</p>
          )}
        </aside>
      </div>

      {openDialog}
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
    </section>
  );
}
