import { router, useFocusEffect } from 'expo-router';
import { useCallback, useRef, useState } from 'react';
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
  createHomeDesign, deleteHomeDesign, ensureHomeDesignMember, homeDesignError, refreshHomeDesigns, refreshHomeDesignSets, renameHomeDesign, useHomeDesignCost, useHomeDesigns,
  type HomeDesignCost, type HomeDesignSet, type HomeDesignErrorKind,
} from './homeDesigns.api';

export const HOME_DESIGN_CAPABILITY = 'home-design@1';
const text = { maxFontSizeMultiplier: MAX_FONT_SCALE } as const;
const str = (value: unknown) => (typeof value === 'string' ? value : '');
type BusyAction = 'create' | 'rename' | 'delete' | 'design';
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
  const [action, setAction] = useState<BusyAction | null>(null);
  const busy = action !== null;
  const [error, setError] = useState<HomeDesignErrorKind | null>(null);
  const [renaming, setRenaming] = useState<HomeDesignSet | null>(null);
  const [deleting, setDeleting] = useState<HomeDesignSet | null>(null);
  // The home screen stays mounted under the editor: whatever was edited there shows up when it regains focus.
  const firstFocus = useRef(true);
  useFocusEffect(useCallback(() => {
    if (firstFocus.current) { firstFocus.current = false; return; }
    void refreshHomeDesigns(); // inactive (disabled) queries are only marked stale, nothing is fetched
  }, []));
  if (!capable) return null;
  const rooms = home.spaces.filter((space) => !space.room.invalid);
  // A blank room name falls back to the room type, as the rest of the home screen labels rooms by type.
  const nameOf = (space: HomeDetail['spaces'][number]) => space.room.name.trim() || (space.roomType ? t(`roomType.${space.roomType}`) : t('homes.designs.unnamedRoom'));
  const roomName = (roomId: string) => { const space = rooms.find((candidate) => candidate.room.id === roomId); return space ? nameOf(space) : ''; };
  const money = (total: number, currency: string) => designCost({ cost: { total, currency } }, i18n.language) ?? `${total} ${currency}`;

  async function run(kind: BusyAction, work: () => Promise<void>) {
    if (busy) return;
    setAction(kind);
    setError(null);
    try { await work(); }
    catch (reason) { const kind = homeDesignError(reason); setError(kind); announce(t(`homes.designs.error.${kind}`)); if (kind === 'gone') void refreshHomeDesigns(); }
    finally { setAction(null); }
  }
  const create = () => run('create', async () => {
    await createHomeDesign(home.id, name.trim(), adopt);
    setName(''); setAdopt(false);
    await refreshHomeDesignSets();
  });
  const design = (set: HomeDesignSet, roomId: string) => run('design', async () => {
    const member = await ensureHomeDesignMember(set.id, roomId);
    void refreshHomeDesigns();
    router.push(`/editor/${member.designId}`);
  });

  return <>
    <Card testID="home-designs-card" style={{ gap: spacing[3] }}>
      <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontSize: typography.sizes[20], fontWeight: typography.weights.semibold }}>{t('homes.designs.title')}</Text>
      {list.isError && <Text testID="home-designs-load-error" {...text} style={{ color: colors.ink[700] }}>{t('homes.designs.loadError')}</Text>}
      {list.data?.length === 0 && <Text testID="home-designs-empty" {...text} style={{ color: colors.ink[500] }}>{t('homes.designs.none')}</Text>}
      {list.data?.map((set) => <SetBlock key={set.id} set={set} rooms={rooms} busy={busy} nameOf={nameOf} roomName={roomName} money={money}
        onDesign={(roomId) => { void design(set, roomId); }} onRename={() => setRenaming(set)} onDelete={() => setDeleting(set)} />)}
      <View style={{ gap: spacing[2] }}>
        <TextInput testID="home-designs-name" accessibilityLabel={t('homes.designs.namePlaceholder')} placeholder={t('homes.designs.namePlaceholder')} value={name} onChangeText={setName} maxLength={80}
          editable={!busy} style={{ minHeight: 48, borderWidth: 1, borderColor: colors.ink[200], borderRadius: radii.md, paddingHorizontal: spacing[3] }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[3], minHeight: 44 }}>
          <Text {...text} style={{ flex: 1, color: colors.ink[700] }}>{t('homes.designs.adopt')}</Text>
          <Switch testID="home-designs-adopt" accessibilityLabel={t('homes.designs.adopt')} value={adopt} onValueChange={setAdopt} disabled={busy} />
        </View>
        <Button testID="home-designs-create" variant="secondary" disabled={busy || !name.trim()} loading={action === 'create'} onPress={() => { void create(); }}>{t('homes.designs.create')}</Button>
      </View>
      {error && <Text testID="home-designs-error" accessibilityRole="alert" {...text} style={{ color: colors.ink[950] }}>{t(`homes.designs.error.${error}`)}</Text>}
    </Card>
    {renaming && <NameDialog title={t('homes.designs.renameNamed', { name: renaming.name })} initial={renaming.name} onClose={() => setRenaming(null)}
      onSave={async (next) => { const set = renaming; setRenaming(null); await run('rename', async () => { await renameHomeDesign(set.id, next); await refreshHomeDesigns(); }); }} />}
    {deleting && <ConfirmDialog title={t('homes.designs.deleteConfirm', { name: deleting.name })} onClose={() => setDeleting(null)}
      onConfirm={async () => { const set = deleting; setDeleting(null); await run('delete', async () => { await deleteHomeDesign(set.id); await refreshHomeDesignSets(); }); }} />}
  </>;
}

