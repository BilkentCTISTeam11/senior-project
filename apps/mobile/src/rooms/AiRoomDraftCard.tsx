import type { RoomStructure } from '@keyif/scene-schema';
import { Sparkles } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, typography } from '../theme';
import { Button, Card, Field } from '../ui';
import { AI_TEXT_MAX, AI_TEXT_MIN, aiDraftError, describeNotice, type AiDraftErrorView, type ConfiguratorMode } from './aiDraft';
import { Choice } from './OpeningEditors';
import { draftRoom, type AiRoomDraftInput, type AiRoomDraftResponse } from './rooms.api';

type Units = '' | 'm' | 'cm';

interface AiRoomDraftCardProps {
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
  structuresMode?: ConfiguratorMode;
  /** Tells the screen a request is running, so it can lock the form until the answer is in. */
  onPendingChange?: (pending: boolean) => void;
  /** Focus the description once on mount (the screen was opened from the "Describe it" entry). */
  autoFocus?: boolean;
}

/** AI-13 (port of web AI-05): describe the room in a sentence; the server answers with a draft that pre-fills the form. */
export function AiRoomDraftCard({ dirty, onApply, structures, droppedStructures, hiddenStructures = 0, structuresMode = 'quick', onPendingChange, autoFocus = false }: AiRoomDraftCardProps) {
  const { t, i18n } = useTranslation();
  const language = i18n.resolvedLanguage === 'en' ? 'en' : 'tr';
  const [text, setText] = useState('');
  const [units, setUnits] = useState<Units>('');
  const [pending, setPending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [failure, setFailure] = useState<AiDraftErrorView>();
  const [result, setResult] = useState<AiRoomDraftResponse>();
  const request = useRef<AbortController | null>(null);
  // Seconds since the running request was sent; a draft can take a while, so the wait is made visible.
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => setElapsed((seconds) => seconds + 1), 1000);
    return () => clearInterval(timer);
  }, [pending]);

  const pendingChange = useRef(onPendingChange);
  useEffect(() => { pendingChange.current = onPendingChange; }, [onPendingChange]);
  // Unmounting (screen left, or AI switched off on a refetch) cancels a running draft and releases the form lock.
  useEffect(() => () => { request.current?.abort(); pendingChange.current?.(false); }, []);
  useEffect(() => { onPendingChange?.(pending); }, [pending, onPendingChange]);

  const trimmed = text.trim();
  const validLength = trimmed.length >= AI_TEXT_MIN && trimmed.length <= AI_TEXT_MAX;

  const send = async (input: AiRoomDraftInput) => {
    setFailure(undefined);
    setConfirming(false);
    const controller = new AbortController();
    request.current = controller;
    setElapsed(0);
    setPending(true);
    try {
      const response = await draftRoom(input, controller.signal);
      if (controller.signal.aborted) return;
      setResult(response);
      onApply(response);
    } catch (error) {
      if (controller.signal.aborted) return;
      setFailure(aiDraftError(t, error));
    } finally {
      if (!controller.signal.aborted) {
        request.current = null;
        setPending(false);
      }
    }
  };

  const submit = () => {
    // A field that still has focus would keep taking keystrokes the draft is about to overwrite.
    Keyboard.dismiss();
    if (!validLength || pending) return;
    if (dirty && !confirming) { setConfirming(true); return; }
    void send({ text: trimmed, locale: language, ...(units ? { units } : {}) });
  };

  const unitOptions = [
    { value: '', label: t('rooms.ai.unitsAuto') },
    { value: 'm', label: t('rooms.ai.unitsM') },
    { value: 'cm', label: t('rooms.ai.unitsCm') },
  ];
  const columns = structures.filter((structure) => structure.kind === 'COLUMN').length;
  const walls = structures.length - columns;
  const assumptions = result?.assumptions.map((notice) => describeNotice(t, language, 'assumptions', notice)) ?? [];
  const warnings = result?.warnings.map((notice) => describeNotice(t, language, 'warnings', notice) || t('rooms.ai.warnings.UNKNOWN')) ?? [];

  return <Card testID="ai-room-draft" style={{ gap: 12 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
      <Sparkles size={18} color={colors.emerald[600]} />
      <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('rooms.ai.title')}</Text>
    </View>
    <Text style={{ color: colors.ink[700] }}>{t('rooms.ai.body')}</Text>
    <View pointerEvents={pending ? 'none' : 'auto'} style={{ gap: 12 }}>
      <Field testID="ai-room-draft-text" autoFocus={autoFocus} multiline label={t('rooms.ai.textLabel')} placeholder={t('rooms.ai.placeholder')} maxLength={AI_TEXT_MAX} value={text} editable={!pending}
        onChangeText={(next) => { setText(next); setConfirming(false); }} hint={t('rooms.ai.counter', { count: text.length, max: AI_TEXT_MAX })} />
      <Choice testID="ai-room-draft-units" label={t('rooms.ai.unitsLabel')} value={unitOptions.find((option) => option.value === units)!.label} options={unitOptions} onSelect={(value) => setUnits(value as Units)} />
    </View>
    <Button testID="ai-room-draft-submit" block loading={pending} disabled={!validLength} onPress={submit}>{pending ? t('rooms.ai.working') : t('rooms.ai.submit')}</Button>
    {pending && <Text testID="ai-room-draft-elapsed" style={{ color: colors.ink[700], textAlign: 'center' }}>{t('rooms.ai.elapsed', { s: elapsed })}</Text>}

    {confirming && <View testID="ai-room-draft-overwrite" accessibilityRole="alert" style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: colors.copper[100] }}>
      <Text style={{ color: colors.ink[950] }}>{t('rooms.ai.overwrite.body')}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button testID="ai-room-draft-overwrite-confirm" size="sm" onPress={submit}>{t('rooms.ai.overwrite.confirm')}</Button>
        <Button size="sm" variant="secondary" onPress={() => setConfirming(false)}>{t('rooms.ai.overwrite.cancel')}</Button>
      </View>
    </View>}

    {failure && <View testID="ai-room-draft-error" style={{ gap: 6 }}>
      <Text accessibilityRole="alert" style={{ color: colors.danger }}>{failure.text}</Text>
      {failure.reasons.map((reason) => <Text key={reason} style={{ color: colors.danger }}>{`• ${reason}`}</Text>)}
      {failure.retryable && <Button testID="ai-room-draft-retry" size="sm" variant="secondary" loading={pending} disabled={!validLength} onPress={submit}>{t('rooms.ai.retry')}</Button>}
    </View>}

    {result && <View testID="ai-room-draft-result" style={{ gap: 12 }}>
      <View style={{ gap: 2 }}>
        <Text style={{ color: colors.ink[950], fontWeight: typography.weights.medium }}>{result.summary}</Text>
        <Text style={{ color: colors.ink[700] }}>{t('rooms.ai.resultHint')}</Text>
      </View>
      <NoticeList title={t('rooms.ai.assumptionsTitle')} items={assumptions} />
      <NoticeList title={t('rooms.ai.warningsTitle')} items={warnings} tone="warning" />
      <NoticeList title={t('rooms.ai.notesTitle')} items={result.notes} />
      {hiddenStructures > 0 && <Text testID="ai-room-draft-hidden" style={{ color: colors.warning }}>
        {t('rooms.ai.structures.hidden', { count: hiddenStructures, mode: t(`configurator.${structuresMode}`) })}
      </Text>}
      {(structures.length > 0 || droppedStructures > 0) && <View testID="ai-room-draft-structures" style={{ gap: 6 }}>
        {structures.length > 0 && <>
          <View accessibilityLabel={t('rooms.ai.structures.label')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {columns > 0 && <StructureChip text={t('rooms.ai.structures.column', { count: columns })} />}
            {walls > 0 && <StructureChip text={t('rooms.ai.structures.wall', { count: walls })} />}
          </View>
          <Text style={{ color: colors.ink[700] }}>{t('rooms.ai.structures.hint')}</Text>
        </>}
        {droppedStructures > 0 && <Text style={{ color: colors.warning }}>{t('rooms.ai.structures.dropped', { count: droppedStructures })}</Text>}
      </View>}
    </View>}
  </Card>;
}

function StructureChip({ text }: { text: string }) {
  return <View style={{ borderWidth: 1, borderColor: colors.ink[200], borderRadius: 999, paddingHorizontal: 12, paddingVertical: 6 }}>
    <Text style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{text}</Text>
  </View>;
}

function NoticeList({ title, items, tone = 'info' }: { title: string; items: string[]; tone?: 'info' | 'warning' }) {
  const visible = items.filter(Boolean);
  if (visible.length === 0) return null;
  return <View style={{ gap: 2, ...(tone === 'warning' ? { padding: 8, borderRadius: 12, backgroundColor: colors.copper[100] } : {}) }}>
    <Text style={{ color: colors.ink[700], fontWeight: typography.weights.semibold }}>{title}</Text>
    {visible.map((item, index) => <Text key={`${index}-${item}`} style={{ color: tone === 'warning' ? colors.ink[950] : colors.ink[700] }}>{`• ${item}`}</Text>)}
  </View>;
}
