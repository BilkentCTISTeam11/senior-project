import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { BRIEF_PHOTO_MAX, BriefPhotoError, prepareBriefPhoto } from '../ai/briefPhotos';
import { type BriefImage } from '../ai/ai.types';

/** All photo state belongs to the mounted form, never the resumable AI store. */
export function BriefPhotosField({ photos, consent, onPhotos, onConsent, onBusy }: {
  photos: BriefImage[];
  consent: boolean;
  onPhotos: (photos: BriefImage[]) => void;
  onConsent: (consent: boolean) => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  useEffect(() => () => { generation.current += 1; }, []);

  const pick = async (input: HTMLInputElement) => {
    if (!consent || busy) return;
    const files = [...(input.files ?? [])];
    input.value = '';
    const remaining = BRIEF_PHOTO_MAX - photos.length;
    const run = ++generation.current;
    setError(files.length > remaining ? 'limit' : undefined);
    setBusy(true); onBusy(true);
    const added: BriefImage[] = [];
    for (const file of files.slice(0, remaining)) {
      if (run !== generation.current) break;
      try { added.push(await prepareBriefPhoto(file)); }
      catch (cause) {
        if (run === generation.current) setError(cause instanceof BriefPhotoError ? cause.code : 'decode');
      }
    }
    if (run !== generation.current) return;
    onPhotos([...photos, ...added]);
    setBusy(false); onBusy(false);
  };

  return (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium text-ink-700">{t('editor.ai.photos.title')}</legend>
      <label className="flex items-start gap-3 text-sm text-ink-700">
        <input type="checkbox" checked={consent} data-testid="ai-photo-consent" className="mt-1 size-4 accent-emerald-600"
          onChange={(event) => {
            const checked = event.target.checked;
            generation.current += 1;
            setBusy(false); onBusy(false);
            setError(undefined);
            if (!checked) onPhotos([]);
            onConsent(checked);
          }} />
        <span>{t('editor.ai.photos.consent')} <Link to="/privacy" target="_blank" rel="noopener noreferrer" className="underline">{t('editor.ai.photos.privacy')}</Link></span>
      </label>
      <input type="file" multiple accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif"
        aria-label={t('editor.ai.photos.pick')} data-testid="ai-photo-picker" disabled={!consent || busy || photos.length >= BRIEF_PHOTO_MAX}
        onChange={(event) => void pick(event.currentTarget)} className="block w-full text-sm file:mr-3 file:rounded-lg file:border-0 file:bg-ink-100 file:px-3 file:py-3" />
      <p className="text-xs text-ink-500">{t('editor.ai.photos.hint', { count: photos.length, max: BRIEF_PHOTO_MAX })}</p>
      {busy && <p role="status" className="text-sm text-ink-500">{t('editor.ai.photos.preparing')}</p>}
      {error && <p role="alert" className="text-sm text-danger-600">{t(`editor.ai.photos.errors.${error}`)}</p>}
      {photos.length > 0 && <ul className="grid grid-cols-3 gap-2 sm:grid-cols-5">
        {photos.map((photo, index) => <li key={index} className="space-y-1">
          <img src={`data:${photo.mediaType};base64,${photo.data}`} alt={t('editor.ai.photos.thumbnail', { count: index + 1 })} className="aspect-square w-full rounded-lg object-cover" />
          <button type="button" disabled={busy} onClick={() => onPhotos(photos.filter((_, i) => i !== index))}
            aria-label={t('editor.ai.photos.remove', { count: index + 1 })} className="min-h-11 w-full text-xs text-danger-600">{t('editor.ai.photos.remove', { count: index + 1 })}</button>
        </li>)}
      </ul>}
    </fieldset>
  );
}
