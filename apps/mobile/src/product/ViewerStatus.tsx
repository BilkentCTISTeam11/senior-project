import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing } from '../theme';
import { Button, Spinner } from '../ui';

export function ViewerStatus({
  ready,
  error,
  onRetry,
}: {
  ready: boolean;
  error: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (ready && !error) return null;
  return (
    <View
      testID={error ? 'product-3d-error' : 'product-3d-loading'}
      pointerEvents={error ? 'auto' : 'none'}
      style={{
        position: 'absolute',
        top: 0,
        left: 0,
        right: 0,
        ...(error
          ? { bottom: 0, justifyContent: 'center' as const, backgroundColor: colors.ink[100] }
          : {}),
        alignItems: 'center',
        padding: spacing[4],
        gap: spacing[3],
      }}
    >
      {!error && <Spinner />}
      <Text
        accessibilityRole={error ? 'alert' : undefined}
        style={{ color: colors.ink[950], backgroundColor: colors.ink[100], padding: spacing[2] }}
      >
        {t(error ? 'productPreview.error' : 'productPreview.loading')}
      </Text>
      {error && (
        <Button testID="retry-product-3d" onPress={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </View>
  );
}
