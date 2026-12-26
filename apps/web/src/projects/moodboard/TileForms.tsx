import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeColorHex } from '@keyif/scene-engine';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field, Select, TextArea } from '../../components/ui/Field';
import type { EditorProduct } from '../../editor/editor.api';
import { toErrorText } from '../../lib/errorText';
import { AfterPicture, useFocusAfterRefusal } from './AfterPicture';
import { answerLost, brokenOff, isGone, TEXT_MAX, type Tile, type TileChange, useAddTile, type useDeleteTile, useUpdateTile } from './moodboard.api';
import { type BoardTile, tileName, TileSurface } from './MoodboardGrid';

const SCOPE = 'projects.moodboard';
const leaveOnEscape = (leave: () => void) => (e: React.KeyboardEvent) => {
  if (e.key === 'Escape') leave();
};

/** What the designer types for one tile. `error` stands at the field that cannot be sent as it is. */
function useTileText(kind: Tile['kind'], start: { text: string; hex: string }) {
  const [text, setText] = useState(start.text);
  const [hex, setHex] = useState(start.hex);
  const [checked, setChecked] = useState(false);
  const colorHex = normalizeColorHex(hex);
  const bad = kind === 'COLOR' ? !colorHex : kind === 'NOTE' && !text.trim();
  return { text, setText, hex, setHex, colorHex, bad, error: checked && bad, check: () => setChecked(true) };
}

function TextFields({ kind, form, first }: { kind: Tile['kind']; form: ReturnType<typeof useTileText>; first: React.RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  if (kind === 'NOTE')
    return (
      <TextArea
        ref={first as React.RefObject<HTMLTextAreaElement>}
        label={t(`${SCOPE}.fields.note`)}
        hint={t(`${SCOPE}.noteHint`)}
        error={form.error ? t(`${SCOPE}.invalid.note`) : undefined}
        value={form.text}
        maxLength={TEXT_MAX.NOTE}
        rows={4}
        onChange={(e) => form.setText(e.target.value)}
      />
    );
  if (kind === 'PHOTO')
    return <Field ref={first as React.RefObject<HTMLInputElement>} label={t(`${SCOPE}.fields.caption`)} value={form.text} maxLength={TEXT_MAX.PHOTO} onChange={(e) => form.setText(e.target.value)} />;
  if (kind !== 'COLOR') return null;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="flex items-start gap-2">
        <Field
          ref={first as React.RefObject<HTMLInputElement>}
          className="min-w-0 flex-1"
          label={t(`${SCOPE}.fields.hex`)}
          placeholder="#c8b8a0"
          autoComplete="off"
          spellCheck={false}
          error={form.error ? t(`${SCOPE}.invalid.hex`) : undefined}
          value={form.hex}
          onChange={(e) => form.setHex(e.target.value)}
        />
        <input
          type="color"
          aria-label={t(`${SCOPE}.fields.picker`)}
          className="mt-[1.625rem] size-12 shrink-0 rounded-xl border border-ink-200 bg-white p-1"
          value={form.colorHex ?? '#ffffff'}
          onChange={(e) => form.setHex(e.target.value)}
        />
      </div>
      <Field label={t(`${SCOPE}.fields.colorName`)} value={form.text} maxLength={TEXT_MAX.COLOR} onChange={(e) => form.setText(e.target.value)} />
    </div>
  );
}

