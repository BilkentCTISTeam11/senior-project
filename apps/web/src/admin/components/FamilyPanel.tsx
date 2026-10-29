import { type TFunction } from 'i18next';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import {
  ADMIN_FAMILY_AXES,
  type AdminFamily,
  type AdminFamilyMember,
  axisAllowsColour,
  checkDraft,
  cleanLabel,
  draftOf,
  FAMILY_LABEL_MAX,
  type MemberDraft,
  nameDiverges,
  normaliseHex,
  pickerHex,
} from '../family';
import { useUpdateFamilyMember } from '../products.api';
import { adminButton, adminControl } from '../styles';
import { AdminCard } from './AdminCard';
import { apiErrorMessage } from './apiErrorMessage';
import { AdminWrite, useAdminReadOnly } from './AdminWrite';
import { StatusChip } from './StatusChip';

/** A server refusal of the family edit in words: its own text per code, else the console's generic ones. */
export function familyErrorMessage(t: TFunction, error: unknown): string | null {
  if (!error) return null;
  if (isApiError(error)) {
    const specific = t(`admin.family.errors.${error.code}`, { defaultValue: '' });
    if (specific) return specific;
    if (error.statusCode === 409) return t('admin.family.errors.CONFLICT');
  }
  return apiErrorMessage(t, error);
}

const MIN_TARGET = 'min-h-11';

/**
 * CV2-05v-3c: the family a product belongs to (A11 detail). Every member is listed, hidden and deleted ones too, so one colour is
 * moderated with its context. An admin may correct a member's label, swatch colour, axis, order and default (owner answer Q2);
 * every edit is audited by the API. Members cannot be created, detached or moved between families here, and a label edit does not
 * rename the product (the form says so).
 */
export function FamilyPanel({ currentId, family }: { currentId: string; family: AdminFamily }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const readOnly = useAdminReadOnly();
  const triggers = useRef(new Map<string, HTMLButtonElement | null>());
  const returnFocusTo = useRef<string | null>(null);

  // Closing the form hands the focus back to the button that opened it.
  useEffect(() => {
    if (editing === null && returnFocusTo.current) {
      triggers.current.get(returnFocusTo.current)?.focus();
      returnFocusTo.current = null;
    }
  }, [editing]);

  const close = () => {
    returnFocusTo.current = editing;
    setEditing(null);
  };

  return (
    <AdminCard title={t('admin.family.title')} subtitle={t('admin.family.subtitle')} className="min-w-0">
      <div data-testid="admin-family" className="space-y-3">
        <p className="text-[13px] text-ink-700">{t('admin.family.summary', { total: family.members.length, visible: family.visibleCount })}</p>
        {family.visibleCount < 2 && (
          <p role="note" className="rounded-[10px] bg-ink-100 px-3 py-2 text-[13px] text-ink-700">
            {t('admin.family.notEffective')}
          </p>
        )}
        {readOnly && <p className="text-[13px] text-ink-700">{t('admin.access.readOnlyHint')}</p>}
        {/* The live region exists before its text does, so screen readers announce the save. */}
        <p role="status" className="min-h-[1.25rem] text-[13px] font-semibold text-success-600">
          {saved ? t('admin.family.form.saved', { label: saved }) : ''}
        </p>
        <ul aria-label={t('admin.family.membersLabel')} className="divide-y divide-ink-200">
          {family.members.map((member) => (
            <MemberRow
              key={member.id}
              member={member}
              current={member.id === currentId}
              editing={editing === member.id}
              setTrigger={(node) => triggers.current.set(member.id, node)}
              onEdit={() => {
                setSaved(null);
                setEditing(member.id);
              }}
              onClose={close}
              onSaved={(label) => {
                setSaved(label);
                close();
              }}
            />
          ))}
        </ul>
        <p className="text-xs text-ink-500">{t('admin.family.form.audited')}</p>
      </div>
    </AdminCard>
  );
}

