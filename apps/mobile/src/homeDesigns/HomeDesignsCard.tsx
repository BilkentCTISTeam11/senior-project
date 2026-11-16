import { router } from 'expo-router';
import { useState } from 'react';
import { Switch, Text, TextInput, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useServerCapability } from '../api/serverCapabilities';
import type { HomeDetail } from '../capture/homeCapture.api';
import { designCost } from '../rooms/model';
import { ConfirmDialog, NameDialog } from '../rooms/RoomDialogs';
import { colors, radii, spacing, typography } from '../theme';
import { announce } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { Button, Card } from '../ui';
import {
  createHomeDesign, deleteHomeDesign, ensureHomeDesignMember, homeDesignError, refreshHomeDesigns, renameHomeDesign, useHomeDesignCost, useHomeDesigns,
  type HomeDesignCost, type HomeDesignSet, type HomeDesignErrorKind,
} from './homeDesigns.api';

export const HOME_DESIGN_CAPABILITY = 'home-design@1';
const text = { maxFontSizeMultiplier: MAX_FONT_SCALE } as const;
const str = (value: unknown) => (typeof value === 'string' ? value : '');
const num = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);

/**
 * P3-7 Rev 4 item 1: the "Ev tasarımları" card of the home screen. Shown only when the server lists `home-design@1` (hidden while the
 * capability is loading or when its read failed). One request at a time: every button is disabled while one runs.
 * "Tasarla" = ensure the room's member design of the set, then open the existing editor route on it (the phone has no level stage until S5).
 */
export function HomeDesignsCard({ home }: { home: HomeDetail }) {
  const { t, i18n } = useTranslation();
  const capable = useServerCapability(HOME_DESIGN_CAPABILITY);
  const list = useHomeDesigns(home.id, capable);
  const [name, setName] = useState('');
  const [adopt, setAdopt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<HomeDesignErrorKind | null>(null);
  const [renaming, setRenaming] = useState<HomeDesignSet | null>(null);
  const [deleting, setDeleting] = useState<HomeDesignSet | null>(null);
  if (!capable) return null;
  const rooms = home.spaces.filter((space) => !space.room.invalid);
  const roomName = (roomId: string) => rooms.find((space) => space.room.id === roomId)?.room.name ?? '';
  const money = (total: number, currency: string) => designCost({ cost: { total, currency } }, i18n.language) ?? `${total} ${currency}`;

  async function run(work: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await work(); }
    catch (reason) { const kind = homeDesignError(reason); setError(kind); announce(t(`homes.designs.error.${kind}`)); if (kind === 'gone') void refreshHomeDesigns(home.id); }
    finally { setBusy(false); }
  }
  const create = () => run(async () => {
    await createHomeDesign(home.id, name.trim(), adopt);
    setName(''); setAdopt(false);
    await refreshHomeDesigns(home.id);
  });
  const design = (set: HomeDesignSet, roomId: string) => run(async () => {
    const member = await ensureHomeDesignMember(set.id, roomId);
    router.push(`/editor/${member.designId}`);
  });

  return <>
    <Card testID="home-designs-card" style={{ gap: spacing[3] }}>
      <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{t('homes.designs.title')}</Text>
      {list.isError && <Text testID="home-designs-load-error" {...text} style={{ color: colors.ink[700] }}>{t('homes.designs.loadError')}</Text>}
      {list.data?.length === 0 && <Text testID="home-designs-empty" {...text} style={{ color: colors.ink[500] }}>{t('homes.designs.none')}</Text>}
      {list.data?.map((set) => <SetBlock key={set.id} set={set} rooms={rooms} busy={busy} roomName={roomName} money={money}
        onDesign={(roomId) => { void design(set, roomId); }} onRename={() => setRenaming(set)} onDelete={() => setDeleting(set)} />)}
      <View style={{ gap: spacing[2] }}>
        <TextInput testID="home-designs-name" accessibilityLabel={t('homes.designs.namePlaceholder')} placeholder={t('homes.designs.namePlaceholder')} value={name} onChangeText={setName} maxLength={80}
          editable={!busy} style={{ minHeight: 48, borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, paddingHorizontal: spacing[3] }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3], minHeight: 44 }}>
          <Text {...text} style={{ flex: 1, color: colors.ink[700] }}>{t('homes.designs.adopt')}</Text>
          <Switch testID="home-designs-adopt" accessibilityLabel={t('homes.designs.adopt')} value={adopt} onValueChange={setAdopt} disabled={busy} />
        </View>
        <Button testID="home-designs-create" variant="secondary" disabled={busy || !name.trim()} loading={busy} onPress={() => { void create(); }}>{t('homes.designs.create')}</Button>
      </View>
      {error && <Text testID="home-designs-error" accessibilityRole="alert" {...text} style={{ color: colors.ink[950] }}>{t(`homes.designs.error.${error}`)}</Text>}
    </Card>
    {renaming && <NameDialog title={t('homes.designs.rename')} initial={renaming.name} onClose={() => setRenaming(null)}
      onSave={async (next) => { const set = renaming; setRenaming(null); await run(async () => { await renameHomeDesign(set.id, next); await refreshHomeDesigns(home.id); }); }} />}
    {deleting && <ConfirmDialog title={t('homes.designs.deleteConfirm', { name: deleting.name })} onClose={() => setDeleting(null)}
      onConfirm={async () => { const set = deleting; setDeleting(null); await run(async () => { await deleteHomeDesign(set.id); await refreshHomeDesigns(home.id); }); }} />}
  </>;
}

