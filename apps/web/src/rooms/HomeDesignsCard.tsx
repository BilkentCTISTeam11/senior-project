import { Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Checkbox } from '../components/ui/Checkbox';
import { Field } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import {
  useCreateHomeDesign,
  useDeleteHomeDesign,
  useHomeDesigns,
  useHomeDesignsSupported,
  useRenameHomeDesign,
  type HomeDesignSet,
} from './homeDesigns.api';

/** The API's cap (P3-7 Rev 4): live sets per home. */
export const HOME_DESIGN_LIMIT = 5;
const NAME_MAX = 80;

type Row = { kind: 'rename'; id: string; name: string } | { kind: 'delete'; id: string } | null;

/**
 * P3-7 S3: the "Tasarımlar" card of the home page — the home's design sets (create, rename, delete) and the way into one. Hidden
 * unless the server publishes `home-design@1` (`useHomeDesignsSupported`). Every request disables its button while it runs; the
 * 5-per-home cap and the quota are told in plain Turkish (`homeDesigns.errors.*`). No `window.confirm`: a delete asks in the row.
 */
export function HomeDesignsCard({ homeId }: { homeId: string }) {
  const { supported } = useHomeDesignsSupported();
  if (!supported) return null;
  return <Card homeId={homeId} />;
}

function Card({ homeId }: { homeId: string }) {
  const { t } = useTranslation();
  const list = useHomeDesigns(homeId);
  const create = useCreateHomeDesign(homeId);
  const rename = useRenameHomeDesign(homeId);
  const remove = useDeleteHomeDesign();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [adopt, setAdopt] = useState(false);
  const [row, setRow] = useState<Row>(null);
  const [error, setError] = useState<unknown>();
  const sets = list.data ?? [];
  const full = sets.length >= HOME_DESIGN_LIMIT;
  const busy = create.isPending || rename.isPending || remove.isPending;

  const submitCreate = async () => {
    setError(undefined);
    try {
      await create.mutateAsync({ name: name.trim(), adopt: adopt ? 'LATEST' : 'NONE' });
      setCreating(false);
      setName('');
      setAdopt(false);
    } catch (e) {
      setError(e);
    }
  };
  const submitRename = async () => {
    if (row?.kind !== 'rename') return;
    setError(undefined);
    try {
      await rename.mutateAsync({ id: row.id, name: row.name.trim() });
      setRow(null);
    } catch (e) {
      setError(e);
    }
  };
  const submitDelete = async () => {
    if (row?.kind !== 'delete') return;
    setError(undefined);
    try {
      await remove.mutateAsync(row.id);
      setRow(null);
    } catch (e) {
      setError(e);
    }
  };

  return (
    <section data-testid="home-designs-card" aria-labelledby="home-designs-title" className="space-y-3 rounded-xl border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-designs-title" className="text-base font-semibold">{t('homeDesigns.title')}</h2>
        <Button
          size="sm"
          data-testid="home-design-new"
          disabled={full || busy || creating}
          onClick={() => { setError(undefined); setRow(null); setCreating(true); }}
        >
          <Plus className="size-4" aria-hidden />{t('homeDesigns.new')}
        </Button>
      </div>
      <p className="text-sm text-ink-700">{t('homeDesigns.intro')}</p>
      {full && <p data-testid="home-design-limit" className="text-sm text-warning-600">{t('homeDesigns.limit', { max: HOME_DESIGN_LIMIT })}</p>}

      {creating && (
        <form
          data-testid="home-design-form"
          className="space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-3"
          onSubmit={(event) => { event.preventDefault(); if (name.trim() && !busy) void submitCreate(); }}
        >
          <Field autoFocus label={t('homeDesigns.name')} placeholder={t('homeDesigns.namePlaceholder')} value={name} maxLength={NAME_MAX} onChange={(event) => setName(event.target.value)} />
          <div className="space-y-1">
            <Checkbox data-testid="home-design-adopt" checked={adopt} onChange={(event) => setAdopt(event.target.checked)}>{t('homeDesigns.adopt')}</Checkbox>
            <p className="pl-7 text-xs text-ink-500">{t('homeDesigns.adoptHint')}</p>
          </div>
          {Boolean(error) && <div data-testid="home-design-error"><Alert tone="danger">{toErrorText(t, error, 'homeDesigns')}</Alert></div>}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="secondary" disabled={create.isPending} onClick={() => { setCreating(false); setError(undefined); }}>{t('homeDesigns.cancel')}</Button>
            <Button type="submit" size="sm" data-testid="home-design-create" loading={create.isPending} disabled={!name.trim() || busy}>{t('homeDesigns.create')}</Button>
          </div>
        </form>
      )}

      {!creating && Boolean(error) && !row && <div data-testid="home-design-error"><Alert tone="danger">{toErrorText(t, error, 'homeDesigns')}</Alert></div>}

      {list.isError ? (
        <Alert tone="danger">{toErrorText(t, list.error, 'homeDesigns')}</Alert>
      ) : list.isSuccess && sets.length === 0 ? (
        <p data-testid="home-designs-empty" className="text-sm text-ink-500">{t('homeDesigns.empty')}</p>
      ) : (
        <ul className="space-y-2" data-testid="home-designs-list">
          {sets.map((set) => (
            <li key={set.id} data-testid={`home-design-${set.id}`} className="rounded-xl border border-ink-200 p-3">
              {row?.kind === 'rename' && row.id === set.id ? (
                <form
                  className="space-y-2"
                  onSubmit={(event) => { event.preventDefault(); if (row.name.trim() && !busy) void submitRename(); }}
                >
                  <Field autoFocus label={t('homeDesigns.name')} value={row.name} maxLength={NAME_MAX} onChange={(event) => setRow({ ...row, name: event.target.value })} />
                  {Boolean(error) && <div data-testid="home-design-error"><Alert tone="danger">{toErrorText(t, error, 'homeDesigns')}</Alert></div>}
                  <div className="flex justify-end gap-2">
                    <Button type="button" size="sm" variant="secondary" disabled={rename.isPending} onClick={() => { setRow(null); setError(undefined); }}>{t('homeDesigns.cancel')}</Button>
                    <Button type="submit" size="sm" data-testid="home-design-rename-save" loading={rename.isPending} disabled={!row.name.trim() || busy}>{t('homeDesigns.save')}</Button>
                  </div>
                </form>
              ) : row?.kind === 'delete' && row.id === set.id ? (
                <div role="alertdialog" aria-labelledby={`home-design-confirm-${set.id}`} data-testid="home-design-confirm" className="space-y-2">
                  <p id={`home-design-confirm-${set.id}`} className="text-sm font-semibold">{t('homeDesigns.confirmTitle', { name: set.name })}</p>
                  <p className="text-sm text-ink-700">{t('homeDesigns.confirmBody')}</p>
                  {Boolean(error) && <div data-testid="home-design-error"><Alert tone="danger">{toErrorText(t, error, 'homeDesigns')}</Alert></div>}
                  <div className="flex justify-end gap-2">
                    <Button size="sm" variant="secondary" disabled={remove.isPending} onClick={() => { setRow(null); setError(undefined); }}>{t('homeDesigns.cancel')}</Button>
                    <Button size="sm" variant="danger" data-testid="home-design-confirm-delete" loading={remove.isPending} disabled={busy} onClick={() => void submitDelete()}>{t('homeDesigns.confirmDelete')}</Button>
                  </div>
                </div>
              ) : (
                <SetRow
                  set={set}
                  busy={busy}
                  onRename={() => { setError(undefined); setCreating(false); setRow({ kind: 'rename', id: set.id, name: set.name }); }}
                  onDelete={() => { setError(undefined); setCreating(false); setRow({ kind: 'delete', id: set.id }); }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function SetRow({ set, busy, onRename, onDelete }: { set: HomeDesignSet; busy: boolean; onRename: () => void; onDelete: () => void }) {
  const { t } = useTranslation();
  const items = set.members.reduce((sum, m) => sum + m.itemCount, 0);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1">
        <p data-testid="home-design-name" className="truncate text-sm font-semibold">{set.name}</p>
        <p className="text-xs text-ink-500">{t('homeDesigns.itemsInRooms', { rooms: set.members.length, items })}</p>
      </div>
      <Link
        to={`/homes/${set.homeId}/designs/${set.id}`}
        data-testid={`home-design-open-${set.id}`}
        aria-label={t('homeDesigns.openNamed', { name: set.name })}
        className="inline-flex min-h-9 items-center rounded-xl bg-emerald-500 px-3 text-sm font-medium text-white hover:bg-emerald-600"
      >
        {t('homeDesigns.open')}
      </Link>
      <Button size="sm" variant="secondary" disabled={busy} aria-label={t('homeDesigns.renameNamed', { name: set.name })} data-testid={`home-design-rename-${set.id}`} onClick={onRename}>
        <Pencil className="size-4" aria-hidden />
      </Button>
      <Button size="sm" variant="secondary" disabled={busy} aria-label={t('homeDesigns.deleteNamed', { name: set.name })} data-testid={`home-design-delete-${set.id}`} onClick={onDelete}>
        <Trash2 className="size-4" aria-hidden />
      </Button>
    </div>
  );
}