function MemberRow({
  member,
  current,
  editing,
  setTrigger,
  onEdit,
  onClose,
  onSaved,
}: {
  member: AdminFamilyMember;
  current: boolean;
  editing: boolean;
  setTrigger: (node: HTMLButtonElement | null) => void;
  onEdit: () => void;
  onClose: () => void;
  onSaved: (label: string) => void;
}) {
  const { t } = useTranslation();
  const deleted = member.status === 'DELETED';
  const diverges = nameDiverges(member.name, member.label);
  const tone = member.visible ? 'success' : 'neutral';
  return (
    <li data-testid={`family-member-${member.id}`} className="py-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          {member.thumbnailUrl ? (
            <img src={member.thumbnailUrl} alt="" className="size-12 shrink-0 rounded-[8px] bg-ink-100 object-cover" />
          ) : (
            <span aria-hidden className="size-12 shrink-0 rounded-[8px] bg-ink-100" />
          )}
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              {member.colourHex && (
                <span
                  aria-hidden
                  data-testid="family-swatch"
                  className="size-4 shrink-0 rounded-full border border-ink-300"
                  style={{ backgroundColor: member.colourHex }}
                />
              )}
              <span className="break-words text-sm font-semibold text-ink-950">{member.label}</span>
              {current && <StatusChip tone="info">{t('admin.family.thisProduct')}</StatusChip>}
              {member.isDefault && <StatusChip tone="info">{t('admin.family.default')}</StatusChip>}
              <StatusChip tone={tone}>{t(`admin.family.status.${member.status}`)}</StatusChip>
              {member.takenDown && <StatusChip tone="danger">{t('admin.family.takenDown')}</StatusChip>}
              {diverges && <StatusChip tone="warning">{t('admin.family.nameDiffers')}</StatusChip>}
            </div>
            <p className="break-words text-xs text-ink-700">
              <span className="text-ink-500">{t('admin.family.productName')}: </span>
              {deleted || current ? (
                member.name
              ) : (
                <Link to={`/admin/products/${member.id}`} className="font-semibold text-copper-600 hover:underline">
                  {member.name}
                </Link>
              )}
            </p>
            <p className="text-xs text-ink-500">
              {t(`admin.family.axes.${member.axis}`)} · {t('admin.family.order')} {member.sortOrder}
              {member.colourHex ? ` · ${member.colourHex}` : ''}
            </p>
          </div>
        </div>
        {!deleted && (
          <AdminWrite>
            <Button
              ref={setTrigger}
              type="button"
              variant="secondary"
              size="sm"
              className={cn('self-start sm:self-center', MIN_TARGET)}
              aria-expanded={editing}
              aria-label={t('admin.family.editFor', { label: member.label })}
              disabled={editing}
              onClick={onEdit}
            >
              {t('admin.family.edit')}
            </Button>
          </AdminWrite>
        )}
      </div>
      {editing && <MemberForm member={member} onClose={onClose} onSaved={onSaved} />}
    </li>
  );
}

const fieldLabel = 'block text-xs font-semibold text-ink-700';
const hint = 'text-xs text-ink-500';
const errorText = 'text-xs text-danger-600';

