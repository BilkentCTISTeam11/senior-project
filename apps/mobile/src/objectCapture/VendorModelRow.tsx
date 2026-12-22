import { Image } from 'expo-image';
import { router } from 'expo-router';
import type { TFunction } from 'i18next';
import { Box, ChevronRight } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, Text, View, type ImageStyle, type StyleProp } from 'react-native';
import { useSession } from '../auth/session';
import { colors, radii, spacing, typography } from '../theme';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { elapsedOf, type VendorModel } from './vendorModels.api';

export const vendorModelHref = (productId: string) => ({ pathname: '/vendor-models/[productId]' as const, params: { productId } });

/** The elapsed-time line of a round under way; null when nothing says when it was sent, or nothing runs. */
export function elapsedLine(item: Pick<VendorModel, 'state' | 'roundStartedAt'>, t: TFunction, now: number): string | null {
  const elapsed = item.state === 'WORKING' ? elapsedOf(item.roundStartedAt, now) : null;
  return elapsed && t(`objectCapture.models.elapsed.${elapsed.key}`, { n: elapsed.n });
}

/** A private render: the API's route with the session's token as a header, kept in memory only (as `PhotoModelResult`). */
export function RenderImage({ url, style, testID, onError }: { url: string; style: StyleProp<ImageStyle>; testID?: string; onError?: () => void }) {
  const [token, setToken] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    void Promise.resolve(useSession.getState().getValidAccessToken()).then((value) => { if (live) setToken(value ?? null); }, () => undefined);
    return () => { live = false; };
  }, [url]);
  return token ? <Image testID={testID} source={{ uri: url, headers: { Authorization: `Bearer ${token}` } }} cachePolicy="memory" contentFit="contain" accessible={false} style={style} onError={onError} /> : null;
}

const THUMB = 56;

/** OC-37 §3: one product's model (`now`: when the list was read, so each poll moves the elapsed time): its newest front render, its name, its state and how long the round has run. */
export function VendorModelRow({ item, now }: { item: VendorModel; now: number }) {
  const { t } = useTranslation();
  const [broken, setBroken] = useState<string | null>(null);
  const state = t(`objectCapture.models.state.${item.state}`);
  const elapsed = elapsedLine(item, t, now);
  const vendorActs = item.state === 'READY' || item.state === 'QUESTION';
  return <Pressable testID={`vendor-model-${item.productId}`} accessibilityRole="button"
    accessibilityLabel={t('objectCapture.models.open', { product: item.productName, state: elapsed ? `${state}, ${elapsed}` : state })}
    onPress={() => router.push(vendorModelHref(item.productId))}
    style={({ pressed }) => ({ minHeight: 72, padding: spacing[3], flexDirection: 'row', alignItems: 'center', gap: spacing[3], backgroundColor: pressed ? colors.ink[100] : colors.transparent })}>
    <View style={{ width: THUMB, height: THUMB, borderRadius: radii.sm, overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: colors.ink[100] }}>
      {item.renderUrl && broken !== item.renderUrl
        ? <RenderImage url={item.renderUrl} style={{ width: THUMB, height: THUMB }} onError={() => setBroken(item.renderUrl)} />
        : <Box size={22} color={colors.ink[700]} />}
    </View>
    <View style={{ flex: 1, gap: spacing[1] }}>
      <Text numberOfLines={2} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950], fontSize: typography.sizes[15], fontWeight: typography.weights.medium }}>{item.productName}</Text>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: item.state === 'FAILED' ? colors.danger : vendorActs ? colors.ink[950] : colors.ink[700], fontSize: typography.sizes[14], fontWeight: vendorActs ? typography.weights.semibold : typography.weights.regular }}>{state}</Text>
      {elapsed && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700], fontSize: typography.sizes[14] }}>{elapsed}</Text>}
    </View>
    <ChevronRight size={16} color={colors.ink[300]} />
  </Pressable>;
}
