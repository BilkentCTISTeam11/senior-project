import { Check } from 'lucide-react';
import { type KeyboardEvent, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { formatDims, formatPrice } from '../../catalog/catalog.api';
import {
  type FamilyAxis,
  type FamilyMember,
  familyAxisFlags,
  familyHeadingKeys,
  pickerMembers,
  priceDelta,
} from '../../catalog/family';
import { cn } from '../../lib/cn';

/** Optional per-option state a host (the editor sheet) layers over the plain customer picker. */
export interface FamilyOptionState {
  /** Short visible hint under the option, e.g. "yerinde değişir". */
  note?: string | null;
  /** Not selectable. The option stays focusable and announces `reason` (never silently dropped). */
  disabled?: boolean;
  reason?: string | null;
}

interface Props {
  family: { id: string; axis: FamilyAxis; members: readonly FamilyMember[] };
  /** Product id of the selected option. */
  selectedId: string;
  onSelect: (member: FamilyMember) => void;
  optionState?: (member: FamilyMember) => FamilyOptionState | undefined;
  className?: string;
  /** Marks the group busy while the chosen option's page loads. */
  busy?: boolean;
}

/**
 * CV2-05v-3a: the colour / material / size options of a product family.
 *
 * - The group heading comes from the family's union axis (`Renk`, `Malzeme · Boyut`, else `Seçenekler`).
 * - The chip kind is the API's `chip` field, never the label text: `colour` a dot, `text` a text chip, `photo` the
 *   member's own first photograph. The label stays the accessible name of every option, and the selected option is
 *   marked with a ring AND a check, never colour alone.
 * - `role="radiogroup"` with roving focus: arrows move focus, Space / Enter choose (choosing navigates, so arrows do
 *   not choose on their own).
 */
export function FamilyPicker({
  family,
  selectedId,
  onSelect,
  optionState,
  className,
  busy,
}: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  const group = useRef<HTMLDivElement>(null);
  const members = pickerMembers(family.members);
  if (members.length < 2) return null;
  const selected = members.find((m) => m.productId === selectedId) ?? members[0]!;

  const move = (event: KeyboardEvent<HTMLDivElement>) => {
    const radios = Array.from(group.current?.querySelectorAll<HTMLElement>('[role="radio"]') ?? []);
    const at = radios.indexOf(document.activeElement as HTMLElement);
    if (at < 0) return;
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowDown'
        ? (at + 1) % radios.length
        : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
          ? (at - 1 + radios.length) % radios.length
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? radios.length - 1
              : -1;
    if (next < 0) return;
    event.preventDefault();
    radios[next]!.focus();
  };

  return (
    <div className={className} data-testid="family-picker">
      <p id={headingId} className="mb-2 text-xs font-medium text-ink-500">
        {familyHeadingKeys(family.axis)
          .map((key) => t(key))
          .join(' · ')}
      </p>
      <div
        ref={group}
        role="radiogroup"
        aria-labelledby={headingId}
        aria-busy={busy || undefined}
        onKeyDown={move}
        className="flex flex-wrap gap-2"
      >
        {members.map((member) => (
          <FamilyOption
            key={member.productId}
            member={member}
            checked={member.productId === selected.productId}
            tabbable={member.productId === selected.productId}
            delta={
              member.productId === selected.productId
                ? null
                : priceDelta(member.price, selected.price)
            }
            state={optionState?.(member)}
            onSelect={onSelect}
          />
        ))}
      </div>
    </div>
  );
}

function FamilyOption({
  member,
  checked,
  tabbable,
  delta,
  state,
  onSelect,
}: {
  member: FamilyMember;
  checked: boolean;
  tabbable: boolean;
  delta: number | null;
  state?: FamilyOptionState;
  onSelect: (member: FamilyMember) => void;
}) {
  const { t } = useTranslation();
  const detailsId = useId();
  const disabled = state?.disabled === true || !member.available;
  const details = [
    familyAxisFlags(member.axis).size ? formatDims(member) : null,
    delta !== null
      ? `${delta > 0 ? '+' : '−'}${formatPrice(Math.abs(delta), member.currency)}`
      : null,
    state?.note ?? null,
    disabled ? (state?.reason ?? t('catalog.family.unavailableOption')) : null,
  ].filter((part): part is string => Boolean(part));
  const photo = member.chip === 'photo';
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-disabled={disabled || undefined}
      aria-label={member.label}
      aria-describedby={details.length > 0 ? detailsId : undefined}
      tabIndex={tabbable ? 0 : -1}
      data-chip={member.chip}
      data-testid={`family-option-${member.slug}`}
      onClick={() => {
        if (!disabled && !checked) onSelect(member);
      }}
      title={photo ? t('catalog.family.photoOption', { label: member.label }) : undefined}
      className={cn(
        'relative flex min-h-11 min-w-11 items-center gap-2 rounded-xl bg-white text-left text-sm ring-1 transition-shadow',
        photo ? 'flex-col px-1.5 py-1.5' : 'px-3 py-1.5',
        checked ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
        disabled ? 'cursor-not-allowed' : 'cursor-pointer',
      )}
    >
      {photo && (
        <span
          className={cn(
            'block size-14 shrink-0 overflow-hidden rounded-lg bg-ink-100',
            disabled && 'opacity-50',
          )}
        >
          {member.thumbnailUrl && (
            <img
              src={member.thumbnailUrl}
              alt=""
              loading="lazy"
              className="size-full object-cover"
            />
          )}
        </span>
      )}
      {member.chip === 'colour' && member.colourHex && (
        <span
          className={cn(
            'size-5 shrink-0 rounded-full border border-ink-500',
            disabled && 'opacity-50',
          )}
          style={{ background: member.colourHex }}
          aria-hidden
        />
      )}
      <span className="flex min-w-0 flex-col">
        <span className={cn('font-medium leading-tight', disabled && 'opacity-50')}>
          {member.label}
        </span>
        {details.length > 0 && (
          // Never dimmed, also for a disabled option: the reason is the information the user needs.
          <span id={detailsId} className="text-xs text-ink-700">
            {details.join(' · ')}
          </span>
        )}
      </span>
      {checked && (
        <span
          className={cn(
            'flex size-4 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white',
            photo && 'absolute right-1 top-1',
          )}
          aria-hidden
        >
          <Check className="size-3" strokeWidth={3} />
        </span>
      )}
    </button>
  );
}
