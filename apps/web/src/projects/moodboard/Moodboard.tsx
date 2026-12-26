import { ChevronLeft, ChevronRight, Pencil, Plus, Trash2 } from 'lucide-react';
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '../../auth/auth.api';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { toErrorText } from '../../lib/errorText';
import type { ProjectDetail } from '../projects.api';
import { MAX_TILES, useDeleteTile, useTileOrder } from './moodboard.api';
import { type BoardTile, MoodboardGrid, Palette, tileName } from './MoodboardGrid';
import { factsOf, useBoardFacts } from './tileFacts';
import { AddForm, DeleteQuestion, EditForm } from './TileForms';

const SCOPE = 'projects.moodboard';
/** PR 2b adds products, materials, off-platform products and pictures. */
const ADDS = ['COLOR', 'NOTE'] as const;
type Add = (typeof ADDS)[number];
const isAdd = (open: string | null): open is Add => ADDS.includes(open as Add);
/** A finger does not hit the same pixel twice; a button is 44 px. */
const SAME_SPOT_PX = 22;
const SAME_PRESS_MS = 1000;

/** What takes the focus stops clear of the bars at the top and, on a phone, at the bottom of the page. */
const CLEAR_OF_BARS = '[&_button]:scroll-my-24 [&_input]:scroll-my-24 [&_select]:scroll-my-24 [&_textarea]:scroll-my-24';
const tileButton = 'h-11 min-w-11 px-0 aria-disabled:cursor-not-allowed aria-disabled:text-ink-300 aria-disabled:hover:bg-transparent';

