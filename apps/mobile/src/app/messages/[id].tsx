import { router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useSession } from '../../auth/session';
import { shellHome } from '../../auth/roles';
import { GuestGate } from '../../auth/GuestGate';
import { useMe } from '../../api/client';
import { DesignAttachment } from '../../messaging/DesignAttachment';
import { DesignSnapshotCard } from '../../messaging/DesignSnapshotCard';
import { Composer } from '../../messaging/Composer';
import { useMarkRead, useMessagingVisible, useReply, useThread } from '../../messaging/messaging.api';
import { conversationNotFound, firstUnreadDividerIndex, groupByDay, unreadDividerIds, type LocalMessage } from '../../messaging/model';
import { colors, radii, spacing, typography } from '../../theme';
import { AppBar, Button, Screen, Spinner } from '../../ui';

export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const signedIn = useSession((s) => s.status === 'authenticated');
  if (!signedIn) return <GuestGate feature="messages" returnTo={`/messages/${id}`} />;
  return <Conversation id={id} />;
}

function Conversation({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const query = useThread(id);
  const me = useMe();
  const vendor = me.data?.role === 'VENDOR_USER';
  const back = () => {
    if (router.canGoBack()) router.back();
    else router.replace(shellHome(useSession.getState().principal?.role));
  };
  const [attachment, setAttachment] = useState<{ id: string; name: string } | null>(null);
  const [choosingDesign, setChoosingDesign] = useState(false);
  const reply = useReply(id);
  const read = useMarkRead();
  const markRead = read.mutate;
  const visible = useMessagingVisible();
  const attemptedRead = useRef('');
  const unreadSnapshotInitialized = useRef(false);
  const [unreadDividerMessageIds, setUnreadDividerMessageIds] = useState<string[]>([]);
  const announcedUnreadDivider = useRef(false);
  const initialScrollDone = useRef(false);
  const dividerRef = useRef<View>(null);
  const unreadIds = query.data?.messages.filter((m) => !m.mine && !m.readAt).map((m) => m.id).join(',') ?? '';
  const unreadSignature = `${id}:${unreadIds}`;
  const loaded = !!query.data && !conversationNotFound(query.error);
  // This runs before the read mutation below. It preserves the server's unread state
  // even though that mutation immediately clears readAt in the query cache.
  useEffect(() => {
    if (!query.data) return;
    setUnreadDividerMessageIds((previous) => unreadDividerIds(previous, query.messages, unreadSnapshotInitialized.current));
    unreadSnapshotInitialized.current = true;
  }, [query.data, query.messages]);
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
  const titleRef = useRef<Text>(null);
  useFocusEffect(useCallback(() => {
    const frame = requestAnimationFrame(() => {
      focusTarget(titleRef.current);
    });
    return () => cancelAnimationFrame(frame);
  }, []));
  const incoming = query.data?.messages.filter((message) => !message.mine);
  const previousIncoming = useRef<{ id: string; count: number } | null>(null);
  useEffect(() => {
    if (!incoming) return;
    const previous = previousIncoming.current;
    if (visible && previous?.id === id && incoming.length > previous.count) {
      incoming.slice(previous.count).forEach((message) => AccessibilityInfo.announceForAccessibility(t('messages.newIncoming', { sender: message.senderName })));
    }
    previousIncoming.current = { id, count: incoming.length };
  }, [id, incoming, visible, t]);
  useEffect(() => {
    if (!unreadDividerMessageIds.length || announcedUnreadDivider.current) return;
    announcedUnreadDivider.current = true;
    AccessibilityInfo.announceForAccessibility(t('messages.newMessagesAnnouncement', { count: unreadDividerMessageIds.length }));
  }, [unreadDividerMessageIds, t]);
  const closed = thread?.status === 'CLOSED';
  const time = (iso: string) => new Date(iso).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit', hour12: false });
  if (conversationNotFound(query.error)) return <Screen><AppBar title={t('nav.messages')} back onBack={back} safeArea={false} /><Text accessibilityRole="alert">{t('messages.notFound')}</Text></Screen>;
  return <Screen padded={false}><KeyboardAvoidingView style={{ flex: 1 }} keyboardVerticalOffset={insets.top + spacing[4]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <AppBar titleRef={titleRef} title={(me.data ? (vendor ? thread?.user.name : thread?.vendor.companyName) : undefined) ?? t('nav.messages')} back onBack={back} safeArea={false} />
    {!!thread?.product && <Pressable testID="thread-subject" accessibilityRole="button" onPress={() => router.push({ pathname: '/product/[slug]', params: { slug: thread.product!.slug } })} style={{ minHeight: 44, paddingHorizontal: spacing.gutter, justifyContent: 'center' }}><Text style={{ color: colors.emerald[600] }}>{thread.product.name}</Text></Pressable>}
    {query.isError && !query.data && <View style={{ padding: spacing.gutter, gap: spacing[2] }}><Text accessibilityRole="alert">{t('messages.unavailable')}</Text><Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button></View>}
    {query.isPending ? <Spinner /> : <ScrollView testID="thread-messages" ref={scroll} style={{ flex: 1 }} keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: spacing.gutter, gap: spacing[3] }}
      onScroll={(event) => { const e = event.nativeEvent; nearBottom.current = e.contentSize.height - e.contentOffset.y - e.layoutMeasurement.height < 100; }} scrollEventThrottle={64}
      onContentSizeChange={() => {
        if (!unreadSnapshotInitialized.current) return;
        if (unreadDividerMessageIds.length && !initialScrollDone.current) {
          // Fabric's measureLayout needs a host instance, not a node handle; the divider lives in the content container.
          initialScrollDone.current = true;
          const inner = (scroll.current as unknown as { getInnerViewRef?: () => unknown } | null)?.getInnerViewRef?.();
          const toEnd = () => scroll.current?.scrollToEnd({ animated: false });
          if (!inner || !dividerRef.current) toEnd();
          else dividerRef.current.measureLayout(inner as never, (_x, y) => { scroll.current?.scrollTo({ y, animated: false }); }, toEnd);
        } else if (nearBottom.current) scroll.current?.scrollToEnd({ animated: true });
      }}>
      {groupByDay(query.messages).map((group) => <View key={group.day} style={{ gap: spacing[3] }}>
        <Text accessibilityRole="header" style={{ alignSelf: 'center', color: colors.ink[700], fontSize: typography.sizes[12] }}>{group.date.toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric' })}</Text>
        {group.messages.map((message) => {
          // Customers talk to the store: show its name, not the staff member's (vendors still see the customer's name).
          const sender = message.mine ? t('messages.you') : (!vendor && thread ? thread.vendor.companyName : message.senderName);
          const messageIndex = firstUnreadDividerIndex(query.messages, unreadDividerMessageIds);
          const showDivider = messageIndex >= 0 && query.messages[messageIndex]?.id === message.id;
          return <View key={message.id} style={{ gap: spacing[3] }}>
            {showDivider && <View ref={dividerRef} testID="new-messages-divider" accessibilityRole="header" accessibilityLabel={t('messages.newMessagesAnnouncement', { count: unreadDividerMessageIds.length })} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}><View style={{ flex: 1, height: 1, backgroundColor: colors.emerald[100] }} /><Text style={{ color: colors.emerald[700], fontWeight: typography.weights.bold }}>{t('messages.newMessages', { count: unreadDividerMessageIds.length })}</Text><View style={{ flex: 1, height: 1, backgroundColor: colors.emerald[100] }} /></View>}
          <View style={{ maxWidth: '88%', alignSelf: message.mine ? 'flex-end' : 'flex-start', gap: spacing[1] }}>
            <View accessible accessibilityLabel={`${sender}, ${time(message.sentAt)}: ${message.body}${message.delivery === 'sending' ? `, ${t('messages.sending')}` : message.mine && message.readAt ? `, ${t('messages.readReceipt')}` : ''}`} style={{ backgroundColor: message.mine ? colors.emerald[100] : colors.white, padding: spacing[3], borderRadius: radii.card, gap: spacing[2] }}>
              <Text style={{ color: colors.ink[700], fontSize: typography.sizes[12] }}>{sender} · {time(message.sentAt)}</Text><Text style={{ color: colors.ink[950] }}>{message.body}</Text>
            </View>
            {!!message.attachedDesign && <DesignSnapshotCard design={message.attachedDesign} recipientVendorId={vendor ? thread?.vendor.id : undefined} />}
            {!!message.localDesign && <Text style={{ color: colors.ink[700], fontSize: typography.sizes[12] }}>{t('messages.design', { name: message.localDesign.name })}</Text>}
            {message.delivery === 'sending' && <Text accessibilityLiveRegion="polite" style={{ color: colors.ink[700], fontSize: typography.sizes[12] }}>{t('messages.sending')}</Text>}
            {message.delivery === 'failed' && <FailedReply message={message} closed={closed} onRetry={() => reply.mutate({ body: message.body, localId: message.id, ...(message.designId ? { designId: message.designId, design: message.localDesign } : {}) })} />}
          </View></View>;
        })}
      </View>)}
    </ScrollView>}
    {!!thread && <View style={{ paddingHorizontal: spacing.gutter, paddingTop: spacing[2], paddingBottom: keyboardOpen ? spacing[3] : Math.max(insets.bottom, spacing[3]), borderTopWidth: 1, borderColor: colors.ink[200], gap: spacing[2] }}>
      {!closed && me.data?.role === 'END_USER' && <>{attachment && <View testID="attached-design-chip" style={{ padding: spacing[2], borderRadius: radii.pill, backgroundColor: colors.emerald[100], flexDirection: 'row', alignItems: 'center', gap: spacing[1] }}><Text style={{ flex: 1 }}>{attachment.name}</Text><Button variant="ghost" accessibilityLabel={t('messages.removeDesign', { name: attachment.name })} onPress={() => setAttachment(null)}>{t('messages.removeAttachment')}</Button></View>}</>}
      {closed ? <Text accessibilityRole="alert">{t('messages.closed')}</Text> : <Composer onAttach={me.data?.role === 'END_USER' ? () => setChoosingDesign(true) : undefined} body={body} onChange={setBody} sending={reply.isPending} onSend={() => {
        const text = body.trim();
        if (!text || reply.isPending) return;
        nearBottom.current = true;
        setBody('');
        reply.mutate({ body: text, ...(attachment && me.data?.role === 'END_USER' ? { designId: attachment.id, design: attachment } : {}) });
        setAttachment(null);
      }} />}
      <Text style={{ color: colors.ink[700], fontSize: typography.sizes[11] }}>{t('messages.deliveryNote')}</Text>
    </View>}
    {choosingDesign && me.data?.role === 'END_USER' && <DesignAttachment onSelect={setAttachment} onClose={() => setChoosingDesign(false)} />}
  </KeyboardAvoidingView></Screen>;
}


