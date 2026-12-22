import { Redirect, router, useIsFocused, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RefreshControl, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSession } from '../auth/session';
import { PanelWebView } from '../panel/PanelWebView';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Card, Field, Spinner } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { photoModelPanelPath, photoModelReasonLine } from './PhotoModelResult';
import { photoModelRenderUrl, type PhotoModelState, type PhotoModelVersion } from './photoModel.api';
import { VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED } from './unreadSentences';
import { CORRECTION_TEXT_MAX, correctionTextOf, sendModelCorrection, useVendorModel, type VendorModel } from './vendorModels.api';
import { elapsedLine, RenderImage } from './VendorModelRow';

const stay = () => {};
/** How long the 3D page may take, a file of up to 6 MB on a slow line included. */
const PREVIEW_WAIT_MS = 60_000;
type Go = 'accept' | 'correct' | 'answer' | 'start';
const panel = (path: string) => router.push({ pathname: '/vendor-panel', params: { path } });
const openAt = (productId: string, go: Go) => panel(`${photoModelPanelPath(productId)}?go=${go}`);

/**
 * OC-37 §4: the version's model, turnable, from the panel's bare preview page; the front render stands on top until the page
 * says its model is shown, and stays when it cannot be. Mounted only while the screen is focused.
 */
function ModelPreview({ productId, name, version }: { productId: string; name: string; version: PhotoModelVersion }) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const [state, setState] = useState<'loading' | 'shown' | 'failed'>('loading');
  // Each time the screen is looked at again the page is loaded anew, also after a failure.
  const [was, setWas] = useState(focused);
  if (was !== focused) { setWas(focused); setState('loading'); }
  const render = photoModelRenderUrl(version.renders.find((item) => item.view === 'front')?.path);
  const live = !!version.hasModel && state !== 'failed';
  // The page can also stop without a word (a stalled download, a refused session): then the picture stays.
  const waiting = live && focused && state === 'loading';
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(() => setState('failed'), PREVIEW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return <View testID="vendor-model-preview" accessibilityLabel={t('objectCapture.models.preview.label', { product: name })} style={{ flex: 1, backgroundColor: colors.ink[100] }}>
    {live && focused && <PanelWebView prefix="/vendor" bare title={name} close={stay} path={`${photoModelPanelPath(productId)}/preview?v=${encodeURIComponent(version.id)}`}
      onNotReady={() => setState((current) => (current === 'failed' ? current : 'loading'))} onLoadFailed={() => setState('failed')} onModelPreview={setState} />}
    {state !== 'shown' && <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: colors.ink[100] }}>
      {render && <RenderImage testID="vendor-model-render" url={render} style={{ flex: 1 }} />}
    </View>}
    <Text testID="vendor-model-preview-line" pointerEvents="none" accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.3}
      style={{ position: 'absolute', left: 0, right: 0, bottom: 0, paddingHorizontal: spacing[3], paddingVertical: spacing[1], textAlign: 'center', color: colors.ink[950], backgroundColor: 'rgba(255,255,255,0.85)', fontSize: typography.sizes[14] }}>
      {t(`objectCapture.models.preview.${state === 'shown' ? 'hint' : live ? 'loading' : 'failed'}`)}</Text>
  </View>;
}

/** The sentence being written, held by the screen: it outlives a poll that brings a new version or another state. */
type Writing = { draft: string; onDraft: (value: string) => void; onMoved: () => void; onSent: () => void; onTyping: (typing: boolean) => void };