/** PRO-V1-24 (docs/tasks/pro/PRO-V1-24-moodboard.md section 10): the designer's board. While the feature is off its tiles can only be deleted. */
export function Moodboard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const editable = project.features?.moodboard === true;
  const me = useMe();
  // As in ExternalProductsCard: when the plan cannot be read the buttons stay, and the server decides.
  const mayAdd = me.data ? me.data.entitlements.proTools === true : me.isError;
  const [notice, setNotice] = useState<string | null>(null);
  const { board, tiles, move } = useTileOrder(project.id, (error) =>
    setNotice(isApiError(error) && error.code === 'MOODBOARD_CHANGED' ? t(`${SCOPE}.errors.MOODBOARD_CHANGED`) : t(`${SCOPE}.orderFailed`, { reason: toErrorText(t, error, SCOPE) })),
  );
  const facts = useBoardFacts(project.id, tiles ?? [], project.features?.externalProducts === true);
  const erase = useDeleteTile(project.id);
  /** The open form: a kind that is being added, or the id of a tile. */
  const [open, setOpen] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  /** Where the focus goes once a form has closed; the board itself when that place is gone. */
  const returnTo = useRef<string | null>(null);
  useEffect(() => {
    if (open !== null || returnTo.current === null) return;
    const opener = root.current?.querySelector<HTMLElement>(`[data-opens="${returnTo.current}"]`);
    (opener ?? root.current)?.focus();
    returnTo.current = null;
  }, [open]);

  const [moved, setMoved] = useState<{ id: string; step: number; place: number; pointer: boolean; times: number } | null>(null);
  const nowAt = (move: { id: string; step: number; place: number; pointer: boolean }) => setMoved((before) => ({ ...move, times: (before?.times ?? 0) + 1 }));
  // Before the paint: the browser drops the focus when React moves the pressed tile in the list.
  useLayoutEffect(() => {
    if (moved?.step) root.current?.querySelector<HTMLElement>(`[data-moves="${moved.id}:${moved.step}"]`)?.focus({ preventScroll: moved.pointer });
  }, [moved]);
  const lastPress = useRef<{ id: string; step: number; x: number; y: number; at: number } | null>(null);

  if (board.isPending) return <p className="text-ink-500">{t('common.loading')}</p>;
  if (!tiles)
    return (
      <Alert tone="danger">
        {t(`${SCOPE}.loadFailed`)}
        <Button size="sm" variant="secondary" className="ml-2" onClick={() => void board.refetch()}>{t('projects.retry')}</Button>
      </Alert>
    );

  const close = (focus: string) => {
    returnTo.current = focus;
    setOpen(null);
  };
  const show = (what: string) => {
    setNotice(null);
    erase.reset();
    setOpen(what);
  };
  const press = (e: MouseEvent, tileId: string, step: 1 | -1) => {
    // The tile moves away from under the pointer: a second press at the same spot means the same tile, not the one that is there now.
    const last = lastPress.current;
    const pointer = e.detail > 0;
    const again =
      pointer && last?.step === step && e.timeStamp - last.at < SAME_PRESS_MS && Math.abs(e.clientX - last.x) <= SAME_SPOT_PX && Math.abs(e.clientY - last.y) <= SAME_SPOT_PX;
    const id = again ? last.id : tileId;
    lastPress.current = pointer ? { id, step, x: e.clientX, y: e.clientY, at: e.timeStamp } : null;
    setNotice(null);
    const place = move(id, (from) => from + step);
    if (place !== null) nowAt({ id, step, place, pointer });
  };
  const remove = (id: string) => {
    const at = tiles.findIndex((i) => i.id === id);
    const next = tiles[at + 1] ?? tiles[at - 1];
    // `mutateAsync`: the callbacks of `mutate` do not run once the tile is gone.
    void erase.mutateAsync(id).then(() => close(next?.id ?? ADDS[0]), () => undefined);
  };

  const count = tiles.length;
  const full = count >= MAX_TILES;
  const items: BoardTile[] = tiles.map((tile) => ({ tile, facts: factsOf(tile, facts) }));
  const openIsGone = open !== null && !isAdd(open) && !tiles.some((i) => i.id === open) && erase.variables !== open;

  const actions = ({ tile, facts: known }: BoardTile, at: number) => {
    const name = tileName(t, tile, known);
    const label = (what: string) => t(`${SCOPE}.actions.${what}`, { name, place: at + 1 });
    if (!editable)
      return (
        <Button size="sm" variant="ghost" className={tileButton} data-opens={tile.id} aria-label={label('delete')} onClick={() => show(tile.id)}>
          <Trash2 className="size-4" aria-hidden />
        </Button>
      );
    return (
      <>
        <div className="flex">
          <Button size="sm" variant="ghost" className={tileButton} data-moves={`${tile.id}:-1`} aria-disabled={at === 0} aria-label={label('earlier')} title={t(`${SCOPE}.earlier`)} onClick={(e) => press(e, tile.id, -1)}>
            <ChevronLeft className="size-5" aria-hidden />
          </Button>
          <Button size="sm" variant="ghost" className={tileButton} data-moves={`${tile.id}:1`} aria-disabled={at === count - 1} aria-label={label('later')} title={t(`${SCOPE}.later`)} onClick={(e) => press(e, tile.id, 1)}>
            <ChevronRight className="size-5" aria-hidden />
          </Button>
        </div>
        <Button size="sm" variant="ghost" className={tileButton} data-opens={tile.id} aria-expanded={open === tile.id} aria-label={label('edit')} title={t(`${SCOPE}.edit`)} onClick={() => (open === tile.id ? close(tile.id) : show(tile.id))}>
          <Pencil className="size-4" aria-hidden />
        </Button>
      </>
    );
  };
  const below = (item: BoardTile, at: number) => {
    const { tile } = item;
    if (open !== tile.id) return null;
    return (
      <li className="col-span-full">
        {editable ? (
          <EditForm
            key={tile.id}
            projectId={project.id}
            item={item}
            product={item.facts.slug && tile.productId ? facts.products.get(tile.productId) : undefined}
            place={at}
            count={count}
            remove={{ run: () => remove(tile.id), busy: erase.isPending, error: erase.error, reset: erase.reset }}
            onMove={(to) => {
              const place = move(tile.id, () => to);
              if (place !== null) nowAt({ id: tile.id, step: 0, place, pointer: false });
            }}
            onSaved={() => {
              close(tile.id);
              showToast(t('projects.saved'));
            }}
            onGone={() => {
              setNotice(t(`${SCOPE}.gone`));
              close('');
            }}
            onCancel={() => close(tile.id)}
          />
        ) : (
          <DeleteQuestion tile={tile} name={tileName(t, tile, item.facts)} busy={erase.isPending} error={erase.error} onYes={() => remove(tile.id)} onNo={() => close(tile.id)} />
        )}
      </li>
    );
  };

  return (
    <div ref={root} role="group" aria-label={t(`${SCOPE}.title`)} tabIndex={-1} className={cn('space-y-4 outline-none', CLEAR_OF_BARS)}>
      {!editable && <Alert>{t(`${SCOPE}.off`)}</Alert>}
      {count === 0 && <p className="text-sm text-ink-500">{t(`${SCOPE}.empty`)}</p>}
      {editable && (
        <div className="space-y-3">
          {!board.isPending && mayAdd && !isAdd(open) && (
            <div className="flex flex-wrap gap-2">
              {ADDS.map((kind) => (
                <Button key={kind} variant="secondary" data-opens={kind} disabled={full} onClick={() => show(kind)}>
                  <Plus className="size-4" aria-hidden />
                  {t(`${SCOPE}.add.${kind}`)}
                </Button>
              ))}
            </div>
          )}
          {isAdd(open) && (
            <AddForm
              key={open}
              projectId={project.id}
              kind={open}
              full={full}
              onAdded={() => {
                close(open);
                showToast(t(`${SCOPE}.added`));
              }}
              onCancel={() => close(open)}
            />
          )}
          {me.data?.entitlements.proTools === false && (
            <p className="text-sm text-ink-500">
              {t(`${SCOPE}.errors.FEATURE_NOT_IN_PLAN`)} <Link to="/plans" className="underline">{t('projects.seePlans')}</Link>
            </p>
          )}
          <p className="text-sm text-ink-500">
            {t(`${SCOPE}.count`, { count, max: MAX_TILES })}
            {full && ` · ${t(`${SCOPE}.errors.MOODBOARD_LIMIT`)}`}
          </p>
        </div>
      )}
      {(notice || openIsGone) && (
        <Alert tone="warning">
          {notice ?? t(`${SCOPE}.gone`)}
          <Button
            size="sm"
            variant="secondary"
            className="ml-2"
            onClick={() => {
              setNotice(null);
              close('');
            }}
          >
            {t('common.close')}
          </Button>
        </Alert>
      )}
      {board.isError && (
        <Alert tone="warning">
          {t(`${SCOPE}.refreshFailed`)}
          <Button size="sm" variant="secondary" className="ml-2" onClick={() => void board.refetch()}>{t('projects.retry')}</Button>
        </Alert>
      )}
      {facts.status === 'failed' && (
        <Alert tone="warning">
          {t(`${SCOPE}.factsFailed`)}
          <Button size="sm" variant="secondary" className="ml-2" onClick={facts.retry}>{t('projects.retry')}</Button>
        </Alert>
      )}
      <Palette tiles={tiles} />
      {/* Keyed: the same words for another card are a new text, and are said again. */}
      <p role="status" className="sr-only">{moved && <span key={moved.times}>{t(`${SCOPE}.movedTo`, { place: moved.place + 1 })}</span>}</p>
      {count > 0 && <MoodboardGrid tiles={items} label={t(`${SCOPE}.tiles`)} framed={open} actions={actions} below={below} />}
    </div>
  );
}