const AUTO_RETRY_MS = 10_000;

function FailedReply({ message, closed, onRetry }: { message: LocalMessage; closed?: boolean; onRetry: () => void }) {
  const { t } = useTranslation();
  const retry = useRef<View>(null);
  const failed = t('messages.failed');
  const latestRetry = useRef(onRetry);
  useEffect(() => { latestRetry.current = onRetry; });
  // A failed send is retried once on its own after 10 s; if it fails again this component remounts and waits again.
  useEffect(() => {
    if (closed) return;
    const timer = setTimeout(() => latestRetry.current(), AUTO_RETRY_MS);
    return () => clearTimeout(timer);
  }, [closed]);
  useEffect(() => {
    AccessibilityInfo.announceForAccessibility(failed);
    const frame = requestAnimationFrame(() => {
      focusTarget(retry.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [failed]);
  return <View style={{ gap: spacing[1] }}>
    <Text accessibilityRole="alert" accessibilityLiveRegion="polite" style={{ color: colors.danger }}>{failed}</Text>
    <Button ref={retry} testID={`retry-${message.id}`} size="sm" variant="secondary" disabled={closed} accessibilityLabel={`${failed}: ${message.body}`} onPress={onRetry}>{t('common.retry')}</Button>
  </View>;
}


function focusTarget(target: Text | View | null) {
  if (Platform.OS === 'web') {
    (target as unknown as { focus?: () => void } | null)?.focus?.();
    return;
  }
  const node = findNodeHandle(target);
  if (node != null) AccessibilityInfo.setAccessibilityFocus(node);
}
