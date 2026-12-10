import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  allowedLightProfileIds,
  FIXTURE_TYPE_LIGHT_TYPES,
  LIGHT_PROFILE_BY_ID,
  resolveLightProfileType,
  type LightingFixtureType,
} from '@keyif/scene-engine';
import { Field, Select, TextArea } from '../components/ui/Field';
import { Button } from '../components/ui/Button';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import {
  useDeleteProductLightIes,
  useUploadProductLightIes,
  type FixtureType,
  type ProductLightSpec,
} from './products.api';

export interface LightProfileFormValue {
  lightType: string;
  profileId: string;
  lumens: string;
  cct: string;
}

/**
 * S7-02 (Işık-2): Light profile, optional lumens/CCT overrides, and manufacturer IES upload
 * for a lighting OBJECT listing in `VendorProductEditPage`.
 */
export function LightProfileFields({
  productId,
  fixtureType,
  categorySlug,
  value,
  customIes,
  onChange,
}: {
  productId?: string;
  fixtureType: FixtureType;
  categorySlug?: string | null;
  value: LightProfileFormValue;
  customIes: ProductLightSpec['customIes'];
  onChange: (next: LightProfileFormValue) => void;
}) {
  const { t, i18n } = useTranslation();
  const uploadIes = useUploadProductLightIes();
  const deleteIes = useDeleteProductLightIes();

  const [iesFile, setIesFile] = useState<File | null>(null);
  const [sourceUrlDraft, setSourceUrlDraft] = useState<string | null>(null);
  const [licenceTermsDraft, setLicenceTermsDraft] = useState<string | null>(null);
  const [iesError, setIesError] = useState<string | null>(null);
  const sourceUrl = sourceUrlDraft ?? customIes?.sourceUrl ?? '';
  const licenceTerms = licenceTermsDraft ?? customIes?.licenceTerms ?? '';

  if (fixtureType === 'NONE' || !(fixtureType in FIXTURE_TYPE_LIGHT_TYPES)) return null;

  const subtypes = FIXTURE_TYPE_LIGHT_TYPES[fixtureType as LightingFixtureType];
  const effectiveType = resolveLightProfileType({
    fixtureType,
    categorySlug,
    explicitLightType: value.lightType || null,
  });
  const allowedIds = allowedLightProfileIds(effectiveType);
  const isEn = (i18n?.language ?? 'tr').toLowerCase().startsWith('en');

  const handleUploadIes = async () => {
    if (!productId) return;
    if (!iesFile) {
      setIesError(t('vendorProducts.lightProfile.iesFileRequired'));
      return;
    }
    if (!sourceUrl.trim()) {
      setIesError(t('vendorProducts.lightProfile.sourceUrlRequired'));
      return;
    }
    if (!licenceTerms.trim()) {
      setIesError(t('vendorProducts.lightProfile.licenceTermsRequired'));
      return;
    }
    setIesError(null);
    try {
      await uploadIes.mutateAsync({
        id: productId,
        file: iesFile,
        sourceUrl: sourceUrl.trim(),
        licenceTerms: licenceTerms.trim(),
      });
      setIesFile(null);
      setSourceUrlDraft(null);
      setLicenceTermsDraft(null);
      showToast(t('vendorProducts.lightProfile.iesUploaded'));
    } catch (err) {
      setIesError(toErrorText(t, err));
    }
  };

  const handleDeleteIes = async () => {
    if (!productId) return;
    setIesError(null);
    try {
      await deleteIes.mutateAsync({ id: productId });
      setSourceUrlDraft(null);
      setLicenceTermsDraft(null);
      showToast(t('vendorProducts.lightProfile.iesRemoved'));
    } catch (err) {
      setIesError(toErrorText(t, err));
    }
  };

  return (
    <div className="mt-4 space-y-4 rounded-xl border border-ink-200 bg-ink-50/50 p-4">
      <div>
        <h4 className="text-sm font-medium text-ink-900">{t('vendorProducts.lightProfile.heading')}</h4>
        <p className="mt-0.5 text-xs text-ink-500">{t('vendorProducts.lightProfile.help')}</p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        {subtypes.length > 1 && (
          <Select
            label={t('vendorProducts.lightProfile.subtypeLabel')}
            value={value.lightType}
            onChange={(e) => {
              const nextType = e.target.value;
              const nextResolved = resolveLightProfileType({
                fixtureType,
                categorySlug,
                explicitLightType: nextType || null,
              });
              const nextAllowed = allowedLightProfileIds(nextResolved);
              const keepProfile = value.profileId && nextAllowed.includes(value.profileId) ? value.profileId : '';
              onChange({ ...value, lightType: nextType, profileId: keepProfile });
            }}
          >
            <option value="">{t('vendorProducts.lightProfile.subtypeAuto')}</option>
            {subtypes.map((st) => (
              <option key={st} value={st}>
                {t(`vendorProducts.lightProfile.subtypes.${st}`)}
              </option>
            ))}
          </Select>
        )}

        <Select
          label={t('vendorProducts.lightProfile.profileLabel')}
          value={value.profileId}
          onChange={(e) => onChange({ ...value, profileId: e.target.value })}
        >
          <option value="">{t('vendorProducts.lightProfile.profileDefault')}</option>
          {allowedIds.map((pid) => {
            const p = LIGHT_PROFILE_BY_ID[pid];
            const label = p ? `${isEn ? p.name.en : p.name.tr} (${p.lumens} lm · ${p.cct} K)` : pid;
            return (
              <option key={pid} value={pid}>
                {label}
              </option>
            );
          })}
        </Select>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          type="number"
          min={10}
          max={100000}
          label={t('vendorProducts.lightProfile.lumensLabel')}
          placeholder={t('vendorProducts.lightProfile.optionalPlaceholder')}
          value={value.lumens}
          onChange={(e) => onChange({ ...value, lumens: e.target.value })}
        />
        <Field
          type="number"
          min={2000}
          max={6500}
          label={t('vendorProducts.lightProfile.cctLabel')}
          placeholder={t('vendorProducts.lightProfile.optionalPlaceholder')}
          value={value.cct}
          onChange={(e) => onChange({ ...value, cct: e.target.value })}
        />
      </div>

      <div className="border-t border-ink-200 pt-4">
        <p className="text-xs font-medium text-ink-800">{t('vendorProducts.lightProfile.customIesTitle')}</p>
        <p className="mt-0.5 text-xs text-ink-500">{t('vendorProducts.lightProfile.customIesHelp')}</p>

        {!productId ? (
          <p className="mt-2 text-xs text-ink-500">{t('vendorProducts.lightProfile.saveFirstHint')}</p>
        ) : (
          <div className="mt-3 space-y-3">
            {customIes && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-ink-200 bg-white px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="truncate font-medium text-ink-900">{customIes.filename}</p>
                  <p className="truncate text-ink-500">{customIes.sourceUrl}</p>
                  <p className="text-ink-500">{customIes.licenceTerms}</p>
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={deleteIes.isPending}
                  onClick={() => void handleDeleteIes()}
                >
                  {t('vendorProducts.lightProfile.removeIes')}
                </Button>
              </div>
            )}

            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block text-xs font-medium text-ink-700">
                {t('vendorProducts.lightProfile.iesFileLabel')}
                <input
                  type="file"
                  accept=".ies,text/plain"
                  onChange={(e) => setIesFile(e.target.files?.[0] ?? null)}
                  className="mt-1 block w-full text-xs text-ink-600 file:mr-2 file:rounded-md file:border-0 file:bg-ink-100 file:px-2.5 file:py-1.5 file:text-xs file:font-medium"
                />
              </label>
              <Field
                type="url"
                label={t('vendorProducts.lightProfile.sourceUrlLabel')}
                placeholder="https://..."
                value={sourceUrl}
                onChange={(e) => setSourceUrlDraft(e.target.value)}
              />
            </div>

            <TextArea
              rows={2}
              label={t('vendorProducts.lightProfile.licenceTermsLabel')}
              placeholder={t('vendorProducts.lightProfile.licenceTermsPlaceholder')}
              value={licenceTerms}
              onChange={(e) => setLicenceTermsDraft(e.target.value)}
            />

            {iesError && <p className="text-xs text-red-600">{iesError}</p>}

            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={uploadIes.isPending}
              onClick={() => void handleUploadIes()}
            >
              {t('vendorProducts.lightProfile.uploadIes')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