function SetBlock({ set, rooms, busy, nameOf, roomName, money, onDesign, onRename, onDelete }: {
  set: HomeDesignSet; rooms: HomeDetail['spaces']; busy: boolean; nameOf: (space: HomeDetail['spaces'][number]) => string; roomName: (roomId: string) => string; money: (total: number, currency: string) => string;
  onDesign: (roomId: string) => void; onRename: () => void; onDelete: () => void;
}) {
  const { t } = useTranslation();
  const [costOpen, setCostOpen] = useState(false);
  const cost = useHomeDesignCost(set.id, costOpen);
  const itemCount = (roomId: string) => set.members.find((m) => m.roomId === roomId)?.itemCount;
  return <View testID={`home-design-${set.id}`} style={{ gap: spacing[2], borderTopWidth: 1, borderTopColor: colors.ink[200], paddingTop: spacing[2] }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2] }}>
      <Text {...text} style={{ flex: 1, color: colors.ink[950], fontWeight: typography.weights.semibold }}>{set.name}</Text>
      <Button testID={`home-design-${set.id}-rename`} variant="ghost" disabled={busy} accessibilityLabel={t('homes.designs.renameNamed', { name: set.name })} onPress={onRename}>{t('homes.designs.rename')}</Button>
      <Button testID={`home-design-${set.id}-delete`} variant="ghost" disabled={busy} accessibilityLabel={t('homes.designs.deleteNamed', { name: set.name })} onPress={onDelete}>{t('rooms.delete')}</Button>
    </View>
    {rooms.map((space) => {
      const count = itemCount(space.room.id);
      const title = nameOf(space);
      return <View key={space.room.id} testID={`home-design-${set.id}-room-${space.room.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: spacing[2], minHeight: 44 }}>
        <View style={{ flex: 1 }}>
          <Text {...text} style={{ color: colors.ink[950] }}>{title}</Text>
          <Text {...text} style={{ color: colors.ink[500] }}>{count === undefined ? t('homes.designs.noDesign') : t('homes.designs.items', { count })}</Text>
        </View>
        <Button testID={`home-design-${set.id}-room-${space.room.id}-design`} variant="secondary" disabled={busy}
          accessibilityLabel={t('homes.designs.designNamed', { name: title })} onPress={() => onDesign(space.room.id)}>{t('homes.designs.design')}</Button>
      </View>;
    })}
    <Button testID={`home-design-${set.id}-cost-toggle`} variant="ghost" disabled={busy} onPress={() => setCostOpen((v) => !v)}>{t(costOpen ? 'homes.designs.costHide' : 'homes.designs.costShow')}</Button>
    {costOpen && cost.isError && <Text {...text} style={{ color: colors.ink[700] }}>{t('homes.designs.costError')}</Text>}
    {costOpen && cost.data && <CostSheet setId={set.id} cost={cost.data} roomName={roomName} money={money} />}
  </View>;
}

type Line = Record<string, unknown>;
const list = (value: unknown): Line[] => (Array.isArray(value) ? (value as Line[]) : []);

function CostSheet({ setId, cost, roomName, money }: { setId: string; cost: HomeDesignCost; roomName: (roomId: string) => string; money: (total: number, currency: string) => string }) {
  const { t, i18n } = useTranslation();
  const where = (line: Line) => (Array.isArray(line.roomIds) ? (line.roomIds as unknown[]).map((id) => roomName(str(id))).filter(Boolean).join(', ') : '');
  const label = (line: Line) => [str(line.name), str(line.variantName)].filter(Boolean).join(' · ');
  const decimal = (value: number, digits: number) => new Intl.NumberFormat(i18n.language, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(value);
  const rooms = (line: Line) => (where(line) ? <Text {...text} style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('homes.designs.inRooms', { rooms: where(line) })}</Text> : null);
  const lines = list(cost.lines);
  const surfaces = list(cost.surfaceLines);
  const vendors = list(cost.vendors);
  const known = new Set(vendors.map((v) => str(v.vendorId)));
  // Lines without a listed vendor still show (in a group with no heading) so nothing priced is hidden.
  const groups: { key: string; vendor: Line | null }[] = [...vendors.map((v) => ({ key: str(v.vendorId), vendor: v })), { key: '', vendor: null }];
  const mine = (line: Line, vendor: Line | null) => (vendor ? str(line.vendorId) === str(vendor.vendorId) : !known.has(str(line.vendorId)));
  const configured = list(cost.configuredLines);
  const runs = list(cost.runLines);
  const runKind = (line: Line) => { const kind = str(line.kind); return kind === 'BASE' || kind === 'WALL' ? t(`homes.designs.runKind.${kind}`) : t('homes.designs.runKind.OTHER'); };
  const inRoom = (line: Line) => (str(line.roomId) ? ` · ${roomName(str(line.roomId))}` : '');
  const cm = (metres: unknown) => Math.round(num(metres) * 100);
  return <View testID={`home-design-${setId}-cost`} style={{ gap: spacing[2] }}>
    {cost.rooms.map((room) => <Text key={room.roomId} testID={`home-design-${setId}-cost-room-${room.roomId}`} {...text} style={{ color: colors.ink[700] }}>{`${roomName(room.roomId)}: ${money(room.total, cost.currency)}`}</Text>)}
    {groups.map(({ key, vendor }) => {
      const own = lines.map((line, index) => ({ line, index })).filter(({ line }) => mine(line, vendor));
      const ownSurfaces = surfaces.map((line, index) => ({ line, index })).filter(({ line }) => mine(line, vendor));
      if (own.length + ownSurfaces.length === 0) return null;
      const accepts = vendor ? vendor.acceptsInquiries !== false : null;
      return <View key={`v-${key}`} testID={vendor ? `home-design-${setId}-cost-vendor-${key}` : undefined} style={{ gap: spacing[1] }}>
        {vendor && <>
          <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{str(vendor.companyName)}</Text>
          <Text testID={`home-design-${setId}-cost-inquiry-${key}`} {...text} style={{ color: colors.ink[700] }}>{t(accepts ? 'homes.designs.inquiryOn' : 'homes.designs.inquiryOff')}</Text>
        </>}
        {own.map(({ line, index }) => <View key={`l${index}`} testID={`home-design-${setId}-cost-line-${index}`} accessible>
          <Text {...text} style={{ color: colors.ink[700] }}>{`${label(line)} · ${t('homes.designs.quantity', { count: num(line.quantity) })} × ${money(num(line.unitPrice), cost.currency)} = ${money(num(line.subtotal), cost.currency)}`}</Text>
          {rooms(line)}
        </View>)}
        {ownSurfaces.map(({ line, index }) => {
          const unit = str(line.unit) === 'LITRE' ? 'L' : 'm²';
          const digits = unit === 'L' ? 1 : 2;
          return <View key={`s${index}`} testID={`home-design-${setId}-cost-surface-${index}`} accessible>
            <Text {...text} style={{ color: colors.ink[700] }}>{`${label(line)} · ${money(num(line.unitPrice), cost.currency)}/${unit} × ${decimal(num(line.quantity), digits)} ${unit} = ${money(num(line.total), cost.currency)}`}</Text>
            {rooms(line)}
          </View>;
        })}
        {vendor && <Text {...text} style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{`${t('homes.designs.subtotal')}: ${money(num(vendor.subtotal), cost.currency)}`}</Text>}
      </View>;
    })}
    {configured.length > 0 && <View testID={`home-design-${setId}-cost-configured`} style={{ gap: spacing[1] }}>
      <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.designs.configured')}</Text>
      {configured.map((line, index) => <Text key={`c${index}`} {...text} style={{ color: colors.ink[700] }}>
        {`${str(line.name)} · ${t('homes.designs.configuredSize', { width: cm(line.width), height: cm(line.height), depth: cm(line.depth) })}${inRoom(line)}`}</Text>)}
    </View>}
    {runs.length > 0 && <View testID={`home-design-${setId}-cost-runs`} style={{ gap: spacing[1] }}>
      <Text accessibilityRole="header" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.designs.runs')}</Text>
      {runs.map((line, index) => <Text key={`r${index}`} {...text} style={{ color: colors.ink[700] }}>{`${runKind(line)}${inRoom(line)}`}</Text>)}
    </View>}
    <Text testID={`home-design-${setId}-cost-total`} accessibilityRole="summary" {...text} style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('homes.designs.total', { total: money(cost.total, cost.currency) })}</Text>
    {cost.external && <Text testID={`home-design-${setId}-cost-renoda-only`} {...text} style={{ color: colors.ink[700], fontSize: typography.sizes[12] }}>{t('homes.designs.renodaOnly')}</Text>}
    {cost.unpriced.length > 0 && <Text testID={`home-design-${setId}-cost-unpriced`} {...text} style={{ color: colors.ink[500] }}>{t('homes.designs.unpriced', { count: cost.unpriced.length })}</Text>}
    {vendors.length > 0 && <Text {...text} style={{ color: colors.ink[500], fontSize: typography.sizes[12] }}>{t('homes.designs.inquiryNote')}</Text>}
  </View>;
}
