import { type FormEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { showToast } from '../../components/ui/Toast';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { LocationMap } from '../../vendor/components/LocationMap';
import { Panel } from '../../vendor/components/ReviewParts';
import { toErrorText } from '../../lib/errorText';
import {
  type ContactOption,
  type OpeningHours,
  type StoreLocation,
  type VerifyResult,
  type Weekday,
  WEEKDAYS,
  useDeleteLocation,
  useSaveLocation,
  useSetHours,
  useStoreLocations,
  useStoreProfile,
  useUpdateStoreProfile,
  useVerifyLocation,
} from '../../vendor/store.api';

const CONTACT_OPTIONS: ContactOption[] = ['inquiry', 'directions', 'website'];
const DEFAULT_DAY = { open: '10:00', close: '19:00' };

type Status = 'verified' | 'mismatch' | 'unverified' | 'noPin';
const statusOf = (l: StoreLocation): Status =>
  l.latitude === null
    ? 'noPin'
    : l.verifiedAt
      ? 'verified'
      : l.pinDeviationM !== null
        ? 'mismatch'
        : 'unverified';
const statusTone: Record<Status, string> = {
  verified: 'text-emerald-600',
  mismatch: 'text-warning-600',
  unverified: 'text-ink-500',
  noPin: 'text-danger-600',
};

/** "Pzt–Cmt 10:00–19:00" style summary of the weekly hours for the list. */
function summarize(
  hours: OpeningHours | null,
  dayName: (d: Weekday) => string,
  closed: string,
): string {
  const open = WEEKDAYS.filter((d) => hours?.[d]);
  if (open.length === 0) return closed;
  const first = hours![open[0]!]!;
  const same = open.every(
    (d) => hours![d]!.open === first.open && hours![d]!.close === first.close,
  );
  const range =
    open.length === 1
      ? dayName(open[0]!)
      : `${dayName(open[0]!)}–${dayName(open[open.length - 1]!)}`;
  return same ? `${range} ${first.open}–${first.close}` : range;
}

/**
 * V25 Mağaza Konumları [FR-VND-03, UC-34]: pins on a map, address verification, weekly opening hours and which contact
 * options customers see. The OWNER edits; everyone else reads.
 */
export function VendorLocationsPage() {
  const { t } = useTranslation();
  const { isOwner, canWrite } = useVendorAccess();
  const locations = useStoreLocations();
  const profile = useStoreProfile();
  const updateProfile = useUpdateStoreProfile();
  const save = useSaveLocation();
  const [picked, setPicked] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const editable = isOwner && canWrite;

  const items = locations.data ?? [];
  const selectedId = picked && items.some((l) => l.id === picked) ? picked : (items[0]?.id ?? null);
  const selected = items.find((l) => l.id === selectedId) ?? null;
  const dayName = (d: Weekday) => t(`vendorLocations.dayShort.${d}`);

  const movePin = (id: string, latitude: number, longitude: number) =>
    save.mutate(
      { id, input: { latitude, longitude } },
      { onSuccess: () => showToast(t('vendorLocations.pinMoved')) },
    );

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link to="/vendor/store" className="text-xs text-ink-500 hover:text-ink-950">
            ← {t('vendorStore.title')}
          </Link>
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorLocations.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorLocations.subtitle')}</p>
        </div>
        {editable && (
          <Button size="sm" onClick={() => setAdding(true)}>
            {t('vendorLocations.new')}
          </Button>
        )}
      </div>

      {!isOwner && <Alert tone="info">{t('vendorLocations.ownerOnly')}</Alert>}
      {locations.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button variant="secondary" size="sm" onClick={() => void locations.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {locations.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {save.isError && <Alert tone="danger">{errorText(save.error, t)}</Alert>}

      {locations.data && (
        <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_480px]">
          <Panel title={t('vendorLocations.map')}>
            <div className="h-[460px]">
              <LocationMap
                locations={items}
                selectedId={selectedId}
                onSelect={setPicked}
                onMovePin={editable ? movePin : undefined}
              />
            </div>
            {selected && <PinStatus key={selected.id} location={selected} editable={editable} />}
          </Panel>

          <div className="space-y-4">
            <Panel title={t('vendorLocations.list')}>
              {adding && editable && (
                <LocationForm
                  onDone={(id) => {
                    setAdding(false);
                    if (id) setPicked(id);
                  }}
                />
              )}
              <ul className="space-y-2.5">
                {items.map((l) => {
                  const status = statusOf(l);
                  return (
                    <li key={l.id}>
                      <button
                        type="button"
                        onClick={() => setPicked(l.id)}
                        aria-pressed={l.id === selectedId}
                        data-testid="location-row"
                        className={cn(
                          'block w-full rounded-xl border p-4 text-left',
                          l.id === selectedId
                            ? 'border-emerald-500 bg-emerald-100/50'
                            : 'border-ink-200 bg-white hover:bg-ink-50',
                        )}
                      >
                        <span className="block text-sm font-semibold text-ink-950">{l.name}</span>
                        <span className="block text-xs text-ink-500">
                          {l.appointmentOnly ? `${t('vendorLocations.byAppointment')} · ` : ''}
                          {summarize(l.openingHours, dayName, t('vendorLocations.noHours'))}
                        </span>
                        <span
                          className={cn('mt-1 block text-xs font-semibold', statusTone[status])}
                        >
                          {t(`vendorLocations.status.${status}`)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </Panel>

            {selected && (
              <LocationDetail
                key={selected.id}
                location={selected}
                editable={editable}
                canDelete={items.length > 1}
              />
            )}

            <Panel title={t('vendorLocations.contact')}>
              <ul className="divide-y divide-ink-200">
                {CONTACT_OPTIONS.map((option) => {
                  const on = profile.data?.contactPrefs[option] ?? true;
                  return (
                    <li
                      key={option}
                      className="flex items-center justify-between gap-3 py-2.5 text-sm"
                    >
                      <label htmlFor={`contact-${option}`} className="text-ink-700">
                        {t(`vendorLocations.contactOption.${option}`)}
                      </label>
                      <input
                        id={`contact-${option}`}
                        type="checkbox"
                        checked={on}
                        disabled={!editable || !profile.data || updateProfile.isPending}
                        onChange={(e) =>
                          updateProfile.mutate({ contactPrefs: { [option]: e.target.checked } })
                        }
                        className="size-5 accent-emerald-500"
                      />
                    </li>
                  );
                })}
              </ul>
              <p className="mt-3 text-xs text-ink-500">{t('vendorLocations.contactNote')}</p>
            </Panel>
          </div>
        </div>
      )}
    </section>
  );
}

function errorText(
  error: unknown,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  return isApiError(error)
    ? toErrorText(t, error, 'vendorLocations')
    : t('common.error');
}

/** The banner under the map: how far the pin is from the address, with the re-check action. */
function PinStatus({ location, editable }: { location: StoreLocation; editable: boolean }) {
  const { t } = useTranslation();
  const verify = useVerifyLocation();
  const [result, setResult] = useState<VerifyResult | null>(null);
  const status = statusOf(location);
  const deviation = result?.deviationM ?? location.pinDeviationM;

  let body: { title: string; text: string; tone: 'ok' | 'warn' | 'info' };
  if (result?.status === 'UNAVAILABLE') {
    body = {
      title: t('vendorLocations.pin.unavailable'),
      text: t('vendorLocations.pin.unavailableHint'),
      tone: 'info',
    };
  } else if (status === 'noPin') {
    body = {
      title: t('vendorLocations.pin.none'),
      text: t('vendorLocations.pin.noneHint'),
      tone: 'warn',
    };
  } else if (status === 'mismatch') {
    body = {
      title: t('vendorLocations.pin.mismatch', { meters: deviation }),
      text: t('vendorLocations.pin.mismatchHint'),
      tone: 'warn',
    };
  } else if (status === 'verified') {
    body = {
      title: t('vendorLocations.pin.verified', { meters: deviation }),
      text: t('vendorLocations.pin.verifiedHint'),
      tone: 'ok',
    };
  } else {
    body = {
      title: t('vendorLocations.pin.unchecked'),
      text: t('vendorLocations.pin.uncheckedHint'),
      tone: 'info',
    };
  }

  return (
    <div
      className={cn(
        'mt-3 flex flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3',
        body.tone === 'ok'
          ? 'bg-emerald-100'
          : body.tone === 'warn'
            ? 'bg-copper-100'
            : 'bg-ink-100',
      )}
      data-testid="pin-status"
    >
      <div>
        <p
          className={cn(
            'text-sm font-semibold',
            body.tone === 'warn' ? 'text-warning-600' : 'text-emerald-600',
          )}
        >
          {body.title}
        </p>
        <p className="text-xs text-ink-700">{body.text}</p>
      </div>
      {editable && status !== 'noPin' && (
        <Button
          size="sm"
          variant="secondary"
          loading={verify.isPending}
          onClick={() => verify.mutate(location.id, { onSuccess: setResult })}
        >
          {t('vendorLocations.verify')}
        </Button>
      )}
    </div>
  );
}

function LocationForm({ onDone }: { onDone: (id?: string) => void }) {
  const { t } = useTranslation();
  const save = useSaveLocation();
  const [form, setForm] = useState({ name: '', address: '', city: '', district: '' });
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      {
        input: {
          name: form.name.trim(),
          address: form.address.trim(),
          city: form.city.trim(),
          district: form.district.trim() || undefined,
        },
      },
      {
        onSuccess: (created) => {
          showToast(t('vendorLocations.added'));
          onDone((created as StoreLocation).id);
        },
      },
    );
  };

  return (
    <form
      onSubmit={submit}
      className="mb-4 space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-4"
      data-testid="location-form"
    >
      <Field
        label={t('vendorLocations.name')}
        value={form.name}
        onChange={(e) => set('name')(e.target.value)}
        required
        minLength={2}
        maxLength={80}
      />
      <Field
        label={t('vendorLocations.address')}
        value={form.address}
        onChange={(e) => set('address')(e.target.value)}
        required
        minLength={5}
        maxLength={240}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label={t('vendorLocations.city')}
          value={form.city}
          onChange={(e) => set('city')(e.target.value)}
          required
          minLength={2}
          maxLength={60}
        />
        <Field
          label={t('vendorLocations.district')}
          value={form.district}
          onChange={(e) => set('district')(e.target.value)}
          maxLength={60}
        />
      </div>
      <p className="text-xs text-ink-500">{t('vendorLocations.addHint')}</p>
      {save.isError && <Alert tone="danger">{errorText(save.error, t)}</Alert>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={save.isPending}>
          {t('vendorLocations.add')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => onDone()}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** Address fields and the weekly hours of the selected location. */
function LocationDetail({
  location,
  editable,
  canDelete,
}: {
  location: StoreLocation;
  editable: boolean;
  canDelete: boolean;
}) {
  const { t } = useTranslation();
  const save = useSaveLocation();
  const setHours = useSetHours();
  const remove = useDeleteLocation();
  const [fields, setFields] = useState({
    name: location.name,
    address: location.address,
    city: location.city,
    district: location.district ?? '',
  });
  const [hours, setHoursState] = useState<OpeningHours>(location.openingHours ?? {});
  const [appointmentOnly, setAppointmentOnly] = useState(location.appointmentOnly);

  const fieldsDirty =
    fields.name !== location.name ||
    fields.address !== location.address ||
    fields.city !== location.city ||
    fields.district !== (location.district ?? '');
  const hoursDirty =
    appointmentOnly !== location.appointmentOnly ||
    JSON.stringify(hours) !== JSON.stringify(location.openingHours ?? {});

  const toggleDay = (day: Weekday, open: boolean) =>
    setHoursState((h) => ({ ...h, [day]: open ? (h[day] ?? DEFAULT_DAY) : null }));
  const setTime = (day: Weekday, key: 'open' | 'close', value: string) =>
    setHoursState((h) => ({ ...h, [day]: { ...(h[day] ?? DEFAULT_DAY), [key]: value } }));

  const saveAll = async (event: FormEvent) => {
    event.preventDefault();
    const saves: Promise<unknown>[] = [];
    if (fieldsDirty)
      saves.push(
        save.mutateAsync({
          id: location.id,
          input: {
            name: fields.name.trim(),
            address: fields.address.trim(),
            city: fields.city.trim(),
            district: fields.district.trim() || undefined,
          },
        }),
      );
    if (hoursDirty)
      saves.push(setHours.mutateAsync({ id: location.id, openingHours: hours, appointmentOnly }));
    if (saves.length === 0) return;
    const results = await Promise.allSettled(saves);
    // A refused one shows its reason below.
    if (results.every((r) => r.status === 'fulfilled')) showToast(t('vendorLocations.saved'));
  };

  const failure = save.error ?? setHours.error ?? remove.error;

  return (
    <Panel title={t('vendorLocations.details', { name: location.name })}>
      <form onSubmit={saveAll} className="space-y-4" data-testid="location-detail">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label={t('vendorLocations.name')}
            value={fields.name}
            disabled={!editable}
            required
            minLength={2}
            onChange={(e) => setFields({ ...fields, name: e.target.value })}
          />
          <Field
            label={t('vendorLocations.city')}
            value={fields.city}
            disabled={!editable}
            required
            onChange={(e) => setFields({ ...fields, city: e.target.value })}
          />
          <Field
            className="sm:col-span-2"
            label={t('vendorLocations.address')}
            value={fields.address}
            disabled={!editable}
            required
            minLength={5}
            onChange={(e) => setFields({ ...fields, address: e.target.value })}
          />
          <Field
            label={t('vendorLocations.district')}
            value={fields.district}
            disabled={!editable}
            onChange={(e) => setFields({ ...fields, district: e.target.value })}
          />
        </div>

        <fieldset className="space-y-1.5">
          <legend className="mb-1 text-sm font-medium text-ink-700">
            {t('vendorLocations.hours')}
          </legend>
          {WEEKDAYS.map((day) => {
            const value = hours[day] ?? null;
            return (
              <div
                key={day}
                className="flex items-center gap-2 text-sm"
                data-testid={`hours-${day}`}
              >
                <label className="flex w-24 items-center gap-2 text-ink-700">
                  <input
                    type="checkbox"
                    checked={value !== null}
                    disabled={!editable}
                    onChange={(e) => toggleDay(day, e.target.checked)}
                    className="accent-emerald-500"
                  />
                  {t(`vendorLocations.day.${day}`)}
                </label>
                {value ? (
                  <>
                    <input
                      type="time"
                      aria-label={`${t(`vendorLocations.day.${day}`)} ${t('vendorLocations.opens')}`}
                      value={value.open}
                      disabled={!editable}
                      onChange={(e) => setTime(day, 'open', e.target.value)}
                      className="h-9 rounded-lg border border-ink-200 px-2"
                    />
                    <span className="text-ink-500">–</span>
                    <input
                      type="time"
                      aria-label={`${t(`vendorLocations.day.${day}`)} ${t('vendorLocations.closes')}`}
                      value={value.close}
                      disabled={!editable}
                      onChange={(e) => setTime(day, 'close', e.target.value)}
                      className="h-9 rounded-lg border border-ink-200 px-2"
                    />
                  </>
                ) : (
                  <span className="text-ink-500">{t('vendorLocations.closed')}</span>
                )}
              </div>
            );
          })}
          <label className="flex items-center gap-2 pt-2 text-sm text-ink-700">
            <input
              type="checkbox"
              checked={appointmentOnly}
              disabled={!editable}
              onChange={(e) => setAppointmentOnly(e.target.checked)}
              className="accent-emerald-500"
            />
            {t('vendorLocations.appointmentOnly')}
          </label>
        </fieldset>

        {failure && <Alert tone="danger">{errorText(failure, t)}</Alert>}
        {editable && (
          <div className="flex flex-wrap gap-2">
            <Button
              type="submit"
              size="sm"
              disabled={!fieldsDirty && !hoursDirty}
              loading={save.isPending || setHours.isPending}
            >
              {t('vendorLocations.save')}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={!canDelete}
              loading={remove.isPending}
              onClick={() => {
                if (window.confirm(t('vendorLocations.confirmDelete', { name: location.name })))
                  remove.mutate(location.id);
              }}
            >
              {t('vendorLocations.delete')}
            </Button>
          </div>
        )}
        {editable && !canDelete && (
          <p className="text-xs text-ink-500">{t('vendorLocations.lastLocation')}</p>
        )}
      </form>
    </Panel>
  );
}