function MemberForm({ member, onClose, onSaved }: { member: AdminFamilyMember; onClose: () => void; onSaved: (label: string) => void }) {
  const { t } = useTranslation();
  const id = useId();
  const save = useUpdateFamilyMember();
  const [draft, setDraft] = useState<MemberDraft>(() => draftOf(member));
  const [touched, setTouched] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  const errorBox = useRef<HTMLParagraphElement>(null);
  const edit = (patch: Partial<MemberDraft>) => setDraft((current) => ({ ...current, ...patch }));

  useEffect(() => first.current?.focus(), []);

  const check = checkDraft(member, draft);
  const carriesColour = axisAllowsColour(draft.axis);
  const labelError = check.label && (touched || draft.label !== member.label) ? t(`admin.family.validation.label.${check.label}`) : null;
  const colourError = check.colour ? t('admin.family.validation.colour') : null;
  const orderError = check.sortOrder ? t('admin.family.validation.order') : null;
  const failure = familyErrorMessage(t, save.error);
  // While saving every field is disabled and loses the focus: after a refusal it goes to the alert (then the person can tab back).
  useEffect(() => {
    if (failure && !save.isPending) errorBox.current?.focus();
  }, [failure, save.isPending]);
  const labelChanged = cleanLabel(draft.label) !== member.label;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setTouched(true);
    if (!check.patch || save.isPending) return;
    save.mutate({ id: member.id, ...check.patch }, { onSuccess: () => onSaved(cleanLabel(draft.label)) });
  };

  const ids = { label: `${id}-label`, axis: `${id}-axis`, colour: `${id}-colour`, hex: `${id}-hex`, order: `${id}-order`, def: `${id}-default` };
  return (
    <form
      onSubmit={submit}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !save.isPending) onClose();
      }}
      noValidate
      aria-labelledby={`${id}-title`}
      data-testid="family-member-form"
      className="mt-3 space-y-4 rounded-[12px] border border-ink-200 bg-ink-50 p-4"
    >
      <h3 id={`${id}-title`} className="text-sm font-semibold text-ink-950">
        {t('admin.family.form.title', { label: member.label })}
      </h3>

      <div className="space-y-1.5">
        <label htmlFor={ids.label} className={fieldLabel}>
          {t('admin.family.form.label')}
        </label>
        <input
          ref={first}
          id={ids.label}
          value={draft.label}
          autoComplete="off"
          disabled={save.isPending}
          aria-invalid={labelError ? true : undefined}
          aria-describedby={`${ids.label}-hint${labelError ? ` ${ids.label}-error` : ''}`}
          onChange={(event) => edit({ label: event.target.value })}
          onBlur={() => setTouched(true)}
          className={adminControl}
        />
        <p id={`${ids.label}-hint`} className={hint}>
          {t('admin.family.form.labelHint', { count: [...cleanLabel(draft.label)].length, max: FAMILY_LABEL_MAX })}
        </p>
        {labelError && (
          <p id={`${ids.label}-error`} role="alert" className={errorText}>
            {labelError}
          </p>
        )}
        <p data-testid="family-rename-note" className={cn('text-xs', labelChanged ? 'font-semibold text-ink-950' : 'text-ink-700')}>
          {t('admin.family.form.renameNote', { name: member.name })}
        </p>
      </div>

      <div className="space-y-1.5">
        <label htmlFor={ids.axis} className={fieldLabel}>
          {t('admin.family.form.axis')}
        </label>
        <select
          id={ids.axis}
          value={draft.axis}
          disabled={save.isPending}
          onChange={(event) => edit({ axis: event.target.value as MemberDraft['axis'] })}
          className={adminControl}
        >
          {ADMIN_FAMILY_AXES.map((axis) => (
            <option key={axis} value={axis}>
              {t(`admin.family.axes.${axis}`)}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="space-y-1.5" disabled={save.isPending || !carriesColour} aria-describedby={`${ids.colour}-hint`}>
        <legend className={fieldLabel}>{t('admin.family.form.colour')}</legend>
        <div className="flex items-center gap-2">
          <input
            type="color"
            aria-label={t('admin.family.form.colourPicker')}
            value={pickerHex(draft)}
            onChange={(event) => edit({ colour: event.target.value })}
            className="size-11 shrink-0 cursor-pointer rounded-[9px] border border-ink-200 bg-white p-1 disabled:cursor-not-allowed disabled:opacity-50"
          />
          <input
            id={ids.hex}
            aria-label={t('admin.family.form.colourHex')}
            value={draft.colour}
            placeholder="#rrggbb"
            inputMode="text"
            autoComplete="off"
            spellCheck={false}
            aria-invalid={colourError ? true : undefined}
            aria-describedby={colourError ? `${ids.hex}-error` : undefined}
            onChange={(event) => edit({ colour: event.target.value })}
            onBlur={() => {
              const hex = normaliseHex(draft.colour);
              if (hex) edit({ colour: hex });
            }}
            className={cn(adminControl, 'min-w-0 flex-1 font-mono')}
          />
          <Button type="button" variant="secondary" size="sm" className={MIN_TARGET} disabled={draft.colour === ''} onClick={() => edit({ colour: '' })}>
            {t('admin.family.form.colourClear')}
          </Button>
        </div>
        <p id={`${ids.colour}-hint`} className={hint}>
          {carriesColour ? t('admin.family.form.colourHint') : t(member.colourHex ? 'admin.family.form.colourDropped' : 'admin.family.form.colourNone')}
        </p>
        {colourError && (
          <p id={`${ids.hex}-error`} role="alert" className={errorText}>
            {colourError}
          </p>
        )}
      </fieldset>

      <div className="space-y-1.5">
        <label htmlFor={ids.order} className={fieldLabel}>
          {t('admin.family.form.order')}
        </label>
        <input
          id={ids.order}
          type="number"
          inputMode="numeric"
          min={0}
          max={1000}
          step={1}
          value={draft.sortOrder}
          disabled={save.isPending}
          aria-invalid={orderError ? true : undefined}
          aria-describedby={`${ids.order}-hint${orderError ? ` ${ids.order}-error` : ''}`}
          onChange={(event) => edit({ sortOrder: event.target.value })}
          className={cn(adminControl, 'sm:max-w-[160px]')}
        />
        <p id={`${ids.order}-hint`} className={hint}>
          {t('admin.family.form.orderHint')}
        </p>
        {orderError && (
          <p id={`${ids.order}-error`} role="alert" className={errorText}>
            {orderError}
          </p>
        )}
      </div>

      <div className="space-y-1">
        <label htmlFor={ids.def} className={cn('flex items-center gap-3 text-sm text-ink-950', MIN_TARGET)}>
          <input
            id={ids.def}
            type="checkbox"
            checked={draft.isDefault}
            disabled={save.isPending || member.isDefault || !member.visible}
            aria-describedby={`${ids.def}-hint`}
            onChange={(event) => edit({ isDefault: event.target.checked })}
            className="size-5"
          />
          {t('admin.family.form.default')}
        </label>
        <p id={`${ids.def}-hint`} className={hint}>
          {member.isDefault
            ? t('admin.family.form.defaultLocked')
            : member.visible
              ? t('admin.family.form.defaultHint')
              : t('admin.family.form.defaultHidden')}
        </p>
      </div>

      {failure && (
        <p ref={errorBox} tabIndex={-1} role="alert" data-testid="family-form-error" className="text-sm text-danger-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-copper-500/40">
          {failure}
        </p>
      )}
      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button type="button" variant="secondary" className={cn(adminButton.secondary, MIN_TARGET)} disabled={save.isPending} onClick={onClose}>
          {t('admin.family.form.cancel')}
        </Button>
        <Button type="submit" variant="primary" className={cn(adminButton.primary, MIN_TARGET)} loading={save.isPending} disabled={!check.changed || !check.valid}>
          {t('admin.family.form.save')}
        </Button>
      </div>
    </form>
  );
}
