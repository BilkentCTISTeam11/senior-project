import { unwrap, type Design } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Platform, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { client } from '../api/client';
import { formatPrice } from '../catalog/catalog';
import { useRooms } from '../rooms/rooms.api';
import { AppBar, Button, Card, Checkbox, Screen, Spinner, toast } from '../ui';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { colors, spacing } from '../theme';
import { Composer } from './Composer';
import { acceptsInquiries, parseSnapshot, sendDesignInquiries, toggleVendor, type SendResult } from './designs';
import { useOpenThread } from './messaging.api';

export function DesignInquiry({ id }: { id: string }) {
  const { t, i18n } = useTranslation();
  const query = useQuery({ queryKey: ['design', id], queryFn: () => unwrap<Design & { cost: unknown }>(client.GET('/api/v1/designs/{id}', { params: { path: { id } } })) });
  const rooms = useRooms();
  const open = useOpenThread();
  const [selection, setSelection] = useState<string[] | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [results, setResults] = useState<SendResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [activeVendor, setActiveVendor] = useState<string | null>(null);
  const mounted = useRef(false);
  const active = useRef(true);
  const visit = useRef(0);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useFocusEffect(useCallback(() => {
    active.current = true;
    return () => { active.current = false; visit.current += 1; };
  }, []));
  const locked = useRef(false);
  const payload = useRef<{ body: string } | null>(null);
  const cost = parseSnapshot(query.data?.cost);
  const selected = selection ?? cost?.vendors.filter(acceptsInquiries).map((v) => v.vendorId) ?? [];
  const skippedNames = (completed: SendResult[]) => (cost?.vendors ?? []).filter((v) => !acceptsInquiries(v) || completed.some((r) => r.vendorId === v.vendorId && r.skipped)).map((v) => v.companyName);
  const body = draft ?? t('messages.designTemplate', { name: query.data?.name ?? '' });
  function finish(completed = results) {
    if (!mounted.current || !active.current) return;
    const successes = completed.filter((r) => r.threadId);
    const skipped = skippedNames(completed);
    if (successes.length && skipped.length) toast.show(t('messages.vendorsSkipped', { names: skipped.join(', ') }));
    if (successes.length === 1) router.replace({ pathname: '/messages/[id]', params: { id: successes[0]!.threadId! } });
    else if (successes.length > 1) { toast.show(t('messages.sentVendors', { count: successes.length })); router.replace('/messages'); }
  }
  async function send() {
    if (!mounted.current || !active.current || locked.current || !selected.length || !body.trim()) return;
    locked.current = true; setBusy(true);
    const sendingVisit = visit.current;
    const canContinue = () => mounted.current && active.current && visit.current === sendingVisit;
    payload.current ??= { body: body.trim() };
    try {
      const next = await sendDesignInquiries(selected, payload.current.body, id, results, open.mutateAsync,
        (next) => { if (mounted.current) setResults(next); },
        (vendorId) => { if (mounted.current) setActiveVendor(vendorId); },
        canContinue);
      if (canContinue() && selected.every((id) => next.some((r) => r.vendorId === id && (r.threadId || r.skipped)))) finish(next);
    } finally {
      locked.current = false;
      if (mounted.current) { setBusy(false); setActiveVendor(null); }
    }
  }
  const scroll = useRef<ScrollView>(null);
  const insets = useSafeAreaInsets();
  useEffect(() => {
    const listener = Keyboard.addListener('keyboardDidShow', () => scroll.current?.scrollToEnd({ animated: true }));
    return () => listener.remove();
  }, []);
  const progress = busy ? t('messages.vendorProgress', { count: results.filter((r) => r.threadId).length, total: selected.length }) : '';
  const activeName = cost?.vendors.find((v) => v.vendorId === activeVendor)?.companyName;
  const started = results.length > 0 || busy;
  return <Screen padded={false}><KeyboardAvoidingView style={{ flex: 1 }} keyboardVerticalOffset={insets.top + spacing[4]} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
    <AppBar title={t('messages.askDesign')} back safeArea={false} />
    <ScrollView ref={scroll} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: spacing.gutter, gap: spacing[3] }}>
    <Text testID="inquiry-progress" accessibilityLiveRegion="polite">{[activeName ? t('messages.sendingVendor', { name: activeName }) : '', progress].filter(Boolean).join('. ')}</Text>
    {query.isPending ? <Spinner /> : query.isError || !cost ? <><Text accessibilityRole="alert">{t('messages.designUnavailable')}</Text><Button onPress={() => { void query.refetch(); }}>{t('common.retry')}</Button></> : <>
      <Card><Text>{query.data?.name}</Text><Text>{rooms.data?.find((r) => r.id === query.data?.roomId)?.name}</Text><Text>{formatPrice(cost.total, cost.currency, i18n.language)}</Text></Card>
      {!cost.vendors.length ? <Text>{t('messages.noVendors')}</Text> : <>
        {skippedNames(results).length > 0 && <Text testID="vendors-skipped" accessibilityRole="alert">{t('messages.vendorsSkipped', { names: skippedNames(results).join(', ') })}</Text>}
        {cost.vendors.map((v) => <View key={v.vendorId}><Checkbox testID={`select-vendor-${v.vendorId}`} disabled={busy || !acceptsInquiries(v) || !!results.find((r) => r.vendorId === v.vendorId)?.threadId || !!results.find((r) => r.vendorId === v.vendorId)?.skipped} checked={selected.includes(v.vendorId)} label={`${v.companyName} · ${t('messages.vendorItems', { count: v.itemCount })} · ${formatPrice(v.subtotal, cost.currency, i18n.language)}`} onChange={() => { if (!busy && acceptsInquiries(v) && !results.find((r) => r.vendorId === v.vendorId)?.threadId && !results.find((r) => r.vendorId === v.vendorId)?.skipped) setSelection(toggleVendor(selected, v.vendorId)); }} />
          {activeVendor !== v.vendorId && started && results.find((r) => r.vendorId === v.vendorId) && !results.find((r) => r.vendorId === v.vendorId)?.skipped && <Text accessibilityRole={results.find((r) => r.vendorId === v.vendorId)?.failed ? 'alert' : undefined} style={{ color: results.find((r) => r.vendorId === v.vendorId)?.failed ? colors.danger : colors.ink[700] }}>{t(results.find((r) => r.vendorId === v.vendorId)?.permanent ? 'messages.vendorPermanent' : results.find((r) => r.vendorId === v.vendorId)?.failed ? 'messages.vendorFailed' : 'messages.vendorSent', { name: v.companyName })}</Text>}
          {(!acceptsInquiries(v) || results.find((r) => r.vendorId === v.vendorId)?.skipped) && <Text testID={`vendor-skipped-${v.vendorId}`} style={{ color: colors.ink[700] }}>{t('messages.vendorSkipped', { name: v.companyName })}</Text>}
        </View>)}
        {!started ? <Composer body={body} onChange={setDraft} sending={busy} disabled={!selected.length} disabledHint={t('messages.selectVendorHint')} onSend={() => { void send(); }} /> : selected.some((id) => !results.some((r) => r.vendorId === id && (r.threadId || r.permanent))) && <Button loading={busy} accessibilityHint={busy ? t('messages.sendBusyHint') : undefined} onPress={() => { void send(); }}>{t(results.some((r) => r.failed && selected.includes(r.vendorId)) ? 'messages.retryVendors' : 'messages.send')}</Button>}
        {results.some((r) => r.threadId) && <Button testID="inquiry-done" disabled={busy} variant="secondary" onPress={() => finish()}>{t('messages.done')}</Button>}
      </>}
    </>}
  </ScrollView></KeyboardAvoidingView></Screen>;
}
