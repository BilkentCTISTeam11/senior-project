import { type FormEvent, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field, TextArea } from '../../components/ui/Field';
import { showToast } from '../../components/ui/Toast';
import { useVendorAccess } from '../../vendor/access';
import { Panel } from '../../vendor/components/ReviewParts';
import { toErrorText } from '../../lib/errorText';
import {
  type StoreProfile,
  type StoreProfileInput,
  useSaveLocation,
  useStoreLocations,
  useStoreProfile,
  useUpdateStoreProfile,
  useUploadStoreImage,
} from '../../vendor/store.api';

type FormState = Required<
  Pick<
    StoreProfile,
    | 'companyName'
    | 'description'
    | 'contactEmail'
    | 'contactPhone'
    | 'websiteUrl'
    | 'prepTime'
    | 'returnPeriod'
    | 'deliveryRegions'
    | 'returnTerms'
  >
>;
type FieldKey = keyof FormState;

const fromProfile = (p: StoreProfile): Record<FieldKey, string> => ({
  companyName: p.companyName,
  description: p.description ?? '',
  contactEmail: p.contactEmail ?? '',
  contactPhone: p.contactPhone ?? '',
  websiteUrl: p.websiteUrl ?? '',
  prepTime: p.prepTime ?? '',
  returnPeriod: p.returnPeriod ?? '',
  deliveryRegions: p.deliveryRegions ?? '',
  returnTerms: p.returnTerms ?? '',
});

/**
 * V18 Mağaza Profili [FR-VND-03]: the store identity customers see (cover, logo, name, about), contact details and
 * service terms. Only the account owner edits; everyone else sees the same page read-only.
 */
