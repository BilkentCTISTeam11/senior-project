import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { productDepthCaptureEnabled, type ProductCaptureTemplateId } from './depthCapture';
import { failedCard, framesUsed, previewState, progressLine, requestKey, sideLabels, singleRequest, sizeRows, trPossessiveSuffix, type SkeletonResult } from './skeletonResult';
import { SKELETON_RESULT_SENTENCES_RELEASED } from './unreadSentences';

/**
 * OC-12 S6 (§10.5): the progress line ("Ölçüldü → Parçalar çıkarıldı → Malzeme → Kontrol"), the result card (the found
 * sizes against the declared ones, the "not shot" labels) and at most one concrete request, then the preview ("Modeli
 * döndür", §22.3 W1.4: the SVG turntable, not a real-scale AR view) and "Onaya gönder". Held: renders only with SKELETON_RESULT_SENTENCES_RELEASED or the test-stack flag.
 *
 * OC-12 §21.5 (capture flow v3): the card says what was made. Its title is "Ölçülerinden şablon modeli kuruldu" with the
 * template and the still count ("Koltuk / berjer şablonu, 9 kare"), never "Modelin hazır"; one line says the AI named the
 * product and guided the shots and the shape is the template fitted to the measured size (no generated 3D model). The
 * preview button is always shown after a done result: enabled with a model, else disabled with its reason. A side whose
 * geometry the server estimated from a labelled still reads "tahmini", not "çekilmedi".
 *
 * OC-12 §22.3 W1.5: a side shot but left out of the measure (`droppedSides`) reads "çekildi, ölçüye katılamadı" and is
 * never asked for; with both frame counts one line says "N karenin M'si ölçüye katıldı".
 *
 * OC-12 §23 P1.6: a failed run is no dead end: one sentence from the server's `failedReason` and, when too few stills
 * aligned, one action (`onRequest`: more stills appended to the capture). §12 I4: one action for every reason (a template
 * mismatch: "Ekibe gönder", `onTeamSend`, or a sentence when it is not open).
 */
export function SkeletonResultCard({ result, templateId, frameCount, hasModel = false, failedReasonShown = true, onPreview, onSubmit, onRequest, onTeamSend }: {
  result: SkeletonResult;
  /** §23 P1.6: false when the request failed on the phone (its own line says so): no failed-run sentence then. */
  failedReasonShown?: boolean;
  /** The measured capture's template and its still count (the manifest's), for the title. */
  templateId?: ProductCaptureTemplateId | null;
  frameCount?: number | null;
  /** The fitted model came with the result (the preview can open). */
  hasModel?: boolean;
  onPreview?: () => void;
  onSubmit?: () => void;
  onRequest?: () => void;
  /** §12 I4: a template mismatch's "Ekibe gönder" (the test stack's submit); absent: hidden, with a sentence. */
  onTeamSend?: () => void;
}) {
  const { t } = useTranslation();
  if (!SKELETON_RESULT_SENTENCES_RELEASED && !productDepthCaptureEnabled()) return null;
  const steps = progressLine(result);
  const done = result.stage === 'done';
  const request = done ? singleRequest(result) : null;
  const key = requestKey(request);
  const preview = previewState(result, hasModel && !!onPreview);
  const frames = framesUsed(result);
  const failed = failedReasonShown ? failedCard(result) : null;
  const line = (testID: string, text: string, style?: object) =>
    <Text key={testID} testID={testID} maxFontSizeMultiplier={MAX_FONT_SCALE} style={style}>{text}</Text>;
  return <Card testID="skeleton-result" style={{ gap: spacing[3] }}>
    <View testID="skeleton-progress" accessibilityRole="progressbar" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {steps.map(({ step, state }, i) => line(`skeleton-step-${step}`,
        `${i > 0 ? '→ ' : ''}${t(`objectCapture.skeleton.steps.${step}`)} (${t(`objectCapture.skeleton.stepState.${state}`)})`,
        { color: state === 'failed' ? colors.danger : state === 'done' ? colors.ink[900] : colors.ink[500],
          fontWeight: state === 'current' ? typography.weights.semibold : undefined }))}
    </View>
    {failed && <View style={{ gap: spacing[2] }}>
      {line('skeleton-failed-reason', t(failed.sentenceKey))}
      {failed.append && onRequest &&
        <Button testID="skeleton-failed-action" size="sm" onPress={onRequest}>{t(failed.actionKey)}</Button>}
      {failed.team && (onTeamSend
        ? <Button testID="skeleton-failed-action" size="sm" onPress={onTeamSend}>{t(failed.actionKey)}</Button>
        : line('skeleton-failed-no-action', t('objectCapture.skeleton.failed.teamSendClosed'), { color: colors.ink[700] }))}
    </View>}
    {done && <>
      {line('skeleton-title', t('objectCapture.skeleton.resultTitle'), { fontWeight: typography.weights.semibold })}
      {templateId && typeof frameCount === 'number' && line('skeleton-subtitle',
        t('objectCapture.skeleton.resultSubtitle', { template: t(`objectCapture.guided.templates.${templateId}`), count: frameCount }))}
      {line('skeleton-what', t('objectCapture.skeleton.whatWasMade'), { color: colors.ink[700] })}
      {sizeRows(result).map((row) => <View key={row.axis} style={{ gap: spacing[1] }}>
        {line(`skeleton-size-${row.axis}`, row.declaredCm === null
          ? t('objectCapture.skeleton.sizeRowNoDeclared', { axis: t(`objectCapture.skeleton.axes.${row.axis}`), fitted: row.fittedCm })
          : t('objectCapture.skeleton.sizeRow', { axis: t(`objectCapture.skeleton.axes.${row.axis}`), fitted: row.fittedCm, declared: row.declaredCm }))}
        {row.off && line(`skeleton-size-off-${row.axis}`, t('objectCapture.skeleton.sizeOff'), { color: colors.danger })}
      </View>)}
      {sideLabels(result).map((label) => line(`skeleton-label-${label.side}`,
        label.kind === 'againstWall' ? t('objectCapture.skeleton.againstWall') : t(`objectCapture.skeleton.${label.kind}.${label.side}`), { color: colors.ink[700] }))}
      {/* Wave 1 review: the view stills sent to the fusion, not the subtitle's every still of the capture. */}
      {frames && line('skeleton-frames-used', frames.used === 0 ? t('objectCapture.skeleton.framesUsedNone')
        : t('objectCapture.skeleton.framesUsed', { used: frames.used, total: frames.total, suffix: trPossessiveSuffix(frames.used) }), { color: colors.ink[700] })}
      {key && <View style={{ gap: spacing[2] }}>
        {line('skeleton-request', t(key))}
        {request && request.kind !== 'teamReview' && onRequest &&
          <Button testID="skeleton-request-action" size="sm" onPress={onRequest}>{t(key)}</Button>}
      </View>}
      <View style={{ flexDirection: 'row', gap: spacing[2] }}>
        {preview && <Button testID="skeleton-preview" size="sm" variant="secondary" disabled={!preview.enabled}
          accessibilityHint={preview.enabled ? undefined : t(preview.reasonKey)}
          onPress={() => { if (preview.enabled) onPreview?.(); }}>{t('objectCapture.skeleton.preview')}</Button>}
        {onSubmit && <Button testID="skeleton-submit" size="sm" onPress={onSubmit}>{t('objectCapture.skeleton.submit')}</Button>}
      </View>
      {preview && !preview.enabled && line('skeleton-preview-why', t(preview.reasonKey), { color: colors.ink[700] })}
    </>}
  </Card>;
}