function SetBlock({ set, rooms, busy, roomName, money, onDesign, onRename, onDelete }: {
  set: HomeDesignSet; rooms: HomeDetail['spaces']; busy: boolean; roomName: (roomId: string) => string; money: (total: number, currency: string) => string;
  onDesign: (roomId: string) => void; onRename: () => void; onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [costOpen, setCostOpen] = useState(false);
  const cost = useHomeDesignCost(set.id, costOpen);
  const itemCount = (roomId: string) => set.members.find((m) => m.roomId === roomId)?.itemCount;
  return <View testID={`home-design-${set.id}`} style={{ gap: spacing[2], borderTopWidth: 1, borderTopColor: colors.ink[200], paddingTop: spacing[2] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
      <Text {...text} style={{ flex: 1, color: colors.ink[950], fontWeight: typography.weights.semibold }}>{set.name}</Text>
      <Button testID={`home-design-${set.id}-rename`} variant="ghost" disabled={busy} onPress={onRename}>{t('homes.designs.rename')}</Button>
      <Button testID={`home-design-${set.id}-delete`} variant="ghost" disabled={busy} onPress={onDelete}>{t('rooms.delete')}</Button>
    </View>
    {rooms.map((space) => {
      const count = itemCount(space.room.id);
      return <View key={space.room.id} testID={`home-design-${set.id}-room-${space.room.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 44 }}>
        <View style={{ flex: 1 }}>
          <Text {...text} style={{ color: colors.ink[950] }}>{space.room.name}</Text>
          <Text {...text} style={{ color: colors.ink[500] }}>{count === undefined ? t('homes.designs.noDesign') : t('homes.designs.items', { count })}</Text>
        </View>
        <Button testID={`home-design-${set.id}-room-${space.room.id}-design`} variant="secondary" disabled={busy}
          accessibilityLabel={`${t('homes.designs.design')}, ${space.room.name}`} onPress={() => onDesign(space.room.id)}>{t('homes.designs.design')}</Button>
      </View>;
    })}
    <Button testID={`home-design-${set.id}-cost-toggle`} variant="ghost" disabled={busy} onPress={() => setCostOpen((v) => !v)}>{t(costOpen ? 'homes.designs.costHide' : 'homes.designs.costShow')}</Button>
    {costOpen && cost.isError && <Text {...text} style={{ color: colors.ink[700] }}>{t('homes.designs.costError')}</Text>}
    {costOpen && cost.data && <CostSheet setId={set.id} cost={cost.data} roomName={roomName} money={money} />}
  </View>;
}

function CostSheet({ setId, cost, roomName, money }: { setId: string; cost: HomeDesignCost; roomName: (roomId: string) => string; money: (total: number, currency: string) => string }) {
  const { t } = useTranslation();
  const where = (line: Record<string, unknown>) => (Array.isArray(line.roomIds) ? (line.roomIds as unknown[]).map((id) => roomName(str(id))).filter(Boolean).join(', ') : '');
  const label = (line: Record<string, unknown>) => [str(line.name), str(line.variantName)].filter(Boolean).join(' · ');
  return <View testID={`home-design-${setId}-cost`} style={{ gap: spacing[2] }}>
    {cost.rooms.map((room) => <Text key={room.roomId} testID={`home-design-${setId}-cost-room-${room.roomId}`} {...text} style={{ color: colors.ink[700] }}>{`${roomName(room.roomId)}: ${money(room.total, cost.currency)}`}</Text>)}
    <Text testID={`home-design-${setId}-cost-total`} accessibilityRole="summary" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.designs.total', { total: money(cost.total, cost.currency) })}</Text>
    {cost.lines.map((line, index) => <Text key={`l${index}`} testID={`home-design-${setId}-cost-line-${index}`} {...text} style={{ color: colors.ink[700] }}>
      {`${label(line)} · ${num(line.quantity)} × ${money(num(line.unitPrice), cost.currency)} = ${money(num(line.subtotal), cost.currency)}${where(line) ? ` (${where(line)})` : ''}`}</Text>)}
    {cost.surfaceLines.map((line, index) => <Text key={`s${index}`} testID={`home-design-${setId}-cost-surface-${index}`} {...text} style={{ color: colors.ink[700] }}>
      {`${label(line)} · ${money(num(line.total), cost.currency)}${where(line) ? ` (${where(line)})` : ''}`}</Text>)}
    {cost.unpriced.length > 0 && <Text testID={`home-design-${setId}-cost-unpriced`} {...text} style={{ color: colors.ink[500] }}>{t('homes.designs.unpriced', { count: cost.unpriced.length })}</Text>}
  </View>;
}