export function VendorStorePage() {
  const { t } = useTranslation();
  const { isOwner, canWrite, vendor } = useVendorAccess();
  const query = useStoreProfile();
  const locations = useStoreLocations();
  const saveLocation = useSaveLocation();
  const [cityEdit, setCityEdit] = useState<string | null>(null);
  const primary = locations.data?.[0] ?? null;
  const city = cityEdit ?? primary?.city ?? '';
  const update = useUpdateStoreProfile();
  /** Same mutation as the locations page; a separate instance so the Save button does not show a spinner. */
  const setInquiry = useUpdateStoreProfile();
  const upload = useUploadStoreImage();
  const [edits, setEdits] = useState<Partial<Record<FieldKey, string>>>({});
  const logoPicker = useRef<HTMLInputElement>(null);
  const coverPicker = useRef<HTMLInputElement>(null);
  const profile = query.data;
  const editable = isOwner && canWrite;
  const inquiryOn = profile?.contactPrefs.inquiry ?? true;

  const base = profile ? fromProfile(profile) : null;
  const form = base ? { ...base, ...edits } : null;
  const cityDirty = Boolean(primary && cityEdit !== null && cityEdit.trim() !== primary.city);
  const dirty =
    cityDirty ||
    Boolean(
      base && Object.keys(edits).some((key) => edits[key as FieldKey] !== base[key as FieldKey]),
    );
  const set = (key: FieldKey) => (value: string) =>
    setEdits((current) => ({ ...current, [key]: value }));

  const save = (event?: FormEvent) => {
    event?.preventDefault();
    if (!form || !dirty) return;
    if (cityDirty && primary) {
      saveLocation.mutate(
        { id: primary.id, input: { city: city.trim() } },
        { onSuccess: () => setCityEdit(null) },
      );
    }
    update.mutate(form as StoreProfileInput, {
      onSuccess: () => {
        setEdits({});
        showToast(t('vendorStore.saved'));
      },
    });
  };
  /** Fills the service terms that are still empty with the common defaults; nothing already written is replaced. */
  const fillTemplate = () => {
    if (!form) return;
    const template: Partial<Record<FieldKey, string>> = {
      prepTime: t('vendorStore.template.prepTime'),
      returnPeriod: t('vendorStore.template.returnPeriod'),
      deliveryRegions: t('vendorStore.template.deliveryRegions'),
      returnTerms: t('vendorStore.template.returnTerms'),
    };
    setEdits((current) => {
      const next = { ...current };
      for (const key of Object.keys(template) as FieldKey[])
        if (!form[key].trim()) next[key] = template[key];
      return next;
    });
  };
  const errorText = (error: unknown) =>
    isApiError(error)
      ? toErrorText(t, error, 'vendorStore')
      : t('common.error');
  const pick = (kind: 'logo' | 'cover') => (file: File | undefined) => {
    if (file)
      upload.mutate({ kind, file }, { onSuccess: () => showToast(t('vendorStore.imageSaved')) });
  };

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[32px] font-bold leading-10 tracking-tight text-ink-950">
            {t('vendorStore.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendorStore.subtitle')}</p>
        </div>
        <Link
          to="/vendor/store/locations"
          className="inline-flex h-[38px] items-center rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100"
        >
          {t('vendorStore.toLocations')}
        </Link>
        {editable && (
          <Button type="submit" size="sm" disabled={!dirty} loading={update.isPending}>
            {t('vendorStore.save')}
          </Button>
        )}
      </div>

      {!isOwner && <Alert tone="info">{t('vendorStore.ownerOnly')}</Alert>}
      {query.isError && (
        <div className="space-y-3" role="alert">
          <Alert tone="danger">{t('common.error')}</Alert>
          <Button type="button" variant="secondary" size="sm" onClick={() => void query.refetch()}>
            {t('common.retry')}
          </Button>
        </div>
      )}
      {query.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {(update.isError || upload.isError) && (
        <Alert tone="danger">{errorText(update.error ?? upload.error)}</Alert>
      )}

      {profile && form && (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <div className="space-y-4">
            <Panel title={t('vendorStore.identity')}>
              <div
                className="relative h-[120px] overflow-hidden rounded-[10px] bg-emerald-100"
                data-testid="store-cover"
              >
                {profile.coverUrl ? (
                  <img src={profile.coverUrl} alt="" className="size-full object-cover" />
                ) : (
                  <p className="flex size-full items-center justify-center text-sm font-medium text-emerald-600">
                    {t('vendorStore.coverHint')}
                  </p>
                )}
                {editable && (
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="absolute bottom-2 right-2"
                    loading={upload.isPending && upload.variables?.kind === 'cover'}
                    onClick={() => coverPicker.current?.click()}
                  >
                    {t('vendorStore.changeCover')}
                  </Button>
                )}
                <input
                  ref={coverPicker}
                  type="file"
                  hidden
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    pick('cover')(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
              </div>
              <div className="mt-4 flex items-end gap-4">
                <button
                  type="button"
                  disabled={!editable}
                  onClick={() => logoPicker.current?.click()}
                  className="relative size-[60px] shrink-0 overflow-hidden rounded-xl bg-ink-100 text-xs font-semibold text-ink-500 disabled:cursor-default"
                  aria-label={t('vendorStore.changeLogo')}
                  data-testid="store-logo"
                >
                  {profile.logoUrl ? (
                    <img src={profile.logoUrl} alt="" className="size-full object-cover" />
                  ) : (
                    t('vendorStore.logo')
                  )}
                </button>
                <input
                  ref={logoPicker}
                  type="file"
                  hidden
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => {
                    pick('logo')(e.target.files?.[0]);
                    e.target.value = '';
                  }}
                />
                <Field
                  className="min-w-0 flex-1"
                  label={t('vendorStore.name')}
                  value={form.companyName}
                  disabled={!editable}
                  minLength={2}
                  maxLength={80}
                  required
                  onChange={(e) => set('companyName')(e.target.value)}
                />
              </div>
              <p className="mt-2 text-xs text-ink-500">
                {t('vendorStore.imageHint')} · /{vendor.slug}
              </p>
            </Panel>

            <Panel title={t('vendorStore.contact')}>
              <div className="space-y-3">
                <Field
                  label={t('vendorStore.email')}
                  type="email"
                  value={form.contactEmail}
                  disabled={!editable}
                  onChange={(e) => set('contactEmail')(e.target.value)}
                />
                <Field
                  label={t('vendorStore.phone')}
                  type="tel"
                  value={form.contactPhone}
                  disabled={!editable}
                  maxLength={30}
                  onChange={(e) => set('contactPhone')(e.target.value)}
                />
                <Field
                  label={t('vendorStore.city')}
                  hint={t('vendorStore.cityHint')}
                  value={city}
                  disabled={!editable || !primary}
                  minLength={2}
                  maxLength={60}
                  onChange={(e) => setCityEdit(e.target.value)}
                />
                <Field
                  label={t('vendorStore.website')}
                  value={form.websiteUrl}
                  disabled={!editable}
                  maxLength={200}
                  onChange={(e) => set('websiteUrl')(e.target.value)}
                />
                <div data-testid="inquiry-switch">
                  <div className="flex items-center justify-between gap-3 text-sm">
                    <label htmlFor="store-inquiry" className="font-medium text-ink-700">
                      {t('vendorStore.inquiry')}
                    </label>
                    <input
                      id="store-inquiry"
                      type="checkbox"
                      role="switch"
                      checked={inquiryOn}
                      disabled={!editable || setInquiry.isPending}
                      aria-describedby={inquiryOn ? undefined : 'store-inquiry-off'}
                      onChange={(e) => setInquiry.mutate({ contactPrefs: { inquiry: e.target.checked } })}
                      className="size-5 accent-emerald-500"
                    />
                  </div>
                  {!inquiryOn && (
                    <p id="store-inquiry-off" className="mt-1 text-xs text-ink-500">
                      {t('vendorStore.inquiryOff')}
                    </p>
                  )}
                  {setInquiry.isError && (
                    <p role="alert" className="mt-1 text-xs text-danger-600">
                      {errorText(setInquiry.error)}
                    </p>
                  )}
                </div>
              </div>
            </Panel>
          </div>

          <div className="space-y-4">
            <Panel title={t('vendorStore.about')}>
              <TextArea
                label={t('vendorStore.aboutLabel')}
                rows={6}
                value={form.description}
                disabled={!editable}
                maxLength={profile.descriptionMax}
                onChange={(e) => set('description')(e.target.value)}
              />
              <p className="mt-2 inline-flex rounded-full bg-ink-100 px-3 py-1 text-xs font-medium text-ink-700">
                {t('vendorStore.chars', {
                  count: form.description.length,
                  max: profile.descriptionMax,
                })}
              </p>
            </Panel>

            <Panel
              title={t('vendorStore.terms')}
              action={
                editable ? (
                  <button
                    type="button"
                    onClick={fillTemplate}
                    className="text-xs font-semibold text-emerald-600 hover:underline"
                  >
                    {t('vendorStore.fillTemplate')}
                  </button>
                ) : undefined
              }
            >
              <div className="space-y-3">
                <Field
                  label={t('vendorStore.prepTime')}
                  value={form.prepTime}
                  placeholder={t('vendorStore.prepTimeExample')}
                  disabled={!editable}
                  maxLength={60}
                  onChange={(e) => set('prepTime')(e.target.value)}
                />
                <Field
                  label={t('vendorStore.returnPeriod')}
                  value={form.returnPeriod}
                  placeholder={t('vendorStore.returnPeriodExample')}
                  disabled={!editable}
                  maxLength={60}
                  onChange={(e) => set('returnPeriod')(e.target.value)}
                />
                <Field
                  label={t('vendorStore.deliveryRegions')}
                  value={form.deliveryRegions}
                  placeholder={t('vendorStore.deliveryExample')}
                  disabled={!editable}
                  maxLength={120}
                  onChange={(e) => set('deliveryRegions')(e.target.value)}
                />
                <TextArea
                  label={t('vendorStore.returnTerms')}
                  rows={3}
                  value={form.returnTerms}
                  disabled={!editable}
                  maxLength={1000}
                  onChange={(e) => set('returnTerms')(e.target.value)}
                />
              </div>
            </Panel>
          </div>
        </div>
      )}
    </form>
  );
}
