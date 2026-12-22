import { Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { Field, TextArea } from '../../components/ui/Field';
import { cn } from '../../lib/cn';
import { BRIEF_MAX, formProblems, PIN_MAX, submitBlockers } from '../ai/ai.api';
import { type AiMode, type BriefImage } from '../ai/ai.types';
import { useAiStore } from '../ai/ai.store';
import { guessRoomType } from '../ai/roomTypeGuess';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { useCostSummary } from './CostSheet';
import { AiUpsell, useAiAllowance } from './AiUpsell';
import { BriefPhotosField } from './BriefPhotosField';

const BAND_CHIPS = [25_000, 50_000, 100_000, 250_000];
const MODES: { mode: AiMode; key: string }[] = [
  { mode: 'FULL_ROOM', key: 'fullRoom' },
  { mode: 'PICK_ONLY', key: 'pickOnly' },
  { mode: 'PLACE_ONLY', key: 'placeOnly' },
];

/** AI-12 F2: three example briefs for the guessed room type, or the generic three. */
function useExamples(): string[] {
  const { t } = useTranslation();
  const roomId = useEditorStore((s) => s.roomId);
  const roomName = useRoom(roomId ?? undefined).data?.name;
  const designName = useEditorStore((s) => s.name);
  const capturedObjects = useEditorStore((s) => s.room?.capturedObjects);
  const items = useEditorStore((s) => s.scene?.items);
  const products = useEditorStore((s) => s.products);
  const room = useMemo(
    () =>
      guessRoomType({
        roomName,
        designName,
        capturedKeys: (capturedObjects ?? []).map((object) => object.category),
        itemCategorySlugs: (items ?? []).map((item) => products[item.productId]?.categorySlug),
      }),
    [roomName, designName, capturedObjects, items, products],
  );
  const isThree = (value: unknown): value is string[] =>
    Array.isArray(value) && value.length === 3 && value.every((line) => typeof line === 'string');
  const picked: unknown = t(room ? `editor.ai.examplesByRoom.${room}` : 'editor.ai.examples', { returnObjects: true });
  if (isThree(picked)) return picked;
  const generic: unknown = t('editor.ai.examples', { returnObjects: true });
  return isThree(generic) ? generic : [];
}

/** Digits only; whole TRY. */
const toAmount = (text: string): number | null => {
  const digits = text.replace(/\D/g, '');
  return digits === '' ? null : Math.min(Number(digits), 999_999_999);
};

/**
 * The idle state: brief, optional budget, mode and "Öner". AI-14 F7: "Öner" sits in a sticky footer inside the sheet's scroll
 * container (the AI-12 `data-sheet-footer` pattern); the sheet's `keyboardInset` keeps it above the on-screen keyboard.
 */
export function AiForm() {
  const { t, i18n } = useTranslation();
  const form = useAiStore((s) => s.form);
  const setForm = useAiStore((s) => s.setForm);
  const resume = useAiStore((s) => s.resume);
  const submit = useAiStore((s) => s.submit);
  const fetchResume = useAiStore((s) => s.fetchResume);
  const discardResume = useAiStore((s) => s.discardResume);
  const resumeBlocked = useAiStore((s) => s.resumeBlocked);
  const itemCount = useEditorStore((s) => s.scene?.items.length ?? 0);
  const hasDrafts = useEditorStore((s) => s.structureDrafts !== null);
  const cost = useCostSummary();
  const allowance = useAiAllowance();
  const credits = form.mode === 'PICK_ONLY' ? allowance.productSuggestionCost : allowance.roomDesignCost;
  const insufficient = credits !== null && allowance.remaining < credits;
  const [tried, setTried] = useState(false);
  const [photos, setPhotos] = useState<BriefImage[]>([]);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [preparingPhotos, setPreparingPhotos] = useState(false);
  const [confirmingConsent, setConfirmingConsent] = useState(false);
  const examples = useExamples();

  const blockers = submitBlockers(form, { itemCount, hasDrafts });
  const problems = formProblems(form);
  const hardBlocked = insufficient || preparingPhotos || blockers.some((b) => !(problems as string[]).includes(b));
  const showResume = resume !== null && (allowance.userId === undefined || allowance.userId === resume.userId);
  const language = i18n.resolvedLanguage === 'en' ? 'en' : 'tr';

  // A stored request is a paid proposal: fetching it is a free replay, so the banner works at allowance 0 too and the
  // upsell sits beside it. A plan without AI never has a receipt.
  const resumeAlert = showResume && (
    <Alert tone={resumeBlocked ? 'warning' : 'info'}>
      <p>{t('editor.ai.resume.banner')}</p>
      {resume?.receiptOnly && <p className="mt-1">{t('editor.ai.photos.resumeHint')}</p>}
      {resumeBlocked && <p className="mt-1 font-medium" data-testid="ai-resume-blocked">{t('editor.ai.resume.blocked')}</p>}
      <div className="mt-2 flex flex-wrap gap-2">
        <Button type="button" size="sm" className="min-h-11" onClick={fetchResume} data-testid="ai-resume">
          {t('editor.ai.resume.fetch')}
        </Button>
        <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={discardResume} data-testid="ai-resume-discard">
          {t('editor.ai.resume.discard')}
        </Button>
      </div>
    </Alert>
  );
  if (!allowance.enabled) return <AiUpsell kind="noPlan" />;
  if (allowance.exhausted) {
    return (
      <div className="space-y-4">
        {resumeAlert}
        <AiUpsell kind="empty" />
      </div>
    );
  }

  const placeOnly = form.mode === 'PLACE_ONLY';
  const pinned = placeOnly && form.pins.length > 0;

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        setTried(true);
        if (problems.length === 0 && !hardBlocked && submit(photoConsent && form.mode !== 'PLACE_ONLY' ? photos : undefined)) {
          setPhotos([]);
          setPhotoConsent(false);
        }
      }}
      noValidate
    >
      <div className="flex items-start gap-2 text-sm text-ink-700">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-emerald-600" aria-hidden />
        <p data-testid="ai-allowance">{t('editor.ai.allowance', { n: allowance.remaining })}</p>
      </div>

      {resumeAlert}

      <div>
        <TextArea
          label={t('editor.ai.brief.label')}
          placeholder={t('editor.ai.brief.placeholder')}
          maxLength={BRIEF_MAX}
          rows={4}
          style={{ fontSize: 16 }}
          value={form.brief}
          onChange={(event) => setForm({ brief: event.target.value })}
          error={tried && problems.includes('BRIEF') ? t('editor.ai.form.briefRequired') : undefined}
          hint={t('editor.ai.brief.counter', { count: form.brief.length, max: BRIEF_MAX })}
        />
        <div className="mt-2 flex flex-wrap gap-2">
          {examples.map((example) => (
            <Chip key={example} onClick={() => setForm({ brief: example })} className="h-auto min-h-11 whitespace-normal py-2 text-left">
              {example}
            </Chip>
          ))}
        </div>
      </div>

      {form.mode !== 'PLACE_ONLY' && <BriefPhotosField key={form.mode} photos={photos} consent={photoConsent} onPhotos={setPhotos} onConsent={setPhotoConsent} onBusy={setPreparingPhotos} />}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink-700">{t('editor.ai.band.title')}</legend>
        <div className="grid grid-cols-2 gap-3">
          <Field
            label={t('editor.ai.band.max')}
            inputMode="numeric"
            autoComplete="off"
            style={{ fontSize: 16 }}
            value={form.max ?? ''}
            onChange={(event) => setForm({ max: toAmount(event.target.value) })}
            error={
              tried && problems.includes('BAND_MAX')
                ? t(form.max === null ? 'editor.ai.form.bandMaxMissing' : 'editor.ai.form.bandRequired')
                : undefined
            }
          />
          <Field
            label={t('editor.ai.band.min')}
            inputMode="numeric"
            autoComplete="off"
            style={{ fontSize: 16 }}
            value={form.min ?? ''}
            onChange={(event) => setForm({ min: toAmount(event.target.value) })}
            error={tried && problems.includes('BAND_ORDER') ? t('editor.ai.form.bandOrder') : undefined}
          />
        </div>
        <div className="flex flex-wrap gap-2">
          {BAND_CHIPS.map((amount) => (
            <Chip key={amount} active={form.max === amount} className="h-11" onClick={() => setForm({ max: amount })}>
              {new Intl.NumberFormat(language === 'en' ? 'en-US' : 'tr-TR').format(amount)}
            </Chip>
          ))}
        </div>
        {cost && cost.total > 0 && (
          <p className="text-xs text-ink-500">{t('editor.ai.band.existing', { amount: formatPrice(cost.total, cost.currency) })}</p>
        )}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium text-ink-700">{t('editor.ai.mode.title')}</legend>
        {MODES.map(({ mode, key }) => (
          <label
            key={mode}
            className={cn(
              'flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border bg-white p-3',
              form.mode === mode ? 'border-emerald-500 ring-1 ring-emerald-500' : 'border-ink-200',
            )}
          >
            <input
              type="radio"
              name="ai-mode"
              value={mode}
              className="mt-1 size-4 accent-emerald-600"
              checked={form.mode === mode}
              onChange={() => {
                setForm({ mode });
                setPhotos([]);
                setPhotoConsent(false);
                setPreparingPhotos(false);
                setConfirmingConsent(false);
              }}
            />
            <span>
              <span className="block text-[15px] font-medium text-ink-950">{t(`editor.ai.mode.${key}`)}</span>
              <span className="block text-sm text-ink-500">{t(`editor.ai.mode.${key}Hint`)}</span>
            </span>
          </label>
        ))}
      </fieldset>

      {placeOnly && (
        <div className="space-y-2">
          {pinned && (
            <p className="text-sm text-ink-700" data-testid="ai-pins">
              {form.pins.length >= PIN_MAX ? t('editor.ai.pins.limit') : t('editor.ai.pins.count', { n: form.pins.length })}
            </p>
          )}
          <div className="flex min-h-11 items-center justify-between gap-3">
            <span id="ai-consent-label" className="text-[15px] text-ink-950">
              {t('editor.ai.consent.switch')}
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={form.moveConsent}
              aria-labelledby="ai-consent-label"
              data-testid="ai-consent-switch"
              className={cn(
                'relative h-7 w-12 shrink-0 rounded-full transition-colors before:absolute before:-inset-2 before:content-[""]',
                form.moveConsent ? 'bg-emerald-500' : 'bg-ink-300',
              )}
              onClick={() => {
                if (form.moveConsent) setForm({ moveConsent: false });
                else setConfirmingConsent((v) => !v);
              }}
            >
              <span
                className={cn(
                  'absolute top-0.5 size-6 rounded-full bg-white shadow transition-all',
                  form.moveConsent ? 'left-[22px]' : 'left-0.5',
                )}
              />
            </button>
          </div>
          {confirmingConsent && !form.moveConsent && (
            <Alert tone="warning">
              <p>{t('editor.ai.consent.text', { n: itemCount })}</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  className="min-h-11"
                  onClick={() => {
                    setForm({ moveConsent: true });
                    setConfirmingConsent(false);
                  }}
                >
                  {t('editor.ai.consent.yes')}
                </Button>
                <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={() => setConfirmingConsent(false)}>
                  {t('editor.ai.consent.no')}
                </Button>
              </div>
            </Alert>
          )}
          {!pinned && itemCount === 0 && <p className="text-sm text-danger-600">{t('editor.ai.consent.none')}</p>}
          {!pinned && itemCount > 64 && <p className="text-sm text-danger-600">{t('editor.ai.consent.tooMany')}</p>}
        </div>
      )}
      {hasDrafts && <p className="text-sm text-warning-600">{t('editor.ai.drafts')}</p>}

      <p className="text-center text-xs text-ink-500">{t('editor.ai.promise')}</p>

      <div
        className="sticky -bottom-5 -mx-5 space-y-2 border-t border-ink-200 bg-ink-50 px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-3"
        data-testid="ai-form-footer"
        data-sheet-footer
      >
        <Button type="submit" block className="min-h-12" disabled={hardBlocked} data-testid="ai-submit">
          {t('editor.ai.submit')}
        </Button>
        {credits !== null && <p className="text-center text-xs text-ink-500">{t('editor.ai.costLine', { n: credits, mode: t('plans.mode.auto') })}</p>}
        {insufficient && <p role="status" className="text-center text-xs text-warning-800">{t('editor.ai.insufficientCredits')}</p>}
      </div>
    </form>
  );
}
