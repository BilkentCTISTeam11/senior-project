import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { Button, Spinner } from '../ui';
import type { PerfSample } from './useEditorBridge';

/** Full-screen overlay for the editor host: loading spinner, or an error with retry and close. */
export function EditorStatus({ error, onRetry, onClose }: { error: string | null; onRetry: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', gap: spacing[4], padding: spacing.gutter, backgroundColor: colors.ink[50] }}>
    {error ? <>
      <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[950], fontSize: typography.sizes[15], textAlign: 'center' }}>{error}</Text>
      <Button onPress={onRetry}>{t('common.retry')}</Button>
      <Button variant="ghost" onPress={onClose}>{t('common.close')}</Button>
    </> : <>
      <Spinner />
      <Text style={{ color: colors.ink[500], fontSize: typography.sizes[14] }}>{t('common.loading')}</Text>
    </>}
  </View>;
}

/** Dev-only FPS readout of the last `perf` message from the page (the page draws its own live meter). */
export function PerfBadge({ perf }: { perf: PerfSample | null }) {
  if (!__DEV__ || !perf) return null;
  return <View pointerEvents="none" style={{ position: 'absolute', right: spacing[2], bottom: spacing[2], paddingHorizontal: spacing[2], paddingVertical: 2, borderRadius: 6, backgroundColor: 'rgba(0,0,0,0.6)' }}>
    <Text testID="editor-perf" style={{ color: colors.white, fontSize: 10, fontFamily: 'Courier' }}>{`#${perf.sample} p50 ${perf.fps.p50} · p10 ${perf.fps.p10} · avg ${perf.fps.avg} (${perf.windowSec}s)`}</Text>
  </View>;
}
