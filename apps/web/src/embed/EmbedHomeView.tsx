import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useBlocker, useParams, useSearchParams } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { defaultPlanLevel, stairFocus, stairSpaceFloorY } from '@keyif/scene-engine';
import { StairParamsSchema } from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Tabs } from '../components/ui/Tabs';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { useHome, type HomeDetail } from '../rooms/homes.api';
import { isEmbedded, onHostMessage, postToHost } from './host';
import type { HostToWeb } from './protocol';

const HomeDollhouse = lazy(() => import('../rooms/HomeDollhouse'));
const TABS = 'embed-home-levels';

type StairDraft = Extract<HostToWeb, { type: 'homeStair/draft' }>;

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
 * The 3D home in the native app's WebView (P3-3c3a): the dollhouse full screen, a level switch, and
 * `homeRoom/selected` to the host on a room tap (the app owns the action list). Not EmbedHost: no editor.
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
  const [draft, setDraft] = useState<StairDraft | null>(null);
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
  const focus = useMemo(() => (drafted && shownDraft ? stairFocus(drafted, { spaceAId: shownDraft.spaceAId, spaceBId: shownDraft.spaceBId }) : null), [drafted, shownDraft]);
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const sentReady = useRef(false);
  const authenticated = useRef(false);
  const sentLogin = useRef(false);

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

  // No in-page history: Back always asks the host to close the screen.
  useEffect(() => onHostMessage((message) => {
    if (message.type === 'host/back') { setDraft(null); postToHost({ type: 'nav', path: '/' }); }
    else if (message.type === 'homeStair/draft' && editor) setDraft((current) => (current && message.rev < current.rev ? current : message));
  }), [editor]);
  // Tell the host which draft revision is now on screen.
  useEffect(() => {
    if (appliedRev !== null) postToHost({ type: 'homeStair/draftApplied', rev: appliedRev });
  }, [appliedRev]);

  useEffect(() => {
    if (sentReady.current) return;
    sentReady.current = true;
    postToHost({ type: 'ready' });
  }, []);

  const levels = useMemo(() => [...(home?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home?.levels]);
  // Editor mode: no level switch; the upper level of the drafted stair (the dollhouse shows every level up to it).
  const draftLevel = drafted && shownDraft ? drafted.spaces.find((sp) => sp.id === shownDraft.spaceBId)?.levelId ?? null : null;
  const levelId = home && (editor && draftLevel ? draftLevel : picked && home.levels.some((l) => l.id === picked) ? picked : (defaultPlanLevel(home) ?? levels[0]?.id ?? null));

  if (!principal || unauthorized || query.isPending) return <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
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
        <Tabs
          tabs={levels.map((l) => ({ id: l.id, label: l.name }))}
          value={levelId}
          onChange={setPicked}
          label={t('homes.plan.levels')}
          idPrefix={TABS}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <DollhouseBoundary>
          <Suspense fallback={<p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>}>
            <HomeDollhouse
              fill
              home={home}
              levelId={levelId}
              selectedSpaceId={editor ? null : selected}
              onSelect={(spaceId) => { if (editor) return; setSelected(spaceId); postToHost({ type: 'homeRoom/selected', spaceId }); }}
              draft={editor ? { rev: appliedRev ?? 0 } : undefined}
              focus={editor ? focus ?? undefined : undefined}
            />
          </Suspense>
        </DollhouseBoundary>
      </div>
    </main>
  );
}
