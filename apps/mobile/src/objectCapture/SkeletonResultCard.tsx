import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button, Card } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { productDepthCaptureEnabled } from './depthCapture';
import { progressLine, requestKey, sideLabels, singleRequest, sizeRows, type SkeletonResult } from './skeletonResult';
import { SKELETON_RESULT_SENTENCES_RELEASED } from './unreadSentences';

/**
 * OC-12 S6 (§10.5): the progress line ("Ölçüldü → Parçalar çıkarıldı → Malzeme → Kontrol"), the result card (the found
 * sizes against the declared ones, the "not shot" labels) and at most one concrete request, then "Gerçek ölçekte önizle"
 * and "Onaya gönder". Held: renders only with SKELETON_RESULT_SENTENCES_RELEASED or the test-stack flag.
 */
export function SkeletonResultCard({ result, onPreview, onSubmit, onRequest }: {
  result: SkeletonResult;
  onPreview?: () => void;
  onSubmit?: () => void;
  onRequest?: () => void;
}) {
  const { t } = useTranslation();
  if (!SKELETON_RESULT_SENTENCES_RELEASED && !productDepthCaptureEnabled()) return null;
  const steps = progressLine(result);
  const done = result.stage === 'done';
  const request = done ? singleRequest(result) : null;
  const key = requestKey(request);
  const line = (testID: string, text: string, style?: object) =>
    <Text key={testID} testID={testID} maxFontSizeMultiplier={MAX_FONT_SCALE} style={style}>{text}</Text>;
  return <Card testID="skeleton-result" style={{ gap: spacing[3] }}>
    <View testID="skeleton-progress" accessibilityRole="progressbar" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
      {steps.map(({ step, state }, i) => line(`skeleton-step-${step}`,
        `${i > 0 ? '→ ' : ''}${t(`objectCapture.skeleton.steps.${step}`)} (${t(`objectCapture.skeleton.stepState.${state}`)})`,
        { color: state === 'failed' ? colors.danger : state === 'done' ? colors.ink[900] : colors.ink[500],
          fontWeight: state === 'current' ? typography.weights.semibold : undefined }))}
    </View>
    {done && <>
      {line('skeleton-title', t('objectCapture.skeleton.resultTitle'), { fontWeight: typography.weights.semibold })}
      {sizeRows(result).map((row) => <View key={row.axis} style={{ gap: spacing[1] }}>
        {line(`skeleton-size-${row.axis}`, row.declaredCm === null
          ? t('objectCapture.skeleton.sizeRowNoDeclared', { axis: t(`objectCapture.skeleton.axes.${row.axis}`), fitted: row.fittedCm })
          : t('objectCapture.skeleton.sizeRow', { axis: t(`objectCapture.skeleton.axes.${row.axis}`), fitted: row.fittedCm, declared: row.declaredCm }))}
        {row.off && line(`skeleton-size-off-${row.axis}`, t('objectCapture.skeleton.sizeOff'), { color: colors.danger })}
      </View>)}
      {sideLabels(result).map((label) => line(`skeleton-label-${label.side}`,
        label.kind === 'againstWall' ? t('objectCapture.skeleton.againstWall') : t(`objectCapture.skeleton.notShot.${label.side}`), { color: colors.ink[700] }))}
      {key && <View style={{ gap: spacing[2] }}>
        {line('skeleton-request', t(key))}
        {request && request.kind !== 'teamReview' && onRequest &&
          <Button testID="skeleton-request-action" size="sm" onPress={onRequest}>{t(key)}</Button>}
      </View>}
      <View style={{ flexDirection: 'row', gap: spacing[2] }}>
        {onPreview && <Button testID="skeleton-preview" size="sm" variant="secondary" onPress={onPreview}>{t('objectCapture.skeleton.preview')}</Button>}
        {onSubmit && <Button testID="skeleton-submit" size="sm" onPress={onSubmit}>{t('objectCapture.skeleton.submit')}</Button>}
      </View>
    </>}
  </Card>;
}
