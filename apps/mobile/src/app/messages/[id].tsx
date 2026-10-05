import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { GuestGate } from '../../auth/GuestGate';
import { formatPrice } from '../../catalog/catalog';
import { Composer } from '../../messaging/Composer';
import { useMarkRead, useMessagingVisible, useReply, useThread } from '../../messaging/messaging.api';
import { conversationNotFound, designSummary, groupByDay } from '../../messaging/model';
import { colors, radii, spacing, typography } from '../../theme';
import { AppBar, Button, Card, Screen, Spinner } from '../../ui';

export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const signedIn = useSession((s) => s.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="messages" returnTo={`/messages/${id}`} />;
  return <Conversation id={id} />;
}

function Conversation({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const query = useThread(id);
  const reply = useReply(id);
  const read = useMarkRead();
  const markRead = read.mutate;
  const visible = useMessagingVisible();
  const attemptedRead = useRef('');
  const unreadIds = query.data?.messages.filter((m) => !m.mine && !m.readAt).map((m) => m.id).join(',') ?? '';
  const unreadSignature = `${id}:${unreadIds}`;
  const loaded = !!query.data && !conversationNotFound(query.error);
  useEffect(() => {
    if (!visible) { attemptedRead.current = ''; return; }
    if (loaded && attemptedRead.current !== unreadSignature && (unreadIds || !attemptedRead.current)) {
      attemptedRead.current = unreadSignature;
      markRead(id);
    }
  }, [visible, loaded, unreadSignature, unreadIds, id, markRead]);
  const [body, setBody] = useState('');
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const scroll = useRef<ScrollView>(null);
  const nearBottom = useRef(true);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', () => {
      setKeyboardOpen(true);
      if (nearBottom.current) scroll.current?.scrollToEnd({ animated: true });
    });
    const hide = Keyboard.addListener('keyboardDidHide', () => setKeyboardOpen(false));
    return () => { show.remove(); hide.remove(); };
  }, []);
  const insets = useSafeAreaInsets();
  const thread = query.data?.thread;
  const closed = thread?.status === 'CLOSED';
  const time = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (conversationNotFound(query.error)) return <Screen><AppBar title={t('nav.messages')} back safeArea={false} /><Text accessibilityRole="alert">{t('messages.notFound')}</Text></Screen>;
  return <Screen padded={false}><KeyboardAvoidingView style={{ flex: 1 }} keyboardVerticalOffset={insets.top + spacing[4]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <AppBar title={thread?.vendor.companyName ?? t('nav.messages')} back safeArea={false} />
    {!!thread?.product && <Pressable testID="thread-subject" accessibilityRole="button" onPress={() => router.push({ pathname: '/product/[slug]', params: { slug: thread.product!.slug } })} style={{ minHeight: 44, paddingHorizontal: spacing.gutter, justifyContent: 'center' }}><Text style={{ color: colors.emerald[600] }}>{thread.product.name}</Text></Pressable>}
    {query.isError && !query.data && <View style={{ padding: spacing.gutter, gap: spacing[2] }}><Text accessibilityRole="alert">{t('messages.unavailable')}</Text><Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button></View>}
    {query.isPending ? <Spinner /> : <ScrollView testID="thread-messages" ref={scroll} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: spacing.gutter, gap: spacing[3] }}
      onScroll={(event) => { const e = event.nativeEvent; nearBottom.current = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 100; }} scrollEventThrottle={64}
      onContentSizeChange={() => { if (nearBottom.current) scroll.current?.scrollToEnd({ animated: true }); }}>
      {groupByDay(query.messages).map((group) => <View key={group.day} style={{ gap: spacing[3] }}>
        <Text style={{ alignSelf: 'center', color: colors.ink[500], fontSize: typography.sizes[12] }}>{group.date.toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
        {group.messages.map((message) => {
          const sender = message.mine ? t('messages.you') : message.senderName;
          const summary = designSummary(message.attachedDesign?.summary);
          return <View key={message.id} style={{ maxWidth: '88%', alignSelf: message.mine ? 'flex-end' : 'flex-start', gap: spacing[1] }}>
            <View accessible accessibilityLabel={`${sender}, ${time(message.sentAt)}: ${message.body}`} style={{ backgroundColor: message.mine ? colors.emerald[100] : colors.white, padding: spacing[3], borderRadius: radii.card, gap: spacing[2] }}>
              <Text style={{ color: colors.ink[700], fontSize: typography.sizes[12] }}>{sender} · {time(message.sentAt)}</Text><Text style={{ color: colors.ink[950] }}>{message.body}</Text>
            </View>
            {!!message.attachedDesign && <Card style={{ gap: spacing[1] }}><Text style={{ fontWeight: typography.weights.semibold }}>{t('messages.design', { name: message.attachedDesign.name })}</Text>
              {summary ? <Text>{t('messages.designSummary', { total: formatPrice(summary.total, summary.currency, i18n.language), count: summary.vendorCount })}</Text> : <Text>{t('messages.designUnavailable')}</Text>}</Card>}
            {message.delivery === 'sending' && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('messages.sending')}</Text>}
            {message.delivery === 'failed' && <Button size="sm" variant="ghost" disabled={closed} accessibilityLabel={t('messages.retryReply', { body: message.body })} onPress={() => reply.mutate({ body: message.body, localId: message.id })}>{t('messages.failed')}</Button>}
          </View>;
        })}
      </View>)}
    </ScrollView>}
    {read.isError && <Button variant="ghost" onPress={() => markRead(id)}>{t('messages.retryRead')}</Button>}
    {!!thread && <View style={{ paddingHorizontal: spacing.gutter, paddingTop: spacing[2], paddingBottom: keyboardOpen ? spacing[3] : Math.max(insets.bottom, spacing[3]), borderTopWidth: 1, borderColor: colors.ink[200], gap: spacing[2] }}>
      {closed ? <Text accessibilityRole="alert">{t('messages.closed')}</Text> : <Composer body={body} onChange={setBody} sending={reply.isPending} onSend={() => {
        const text = body.trim();
        if (!text || reply.isPending) return;
        nearBottom.current = true;
        setBody('');
        reply.mutate({ body: text });
      }} />}
      <Text style={{ color: colors.ink[500], fontSize: typography.sizes[11] }}>{t('messages.deliveryNote')}</Text>
    </View>}
  </KeyboardAvoidingView></Screen>;
}