/** The one-sentence correction of a detailed model, on the version shown. */
function Correction({ productId, version, credits, draft, onDraft, onMoved, onSent, onTyping }: Writing & {
  productId: string; version: PhotoModelVersion; credits: PhotoModelState['credits'];
}) {
  const { t } = useTranslation();
  const value = draft;
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const price = credits?.correction;
  const text = correctionTextOf(value);
  const long = [...text].length > CORRECTION_TEXT_MAX;
  const short = price !== undefined && credits !== undefined && price > credits.balance;
  const send = async () => {
    setSending(true);
    setError(null);
    setConsent(false);
    const result = await sendModelCorrection(productId, version.id, value);
    setSending(false);
    onTyping(false);
    if (result.kind === 'sent') { onDraft(''); onSent(); return; }
    // The run moved on (another round, an accept): the screen says so, keeps the sentence and reads again.
    if (result.kind === 'moved') { onMoved(); return; }
    if (result.kind === 'consent') setConsent(true);
    setError(result.kind === 'consent' ? t('objectCapture.models.correction.consent') : result.kind === 'credits' ? t('objectCapture.models.correction.noCredits')
      : t('objectCapture.models.correction.failed', { code: result.code }));
  };
  return <View testID="vendor-model-correction" style={{ gap: spacing[3] }}>
    <Field testID="vendor-model-correction-text" multiline label={t('objectCapture.models.correction.label')} placeholder={t('objectCapture.models.correction.placeholder')} value={value}
      onChangeText={onDraft} onFocus={() => onTyping(true)} onBlur={() => onTyping(false)} error={long ? t('objectCapture.models.correction.tooLong', { max: CORRECTION_TEXT_MAX }) : undefined} />
    {price !== undefined && <Text testID="vendor-model-correction-price" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
      {price === 0 ? t('objectCapture.models.correction.free') : t('objectCapture.models.correction.price', { price, balance: credits!.balance })}</Text>}
    {(error || short) && <Text testID="vendor-model-correction-error" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{error ?? t('objectCapture.models.correction.noCredits')}</Text>}
    {consent && <Button testID="vendor-model-correction-consent" variant="secondary" onPress={() => panel(photoModelPanelPath(productId))}>{t('objectCapture.models.correction.openPage')}</Button>}
    <Button testID="vendor-model-correction-send" loading={sending} disabled={sending || text === '' || long || short} onPress={() => { void send(); }}>{t('objectCapture.models.correction.send')}</Button>
  </View>;
}

function Actions({ item, model, version, ...writing }: Writing & { item: VendorModel; model: PhotoModelState; version: PhotoModelVersion | null }) {
  const { t } = useTranslation();
  const [correcting, setCorrecting] = useState(writing.draft !== '');
  const { productId } = item;
  if (item.state === 'QUESTION') return <Button testID="vendor-model-answer" onPress={() => openAt(productId, 'answer')}>{t('objectCapture.models.answer')}</Button>;
  if (item.state === 'FAILED' || item.state === 'ENDED') return <Button testID="vendor-model-retry" onPress={() => openAt(productId, 'start')}>{t('objectCapture.models.retry')}</Button>;
  if (item.state === 'APPROVED') return <Button testID="vendor-model-product" variant="secondary" onPress={() => panel(`/vendor/products/${encodeURIComponent(productId)}/model`)}>{t('objectCapture.models.toProduct')}</Button>;
  if (item.state !== 'READY' || !version) return null;
  const detailed = model.run?.engine === 'DETAILED';
  return <View style={{ gap: spacing[3] }}>
    {!!version.hasModel && <Button testID="vendor-model-good" onPress={() => openAt(productId, 'accept')}>{t('objectCapture.models.good')}</Button>}
    {!model.canCorrect ? <Text testID="vendor-model-no-correction" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.models.correction.unavailable')}</Text>
      : correcting && detailed ? <Correction key={version.id} productId={productId} version={version} credits={model.credits} {...writing} />
        : <Button testID="vendor-model-wrong" variant="secondary" onPress={() => (detailed ? setCorrecting(true) : openAt(productId, 'correct'))}>{t('objectCapture.models.wrong')}</Button>}
    {(model.run?.openQuestions ?? 0) > 0 && !detailed && <>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.models.questions', { n: model.run!.openQuestions })}</Text>
      <Button testID="vendor-model-answer" variant="secondary" onPress={() => openAt(productId, 'answer')}>{t('objectCapture.models.answer')}</Button>
    </>}
  </View>;
}