/** Adds a colour or a note. It stays open with its text when the tile could not be added. */
export function AddForm({ projectId, kind, full, beforeWrite, onAdded, onFailed, onCancel }: {
  projectId: string;
  kind: 'COLOR' | 'NOTE';
  full: boolean;
  beforeWrite: () => void;
  onAdded: () => void;
  onFailed: (error: unknown, name: string) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const add = useAddTile(projectId);
  const form = useTileText(kind, { text: '', hex: '' });
  const first = useRef<HTMLElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  useFocusAfterRefusal(add.isError, button, first);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    form.check();
    if (form.bad) return first.current?.focus();
    const text = form.text.trim();
    beforeWrite();
    const name = kind === 'COLOR' ? text || form.colorHex! : t(`${SCOPE}.kinds.NOTE`);
    void add
      .mutateAsync(kind === 'COLOR' ? { kind, colorHex: form.colorHex!, text: text || null } : { kind, text })
      .then(onAdded, (error: unknown) => {
        if (!brokenOff(error)) onFailed(error, name); // else the person who added it is gone
      });
  };
  return (
    <form className="space-y-3 rounded-xl border border-ink-200 bg-white p-3" aria-label={t(`${SCOPE}.add.${kind}`)} onSubmit={submit} onKeyDown={leaveOnEscape(onCancel)} noValidate>
      <TextFields kind={kind} form={form} first={first} />
      <AfterPicture projectId={projectId} write={add} />
      {add.isError && !brokenOff(add.error) && <Alert tone="danger">{answerLost(add.error) ? t(`${SCOPE}.addLost`) : toErrorText(t, add.error, SCOPE)}</Alert>}
      <div className="flex gap-2">
        <Button ref={button} type="submit" loading={add.isPending} disabled={full}>{t(`${SCOPE}.addYes`)}</Button>
        <Button type="button" variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
      </div>
    </form>
  );
}

type Erase = Pick<ReturnType<typeof useDeleteTile>, 'isPending' | 'isPaused' | 'error'>;

/** The question before a tile is deleted. It may stand in a form, so its buttons must not send that. */
export function DeleteQuestion({ projectId, tile, name, erase: { isPending: busy, isPaused, error }, onYes, onNo, onQuestion }: {
  projectId: string;
  tile: Tile;
  name: string;
  erase: Erase;
  onYes: () => void;
  onNo: () => void;
  /** The question stands, or is gone again. */
  onQuestion: (open: boolean) => void;
}) {
  const { t } = useTranslation();
  const no = useRef<HTMLButtonElement>(null);
  const tell = useRef(onQuestion);
  useEffect(() => {
    tell.current = onQuestion;
  });
  useEffect(() => {
    tell.current(true);
    return () => tell.current(false);
  }, []);
  // At first, and again after a refusal: a disabled button loses the focus.
  useEffect(() => {
    if (!busy) no.current?.focus();
  }, [busy]);
  return (
    <div
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation(); // the form around it stays
        if (!busy) onNo();
      }}
    >
      <Alert tone="danger">
        <p>{t(tile.kind === 'PHOTO' ? `${SCOPE}.deletePhoto` : `${SCOPE}.deleteConfirm`, { name })}</p>
        {error != null && <p className="mt-1 font-semibold">{toErrorText(t, error, SCOPE)}</p>}
        <div className="mt-2 flex gap-2">
          <Button type="button" size="sm" variant="danger" className="h-11" loading={busy} onClick={onYes}>{t('common.delete')}</Button>
          <Button type="button" size="sm" variant="secondary" className="h-11" ref={no} disabled={busy} onClick={onNo}>{t('common.cancel')}</Button>
        </div>
      </Alert>
      <AfterPicture projectId={projectId} write={{ isPending: busy, isPaused }} />
    </div>
  );
}

const STANDARD = '';
const GONE = 'gone';

