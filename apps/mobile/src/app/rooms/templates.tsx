import { quotaParams, ApiError, type Room } from '@keyif/api-client';
import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { newRoomEditorSearch } from '../../editor/bridge';
import { placementSearch } from '../../rooms/placement';
import { useSession } from '../../auth/session';
import { filterTemplates, templateCategory, templateDimensions } from '../../rooms/model';
import { createDesign, createFromTemplate, useTemplates } from '../../rooms/rooms.api';
import { TemplateOutline } from '../../rooms/TemplateOutline';
import { colors, radii, spacing, typography } from '../../theme';
import { AppBar, Button, Card, EmptyState, Screen, Spinner, toast } from '../../ui';

export default function Templates() {
  const { place, compose } = useLocalSearchParams<{ place?: string; compose?: string }>();
  const { t } = useTranslation();
  const status = useSession((s) => s.status);
  const templates = useTemplates();
  const [category, setCategory] = useState('all');
  const [selected, setSelected] = useState<Room | null>(null);
  const [busy, setBusy] = useState(false);
  if (status === 'guest') return <Redirect href={{ pathname: '/auth/gate', params: { feature: 'rooms', returnTo: `/rooms/templates${placementSearch(place, compose)}` } }} />;
  const rows = templates.data ?? [];
  const categories = ['all', ...new Set(rows.map(templateCategory))];
  async function applyTemplate() {
    if (!selected || !selected.templateKey || busy) return;
    setBusy(true);
    try {
      const room = await createFromTemplate(selected.templateKey);
      const design = await createDesign(room.id, room.name);
      // CV2-16c2: the new room opens with its default ceiling spots.
      router.replace(`/editor/${design.id}${newRoomEditorSearch(place, compose)}`);
    } catch (error) {
      if (error instanceof ApiError && error.code === 'QUOTA_EXCEEDED') router.push({ pathname: '/plans', params: quotaParams(error.details) });
      else toast.show(t('common.error'));
    } finally { setBusy(false); }
  }
  return <Screen padded={false}><AppBar title={t('rooms.templates')} back safeArea={false} />
    {templates.isPending ? <Spinner /> : templates.isError ? <EmptyState title={t('common.error')} body={t('rooms.loadError')} action={<Button onPress={() => { void templates.refetch(); }}>{t('common.retry')}</Button>} /> : <ScrollView contentContainerStyle={{ padding: spacing.gutter, gap: spacing[4], paddingBottom: spacing[12] }}>
      <Text style={{ color: colors.ink[700] }}>{t('rooms.templateIntro')}</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing[2] }}>{categories.map((key) => <Pressable key={key} accessibilityRole="button" accessibilityState={{ selected: category === key }} onPress={() => setCategory(key)} style={{ minHeight: 44, paddingHorizontal: spacing[4], borderRadius: radii.pill, justifyContent: 'center', backgroundColor: category === key ? colors.emerald[500] : colors.white, borderWidth: 1, borderColor: category === key ? colors.emerald[500] : colors.ink[200] }}><Text style={{ color: category === key ? colors.white : colors.ink[950] }}>{key === 'all' ? t('rooms.allTemplates') : t(`rooms.categories.${key}`, { defaultValue: key })}</Text></Pressable>)}</ScrollView>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>{filterTemplates(rows, category).map((room) => {
        const [width, depth] = templateDimensions(room);
        const active = selected?.id === room.id;
        return <Pressable key={room.id} testID={`room-template-${room.templateKey}`} accessibilityRole="button" accessibilityLabel={t('rooms.selectTemplate', { name: room.name })} accessibilityState={{ selected: active }} onPress={() => setSelected(room)} style={{ width: '48%', minHeight: 190 }}><Card style={{ flex: 1, borderColor: active ? colors.emerald[500] : colors.ink[200], gap: spacing[2] }}><TemplateOutline room={room} /><Text style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{room.name}</Text><Text style={{ color: colors.ink[500] }}>{t('rooms.dimensions', { width: width.toFixed(1), depth: depth.toFixed(1) })}</Text></Card></Pressable>;
      })}</View>
      {rows.length === 0 && <EmptyState title={t('rooms.noTemplates')} body={t('rooms.loadError')} />}
    </ScrollView>}
    {selected && <View style={{ padding: spacing.gutter, borderTopWidth: 1, borderTopColor: colors.ink[200], backgroundColor: colors.white }}><Button testID="rooms-template-use" block loading={busy} onPress={() => { void applyTemplate(); }}>{t('rooms.useThisTemplate')}</Button></View>}
  </Screen>;
}