/** OC-37 §4: one product's model: where it stands, the model itself, and what the vendor can do now. */
export function VendorModelScreen({ released = VENDOR_MODEL_JOURNEY_SENTENCES_RELEASED }: { released?: boolean }) {
  const { t, i18n } = useTranslation();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const params = useLocalSearchParams<{ productId: string }>();
  const productId = typeof params.productId === 'string' ? params.productId : '';
  const vendor = useSession((state) => state.principal?.role === 'VENDOR_USER');
  const query = useVendorModel(productId, released && vendor);
  const [typing, setTyping] = useState(false);
  // Only a pull shows the spinner, not the poll.
  const [pulling, setPulling] = useState(false);
  const [pulls, setPulls] = useState(0);
  const [draft, setDraft] = useState('');
  const [moved, setMoved] = useState(false);
  if (!released || !vendor) return <Redirect href="/" />;
  const view = query.data;
  const item = view?.kind === 'ok' ? view.item : null;
  const model = view?.kind === 'ok' ? view.model : null;
  const run = model?.run ?? null;
  const versions = [...(run?.versions ?? [])].sort((a, b) => b.n - a.n);
  const ended = item !== null && (item.state === 'FAILED' || item.state === 'ENDED' || item.state === 'APPROVED');
  // The newest version with something to look at; an ended run's files are gone.
  const version = ended ? null : versions.find((one) => one.hasModel || one.renders.length > 0) ?? null;
  const wide = width > height;
  const reason = run && item && item.state !== 'APPROVED' ? photoModelReasonLine(run, t) : null;
  const elapsed = item ? elapsedLine(item, t, query.dataUpdatedAt) : null;
  const line = (text: string, testID?: string) => <Text testID={testID} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{text}</Text>;
  return <View style={{ flex: 1, backgroundColor: colors.ink[50], paddingLeft: insets.left, paddingRight: insets.right }}>
    <AppBar title={item?.productName ?? t('objectCapture.models.title')} back />
    <View style={{ flex: 1, flexDirection: wide ? 'row' : 'column' }}>
      {item && version && <View style={wide ? { flex: 1 } : { height: Math.round(Math.min(width, height * (typing ? 0.2 : 0.42))) }}>
        <ModelPreview key={`${version.id}:${pulls}`} productId={productId} name={item.productName} version={version} />
      </View>}
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ padding: spacing.gutter, paddingBottom: insets.bottom + spacing[6], gap: spacing[4] }}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={() => { setPulling(true); setPulls((n) => n + 1); setMoved(false); void query.refetch().finally(() => setPulling(false)); }} />}>
        {!view ? query.isError ? <>
          <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('common.error')}</Text>
          <Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button>
        </> : <Spinner /> : !item ? line(t('objectCapture.models.empty'), 'vendor-model-none') : <>
          <Card style={{ gap: spacing[2] }}>
            <Text testID="vendor-model-state" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[18], fontWeight: typography.weights.semibold }}>{t(`objectCapture.models.state.${item.state}`)}</Text>
            {moved && <Text testID="vendor-model-moved" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{t('objectCapture.models.correction.moved')}</Text>}
            {elapsed && line(elapsed, 'vendor-model-elapsed')}
            {(item.state === 'WORKING' || item.state === 'PAUSED') && line(t('objectCapture.result.keepGoing'))}
            {reason && line(reason, 'vendor-model-reason')}
            {item.state === 'READY' && run?.lastRoundFailed && line(t('objectCapture.models.lastRoundFailed'), 'vendor-model-round-failed')}
            {item.state === 'READY' && run?.expiresAt && line(t('objectCapture.models.expires', { date: new Date(run.expiresAt).toLocaleDateString(i18n.language) }), 'vendor-model-expires')}
          </Card>
          {model && <Actions key={version?.id ?? 'none'} item={item} model={model} version={version}
            draft={draft} onDraft={setDraft} onTyping={setTyping} onSent={() => { setMoved(false); void query.refetch(); }} onMoved={() => { setMoved(true); void query.refetch(); }} />}
        </>}
      </ScrollView>
    </View>
  </View>;
}
