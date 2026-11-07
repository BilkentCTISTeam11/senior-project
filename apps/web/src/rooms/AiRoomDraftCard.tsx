import { Sparkles } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type RoomStructure } from '@keyif/scene-schema';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Select, TextArea } from '../components/ui/Field';
import {
  AI_TEXT_MAX,
  AI_TEXT_MIN,
  aiDraftError,
  describeNotice,
  type AiDraftErrorView,
} from './aiDraft';
import { type AiRoomDraftInput, type AiRoomDraftResponse, useAiRoomDraft } from './rooms.api';

type Units = '' | 'm' | 'cm';

interface AiRoomDraftCardProps {
  /** Focus the text box when the card first appears (`?ai=1`). */
  autoFocus?: boolean;
  /** The user changed the form since it was last filled; a new draft then asks before overwriting. */
  dirty: boolean;
  /** Fill the configurator state from the draft; the card never saves anything. */
  onApply: (draft: AiRoomDraftResponse) => void;
  /** Structures still valid in the configurator (read-only here) and how many were left out after a geometry edit. */
  structures: RoomStructure[];
  droppedStructures: number;
  /** Structures of the draft that are not applied right now (other configurator mode, room not closed). */
  hiddenStructures?: number;
  /** The configurator mode the draft's structures belong to. */
  structuresMode?: 'quick' | 'freeform';
  /** Tells the page a request is running, so it can lock the form until the answer is in. */
  onPendingChange?: (pending: boolean) => void;
}