/** Changes a tile. Only what was changed is sent, so a change of another field in another tab stays. */
export function EditForm({ projectId, item, product, place, count, remove, beforeWrite, onQuestion, onMove, onSaved, onFailed, onCancel }: {
  projectId: string;
  item: BoardTile;
  /** The product behind the tile while it is offered. */
  product: EditorProduct | undefined;
  /** Counted from 0. */
  place: number;
  count: number;
  remove: Erase & { run: () => void; reset: () => void };
  /** Sends an order that still waits. */
  beforeWrite: () => void;
  onQuestion: (open: boolean) => void;
  onMove: (to: number) => void;
  onSaved: () => void;
  onFailed: (error: unknown) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const { tile, facts } = item;
  const id = useId();
  const save = useUpdateTile(projectId);
  // What the form began with: another tab's change that arrives meanwhile is neither shown over the typing nor sent back.
  const [start] = useState(tile);
  const form = useTileText(tile.kind, { text: tile.text ?? '', hex: tile.colorHex ?? '' });
  const variants = product?.variants.filter((v) => v.available) ?? [];
  const startVariant = facts.notice === 'variantGone' ? GONE : (tile.variantId ?? STANDARD);
  const [variant, setVariant] = useState<string | null>(null);
  const [visible, setVisible] = useState(tile.clientVisible);
  const [target, setTarget] = useState<number | null>(null);
  const [asking, setAsking] = useState(false);
  const first = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const bin = useRef<HTMLButtonElement>(null);
  useEffect(() => (first.current ?? heading.current)?.focus(), []);
  const button = useRef<HTMLButtonElement>(null);
  useFocusAfterRefusal(save.isError, button, heading);
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current && !asking) bin.current?.focus();
    asked.current = asking;
  }, [asking]);
  const name = tileName(t, tile, facts);
  const stopAsking = () => {
    remove.reset();
    setAsking(false);
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    form.check();
    if (form.bad) return first.current?.focus();
    const text = form.text.trim() || null;
    const change: TileChange = {
      ...(text !== start.text && { text }),
      ...(start.colorHex !== null && form.colorHex !== start.colorHex && { colorHex: form.colorHex! }),
      ...(variant !== null && variant !== startVariant && { variantId: variant || null }),
      ...(visible !== start.clientVisible && { clientVisible: visible }),
    };
    const done = () => {
      if (target !== null && target !== place) onMove(target);
      onSaved();
    };
    if (Object.keys(change).length === 0) return done();
    beforeWrite();
    void save.mutateAsync({ id: tile.id, change }).then(done, onFailed);
  };

  return (
    <form className="space-y-3 rounded-xl border border-emerald-500 bg-white p-3" aria-labelledby={`${id}-title`} onSubmit={submit} onKeyDown={leaveOnEscape(!asking ? onCancel : remove.isPending ? () => undefined : stopAsking)} noValidate>
      <div className="flex items-center gap-3">
        <TileSurface tile={tile} image={facts.image} small />
        <h2 id={`${id}-title`} ref={heading} tabIndex={-1} className="min-w-0 break-words text-sm font-semibold outline-none">
          {t(`${SCOPE}.editTitle`, { name, place: place + 1 })}
        </h2>
      </div>
      <TextFields kind={tile.kind} form={form} first={first} />
      {(variants.length > 0 || (product && startVariant === GONE)) && (
        <Select label={t(`${SCOPE}.fields.variant`)} value={variant ?? startVariant} onChange={(e) => setVariant(e.target.value)}>
          {startVariant === GONE && <option value={GONE} disabled>{t(`${SCOPE}.variantGoneOption`, { name: tile.variantName })}</option>}
          <option value={STANDARD}>{t(`${SCOPE}.standard`)}</option>
          {variants.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </Select>
      )}
      {count > 1 && (
        <Select className="max-w-40" label={t(`${SCOPE}.fields.place`)} value={target ?? place} onChange={(e) => setTarget(Number(e.target.value))}>
          {Array.from({ length: count }, (_, at) => <option key={at} value={at}>{at + 1}</option>)}
        </Select>
      )}
      <Checkbox className="min-h-11 items-center" checked={visible} onChange={(e) => setVisible(e.target.checked)}>{t(`${SCOPE}.fields.clientVisible`)}</Checkbox>
      {save.isError && !isGone(save.error) && <Alert tone="danger">{toErrorText(t, save.error, SCOPE)}</Alert>}
      <AfterPicture projectId={projectId} write={save} />
      {asking ? (
        <DeleteQuestion
          projectId={projectId}
          tile={tile}
          name={name}
          erase={remove}
          onYes={remove.run}
          onNo={stopAsking}
          onQuestion={onQuestion}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button ref={button} type="submit" loading={save.isPending}>{t('common.save')}</Button>
          <Button type="button" variant="secondary" onClick={onCancel}>{t('common.cancel')}</Button>
          <Button type="button" variant="ghost" ref={bin} className="ml-auto text-danger-600" onClick={() => setAsking(true)}>{t('common.delete')}</Button>
        </div>
      )}
    </form>
  );
}
