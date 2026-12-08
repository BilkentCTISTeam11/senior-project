import { ApiError } from '@keyif/api-client';
import { Image } from 'expo-image';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { formatPrice } from '../../catalog/catalog';
import { useProduct } from '../../catalog/queries';
import { isValidDesignId } from '../../editor/bridge';
import { DesignInquiry } from '../../messaging/DesignInquiry';
import { Composer } from '../../messaging/Composer';
import { useInquiries, useOpenThread } from '../../messaging/messaging.api';
import { existingThread } from '../../messaging/model';
import { colors, spacing, typography } from '../../theme';
import { AppBar, Button, Card, Screen, Spinner } from '../../ui';

export default function NewInquiryScreen() {
  const { product, design } = useLocalSearchParams<{ product?: string; design?: string }>();
  const { t } = useTranslation();
  const signedIn = useSession((s) => s.status === 'authenticated');
  if (design !== undefined && !isValidDesignId(design)) return <Screen><AppBar title={t('messages.askDesign')} back safeArea={false} /><Text accessibilityRole="alert">{t('messages.designNotFound')}</Text></Screen>;
  if (!signedIn) return <GuestGate feature="messages" returnTo={`/messages/new?${design ? 'design' : 'product'}=${encodeURIComponent(design ?? product ?? '')}`} />;
  return design ? <DesignInquiry key={design} id={design} /> : <NewInquiry slug={product} />;
}

function NewInquiry({ slug }: { slug?: string }) {
  const { t, i18n } = useTranslation();
  const product = useProduct(slug);
  const inquiries = useInquiries();
  const open = useOpenThread();
  const [draft, setDraft] = useState<string | null>(null);
  const scroll = useRef<ScrollView>(null);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidShow', () => scroll.current?.scrollToEnd({ animated: true }));
    return () => listener.remove();
  }, []);
  const p = product.data;
  const existing = p ? existingThread(inquiries.data, p.id, p.vendor.id) : undefined;
  const body = draft ?? (p ? t('messages.template', { product: p.name }) : '');
  return <Screen padded={false}><KeyboardAvoidingView style={{ flex: 1 }} keyboardVerticalOffset={insets.top + spacing[4]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}><ScrollView ref={scroll} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ flexGrow: 1 }}><AppBar title={t('messages.ask')} back safeArea={false} />
    <View style={{ padding: spacing.gutter, gap: spacing[4] }}>
      {product.isPending && slug ? <Spinner /> : product.isError || !p ? <><Text>{t('mobile.productUnavailable')}</Text>{!!slug && <Button onPress={() => { void product.refetch(); }}>{t('common.retry')}</Button>}</> : <>
        <Card style={{ gap: spacing[2] }}>{!!p.images[0] && <Image source={{ uri: p.images[0].url }} style={{ height: 160, width: '100%' }} contentFit="contain" />}
          <Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{p.name}</Text><Text>{p.vendor.companyName}</Text><Text>{formatPrice(p.price, p.currency, i18n.language)}</Text></Card>
        {inquiries.isError && <><Text accessibilityRole="alert">{t('common.error')}</Text><Button onPress={() => { void inquiries.refetch(); }}>{t('common.retry')}</Button></>}
        {/* S5: a display product is never inquired about (a deep link can still land here); an older thread stays reachable. */}
        {p.displayOnly && !existing ? <Text testID="display-only-notice" accessibilityRole="alert" style={{ color: colors.ink[700] }}>{t('messages.displayOnly')}</Text>
          : inquiries.isPending ? <Spinner /> : existing ? <Button testID="continue-conversation" block onPress={() => router.replace({ pathname: '/messages/[id]', params: { id: existing.id } })}>{t('messages.continue')}</Button>
            : <Composer body={body} onChange={setDraft} sending={open.isPending} onSend={() => open.mutate({ productId: p.id, body: body.trim() }, {
              onSuccess: (detail) => router.replace({ pathname: '/messages/[id]', params: { id: detail.thread.id } }),
            })} />}
        {open.isError && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{t(open.error instanceof ApiError && open.error.code === 'INQUIRY_DISABLED' ? 'messages.inquiryDisabled'
          : open.error instanceof ApiError && open.error.code === 'PRODUCT_DISPLAY_ONLY' ? 'messages.displayOnly'
          : open.error instanceof ApiError && open.error.code === 'VENDOR_DISPLAY_ONLY' ? 'messages.vendorDisplayOnly' : open.error instanceof ApiError && open.error.code === 'NOT_FOUND' ? 'messages.createUnavailable'
          : open.error instanceof ApiError && open.error.statusCode === 429 ? 'messages.rateLimited' : 'common.error')}</Text>}
      </>}
    </View>
  </ScrollView></KeyboardAvoidingView></Screen>;
}