/** AI-05: describe the room in a sentence; the server answers with a draft that pre-fills the configurator. */
export function AiRoomDraftCard({
  autoFocus = false,
  dirty,
  onApply,
  structures,
  droppedStructures,
  hiddenStructures = 0,
  structuresMode = 'quick',
  onPendingChange,
}: AiRoomDraftCardProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'en' ? 'en' : 'tr';
  const draft = useAiRoomDraft();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState('');
  const [units, setUnits] = useState<Units>('');
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<AiDraftErrorView>();
  const [result, setResult] = useState<AiRoomDraftResponse>();

  useEffect(() => {
    if (autoFocus) textRef.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    onPendingChange?.(draft.isPending);
  }, [draft.isPending, onPendingChange]);

  const trimmed = text.trim();
  const validLength = trimmed.length >= AI_TEXT_MIN && trimmed.length <= AI_TEXT_MAX;

  const send = async (input: AiRoomDraftInput) => {
    setFailure(undefined);
    setConfirming(false);
    try {
      const response = await draft.mutateAsync(input);
      setResult(response);
      onApply(response);
    } catch (error) {
      setFailure(aiDraftError(t, error));
    }
  };

  const submit = () => {
    if (!validLength || draft.isPending) return;
    if (dirty && !confirming) {
      setConfirming(true);
      return;
    }
    void send({ text: trimmed, locale: language, ...(units ? { units } : {}) });
  };

  const columns = structures.filter((structure) => structure.kind === 'COLUMN').length;
  const walls = structures.length - columns;

  return (
    <Card className="mb-4 p-4" data-testid="ai-room-draft">
      <div className="flex items-center gap-2">
        <Sparkles className="size-4 text-emerald-600" aria-hidden />
        <SectionLabel>{t('rooms.ai.title')}</SectionLabel>
      </div>
      <p className="mt-2 text-sm text-ink-500">{t('rooms.ai.body')}</p>
      <div className="mt-3">
        <TextArea
          ref={textRef}
          label={t('rooms.ai.textLabel')}
          placeholder={t('rooms.ai.placeholder')}
          maxLength={AI_TEXT_MAX}
          rows={3}
          value={text}
          disabled={draft.isPending}
          onChange={(event) => {
            setText(event.target.value);
            setConfirming(false);
          }}
          hint={t('rooms.ai.counter', { count: text.length, max: AI_TEXT_MAX })}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-end gap-3">
        <Select
          className="w-full min-[420px]:w-44"
          label={t('rooms.ai.unitsLabel')}
          value={units}
          disabled={draft.isPending}
          onChange={(event) => setUnits(event.target.value as Units)}
        >
          <option value="">{t('rooms.ai.unitsAuto')}</option>
          <option value="m">{t('rooms.ai.unitsM')}</option>
          <option value="cm">{t('rooms.ai.unitsCm')}</option>
        </Select>
        <Button
          type="button"
          className="w-full min-[420px]:w-auto min-[420px]:flex-1"
          loading={draft.isPending}
          disabled={!validLength}
          onClick={submit}
        >
          {draft.isPending ? t('rooms.ai.working') : t('rooms.ai.submit')}
        </Button>
      </div>

      {confirming && (
        <Alert tone="warning" className="mt-3">
          <p>{t('rooms.ai.overwrite.body')}</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="button" size="sm" onClick={submit}>
              {t('rooms.ai.overwrite.confirm')}
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setConfirming(false)}>
              {t('rooms.ai.overwrite.cancel')}
            </Button>
          </div>
        </Alert>
      )}

      {failure && (
        <Alert tone="danger" className="mt-3">
          <p>{failure.text}</p>
          {failure.reasons.length > 0 && (
            <ul className="mt-1 list-disc space-y-0.5 pl-5">
              {failure.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
          {failure.retryable && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              className="mt-3"
              loading={draft.isPending}
              disabled={!validLength}
              onClick={submit}
            >
              {t('rooms.ai.retry')}
            </Button>
          )}
        </Alert>
      )}

      {result && (
        <div className="mt-4 space-y-3 text-sm" data-testid="ai-room-draft-result">
          <div>
            <p className="font-medium text-ink-950">{result.summary}</p>
            <p className="mt-0.5 text-ink-500">{t('rooms.ai.resultHint')}</p>
          </div>
          <NoticeList
            title={t('rooms.ai.assumptionsTitle')}
            items={result.assumptions.map((notice) =>
              describeNotice(t, language, 'assumptions', notice),
            )}
          />
          <NoticeList
            title={t('rooms.ai.warningsTitle')}
            tone="warning"
            items={result.warnings.map(
              (notice) =>
                describeNotice(t, language, 'warnings', notice) || t('rooms.ai.warnings.UNKNOWN'),
            )}
          />
          <NoticeList title={t('rooms.ai.notesTitle')} items={result.notes} />
          {hiddenStructures > 0 && (
            <div data-testid="ai-room-draft-hidden">
              <Alert tone="warning">
                {t('rooms.ai.structures.hidden', {
                  count: hiddenStructures,
                  mode: t(`rooms.configurator.${structuresMode}`),
                })}
              </Alert>
            </div>
          )}
          {(structures.length > 0 || droppedStructures > 0) && (
            <div data-testid="ai-room-draft-structures">
              {structures.length > 0 && (
                <>
                  <ul className="flex flex-wrap gap-2" aria-label={t('rooms.ai.structures.label')}>
                    {columns > 0 && (
                      <li className="rounded-full border border-ink-200 bg-white px-3 py-1.5 text-[13px] font-medium text-ink-700">
                        {t('rooms.ai.structures.column', { count: columns })}
                      </li>
                    )}
                    {walls > 0 && (
                      <li className="rounded-full border border-ink-200 bg-white px-3 py-1.5 text-[13px] font-medium text-ink-700">
                        {t('rooms.ai.structures.wall', { count: walls })}
                      </li>
                    )}
                  </ul>
                  <p className="mt-1.5 text-ink-500">{t('rooms.ai.structures.hint')}</p>
                </>
              )}
              {droppedStructures > 0 && (
                <Alert tone="warning" className="mt-2">
                  {t('rooms.ai.structures.dropped', { count: droppedStructures })}
                </Alert>
              )}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

function NoticeList({
  title,
  items,
  tone = 'info',
}: {
  title: string;
  items: string[];
  tone?: 'info' | 'warning';
}) {
  const visible = items.filter(Boolean);
  if (visible.length === 0) return null;
  return (
    <div className={tone === 'warning' ? 'rounded-xl bg-warning-600/10 px-3 py-2 text-warning-600' : undefined}>
      <p className="text-[13px] font-semibold text-ink-700">{title}</p>
      <ul className="mt-1 list-disc space-y-0.5 pl-5">
        {visible.map((item, index) => (
          <li key={`${index}-${item}`}>{item}</li>
        ))}
      </ul>
    </div>
  );
}
