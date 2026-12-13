import { quotaParams, ApiError, type Room } from '@keyif/api-client';
import { ensureCounterClockwise, signedArea, validatePolygon, wallsOf } from '@keyif/scene-engine';
import type { RoomOpening, Vec2 } from '@keyif/scene-schema';
import { Redirect, router, useNavigation, useLocalSearchParams } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';
import { useEffect, useRef, useState } from 'react';
import { Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMe } from '../../api/client';
import { newRoomEditorSearch } from '../../editor/bridge';
import { aiConfiguratorPath, placementSearch } from '../../rooms/placement';
import { useSession } from '../../auth/session';
import { getCapabilityClass } from '../../capabilities';
import { addCorner, applyWallLength, canCarryOver, defaultOpening, dimensionsInRange, formatLength, freeformAsQuick, invalidEdges, MAX_OPENINGS, parseLength, quickAsFreeform, rectangle, roomDocument, serverInvalidEdges, shortWalls, validateOpenings, type FreeformPlan } from '../../rooms/configurator';
import { FloorPlanCanvas } from '../../rooms/FloorPlanCanvas';
import { OpeningEditors } from '../../rooms/OpeningEditors';
import { createConfiguredRoom, createDesign, type AiRoomDraftResponse } from '../../rooms/rooms.api';
import { AiRoomDraftCard } from '../../rooms/AiRoomDraftCard';
import { currentStructures, draftToForm, isAiOpening, openingsAfterResize, type DraftStructures } from '../../rooms/aiDraft';
import { colors } from '../../theme';
import { AppBar, Button, Card, Chip, Field, Screen } from '../../ui';

type Mode = 'quick' | 'freeform';
/**
 * What the form holds; the AI card asks before overwriting only when this differs from the last fill. The mode is not
 * part of it (AI-13e): both modes show the same room, so switching is not an edit.
 */
const formSignature = (values: unknown[]) => JSON.stringify(values);
/** An empty or still-carried freeform plan is not the user's work, so it never makes the AI card ask before a draft. */
const freeformSignature = (plan: FreeformPlan, carried: FreeformPlan | null) => canCarryOver(plan, carried) ? null : [plan.points, plan.closed, plan.openings];
export default function RoomConfigurator() {
  const { place, compose, ai } = useLocalSearchParams<{ place?: string; compose?: string; ai?: string }>();
  // The "Describe it" entry on the New room screen; plain "Build room" never shows the AI card.
  const aiEntry = ai === '1';
  const { t, i18n } = useTranslation();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const status = useSession((s) => s.status);
  const me = useMe();
  const locale = i18n.resolvedLanguage ?? 'tr';
  const [mode, setMode] = useState<Mode>('quick');
  const [name, setName] = useState(() => t('configurator.defaultName'));
  const [widthText, setWidth] = useState(() => formatLength(4.2, locale));
  const [depthText, setDepth] = useState(() => formatLength(3.6, locale));
  const [ceilingText, setCeiling] = useState(() => formatLength(2.7, locale));
  const [quickOpenings, setQuickOpenings] = useState<RoomOpening[]>([{ id: 'quick-door', wallIndex: 0, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.9, swing: 'INWARD_LEFT' }]);
  const [freeform, setFreeform] = useState<{ points: Vec2[]; closed: boolean }>({ points: [], closed: false });
  const { points, closed } = freeform;
  const [freeOpenings, setFreeOpenings] = useState<RoomOpening[]>([]);
  const [tool, setTool] = useState<'select' | 'DOOR' | 'WINDOW'>('select');
  const [selected, setSelected] = useState<number>();
  const [lengthText, setLength] = useState('');
  const [serverEdges, setServerEdges] = useState<number[]>([]);
  const [serverPolygonInvalid, setServerPolygonInvalid] = useState(false);
  const [serverOpeningIds, setServerOpeningIds] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [dirty, setDirty] = useState(false);
  const [createdRoom, setCreatedRoom] = useState<Room | null>(null);
  const [destination, setDestination] = useState<string>();
  const [confirm, setConfirm] = useState<{ message: string; action: () => void }>();
  const serial = useRef(0);
  // AI-13: columns and interior walls of the last draft (no editor here; carried along and sent on save).
  const [draftStructures, setDraftStructures] = useState<DraftStructures | null>(null);
  // A draft request is running: the form and save are locked so its answer never overwrites edits made meanwhile.
  const [aiPending, setAiPending] = useState(false);
  // Bumped on every applied draft so the canvas remounts and fits the new plan (zoom and pan reset).
  const [draftSerial, setDraftSerial] = useState(0);
  // AI-13d: the plan the last quick → freeform switch put into freeform; null when freeform is the user's own (or a
  // POLYGON draft's). While set, a quick draft's structures follow the freeform plan.
  const [carried, setCarried] = useState<FreeformPlan | null>(null);
  // AI-13e: the quick plan at the last carry (JSON). Unlike `carried` it survives Clear/Undo: quick unchanged since then
  // holds nothing freeform did not get, so it may follow a new freeform drawing.
  const [carriedQuick, setCarriedQuick] = useState<string | null>(null);
  // Quick holds its own content (a quick draft, or edited size/openings). False for the untouched default and for a
  // rectangle derived from the freeform plan (AI-13e): only then is quick re-derived from freeform.
  const [quickTouched, setQuickTouched] = useState(false);
  // AI-13e: quick shows the rectangle derived from the freeform plan; `dropped` openings did not fit it.
  const [derived, setDerived] = useState<{ dropped: number } | null>(null);
  const signature = formSignature([name, widthText, depthText, ceilingText, quickOpenings, freeformSignature({ points, closed, openings: freeOpenings }, carried)]);
  const [filledSignature, setFilledSignature] = useState(signature);
  const width = parseLength(widthText, locale);
  const depth = parseLength(depthText, locale);
  const ceiling = parseLength(ceilingText, locale);
  const polygon = mode === 'quick' ? rectangle(Number.isFinite(width) && width > 0 ? width : 1, Number.isFinite(depth) && depth > 0 ? depth : 1) : points;
  const openings = mode === 'quick' ? quickOpenings : freeOpenings;
  const issues = mode === 'freeform' ? validatePolygon(points) : [];
  const badPolygon = mode === 'freeform' && (!closed || issues.length > 0 || serverPolygonInvalid);
  const edges = [...new Set([...invalidEdges(issues), ...serverEdges])];
  const openingErrors = [...new Set([...validateOpenings(polygon, openings), ...serverOpeningIds])];
  const basicsValid = !!name.trim() && name.trim().length <= 80 && ceiling >= 2 && ceiling <= 6;
  const dimensionsValid = mode !== 'quick' || dimensionsInRange(width, depth);
  const valid = basicsValid && dimensionsValid && !badPolygon && openingErrors.length === 0 && openings.length <= MAX_OPENINGS;
  const warnings = shortWalls(polygon);
  const quota = me.data?.entitlements.rooms;
  const aiEnabled = me.data?.entitlements.aiEnabled === true;
  const structureState = currentStructures(draftStructures, mode, mode === 'quick' ? polygon : closed ? points : null, openings, carried !== null);
  const quickHasWindow = quickOpenings.some((o) => o.type === 'WINDOW');
  // "Remove window" drops every window at once; with AI openings each one is removed in its own editor instead.
  const showWindowToggle = !(quickHasWindow && quickOpenings.some(isAiOpening));

  usePreventRemove(dirty && !destination && status === 'authenticated', ({ data }) => {
    if (saving.current) return;
    setConfirm({ message: t('configurator.discard'), action: () => navigation.dispatch(data.action) });
  });
  useEffect(() => {
    if (destination) router.replace(destination as Parameters<typeof router.replace>[0]);
  }, [destination]);
  useEffect(() => {
    if (Platform.OS !== 'web' || !dirty || destination) return;
    const handler = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [dirty, destination]);

  function change() { setDirty(true); setError(''); setServerOpeningIds([]); }
  function geometryChanged() { change(); setServerEdges([]); setServerPolygonInvalid(false); }
  function updateOpenings(next: RoomOpening[]) {
    change();
    if (mode === 'quick') { setQuickOpenings(next); setQuickTouched(true); } else setFreeOpenings(next);
  }
  function addOpening(wall: number, kind: 'DOOR' | 'WINDOW') {
    if (openings.length >= MAX_OPENINGS) { setError(t('configurator.maxOpenings')); return; }
    const opening = defaultOpening(polygon, wall, kind, `opening-${++serial.current}`);
    if (opening) {
      change();
      const append = (current: RoomOpening[]) => current.length < MAX_OPENINGS ? [...current, opening] : current;
      if (mode === 'quick') { setQuickOpenings(append); setQuickTouched(true); } else setFreeOpenings(append);
    }
  }
  function tapWall(wall: number) {
    if (tool !== 'select') { addOpening(wall, tool); return; }
    setSelected(wall);
    setLength(formatLength(wallsOf(points)[wall]!.length, locale));
  }
  /** Quick shows the characteristic rectangle of a freeform plan (AI-13e); false when the plan has none in 1–30 m. */
  function deriveQuick(plan: Vec2[], planOpenings: RoomOpening[]) {
    const rect = freeformAsQuick(plan, planOpenings);
    if (!rect) return false;
    setWidth(formatLength(rect.width, locale)); setDepth(formatLength(rect.depth, locale)); setQuickOpenings(rect.openings);
    setQuickTouched(false); setDerived({ dropped: rect.dropped });
    return true;
  }
  /**
   * Both modes show the room (AI-13d, AI-13e). Quick → freeform: while freeform is not the user's (empty or still the
   * last carried plan) it becomes the quick rectangle, or empty when quick has no valid size. Freeform → quick: while
   * quick holds nothing freeform does not already have (untouched default, a derived rectangle, or quick unchanged
   * since it was carried) and freeform holds a closed valid plan that is not just the carried quick rectangle, quick
   * becomes its bounding rectangle. A drawing or POLYGON draft in freeform is never replaced on a switch, and quick
   * edits made after the last carry are never replaced on a switch.
   */
  function switchMode(next: Mode) {
    setError('');
    if (next === mode) return;
    setMode(next);
    const free = { points, closed, openings: freeOpenings };
    if (next === 'quick') {
      const quickInFreeform = !quickTouched || JSON.stringify(quickAsFreeform(width, depth, quickOpenings)) === carriedQuick;
      // Freeform edited back to exactly the carried plan still refreshes a derived quick (identity map, no loop).
      const fromFreeform = !canCarryOver(free, carried) || (!!carried && !!derived && !quickTouched);
      if (quickInFreeform && closed && fromFreeform && validatePolygon(points).length === 0 && deriveQuick(points, freeOpenings)) setServerOpeningIds([]);
      // Quick no longer shows the freeform plan (none to derive, or quick is the user's): the note would be stale.
      else setDerived(null);
      return;
    }
    if (!canCarryOver(free, carried)) return;
    const plan = dimensionsInRange(width, depth) ? quickAsFreeform(width, depth, quickOpenings) : null;
    if (!plan && !points.length) return;
    setFreeform(plan ? { points: plan.points, closed: true } : { points: [], closed: false }); setFreeOpenings(plan?.openings ?? []); setCarried(plan);
    setCarriedQuick(plan && JSON.stringify(plan));
    setTool('select'); setSelected(undefined); setLength('');
    setServerEdges([]); setServerPolygonInvalid(false); setServerOpeningIds([]);
  }
  /**
   * Fills the form from a draft. Nothing is saved; the draft's openings replace the default door entirely. The other
   * mode always follows the new room (AI-13e; the card already asked before overwriting any edit): a RECT draft drops
   * freeform so the rectangle carries on the next switch, a POLYGON draft derives quick (kept only when the polygon
   * has no rectangle in 1–30 m).
   */
  function applyDraft(response: AiRoomDraftResponse) {
    const nextSerial = draftSerial + 1;
    const form = draftToForm(response, locale, nextSerial);
    const next = { width: widthText, depth: depthText, quick: quickOpenings, points, closed, free: freeOpenings };
    if (form.mode === 'quick') {
      next.width = form.widthText!; next.depth = form.depthText!; next.quick = form.openings;
      next.points = []; next.closed = false; next.free = [];
      setQuickTouched(true); setDerived(null);
    } else {
      next.points = form.points!; next.closed = true; next.free = form.openings;
      const rect = freeformAsQuick(form.points!, form.openings);
      if (rect) {
        next.width = formatLength(rect.width, locale); next.depth = formatLength(rect.depth, locale); next.quick = rect.openings;
        setQuickTouched(false);
      }
      setDerived(rect && { dropped: rect.dropped });
    }
    setMode(form.mode); setName(form.name); setCeiling(form.ceilingText);
    setWidth(next.width); setDepth(next.depth); setQuickOpenings(next.quick);
    setFreeform({ points: next.points, closed: next.closed }); setFreeOpenings(next.free);
    setDraftStructures(form.structures); setCarried(null); setCarriedQuick(null);
    setTool('select'); setSelected(undefined); setLength('');
    setServerEdges([]); setServerPolygonInvalid(false); setServerOpeningIds([]); setError('');
    setDirty(true);
    setDraftSerial(nextSerial);
    setFilledSignature(formSignature([form.name, next.width, next.depth, form.ceilingText, next.quick, freeformSignature({ points: next.points, closed: next.closed, openings: next.free }, null)]));
  }
  async function save() {
    if (saving.current || aiPending || (!createdRoom && !valid)) return;
    Keyboard.dismiss();
    saving.current = true;
    setBusy(true); setError('');
    try {
      const room = createdRoom ?? await createConfiguredRoom({ mode, name: name.trim(), ceilingHeight: ceiling, width, depth, floorPolygon: points, openings, structures: structureState.items });
      // A design failure can be retried without creating a second room or consuming quota twice.
      setCreatedRoom(room);
      const design = await createDesign(room.id, room.name);
      // CV2-16c2: the new room opens with its default ceiling spots.
      setDestination(`/editor/${design.id}${newRoomEditorSearch(place, compose)}`);
    } catch (value) {
      if (value instanceof ApiError && value.code === 'QUOTA_EXCEEDED') { setDestination(`/plans?${new URLSearchParams(quotaParams(value.details))}`); return; }
      if (value instanceof ApiError && value.code === 'POLYGON_INVALID') {
        setServerPolygonInvalid(true); setServerEdges(serverInvalidEdges(value)); setError(t('configurator.polygonInvalid'));
      } else if (value instanceof ApiError && value.code.startsWith('OPENING_')) {
        // Current API omits opening IDs. Highlight the affected wall's openings when supplied, otherwise all.
        const match = value.message.match(/wall (\d+)/);
        const wall = match ? Number(match[1]) - (value.code === 'OPENING_WALL' ? 0 : 1) : undefined;
        const ids = openings.filter((o) => wall === undefined || o.wallIndex === wall).map((o) => o.id);
        setServerOpeningIds(ids.length ? ids : openings.map((o) => o.id)); setError(t('configurator.openingInvalid'));
      } else setError(t('configurator.saveError'));
    } finally { saving.current = false; setBusy(false); }
  }
  function requestSave() {
    if (aiPending) return;
    if (!createdRoom && warnings.length) setConfirm({ message: t('configurator.shortWalls', { walls: warnings.map((i) => i + 1).join(', ') }), action: () => { void save(); } });
    else void save();
  }
  if (status !== 'authenticated') return <Redirect href={{ pathname: '/auth/gate', params: { feature: 'rooms', returnTo: aiEntry ? aiConfiguratorPath(place, compose) : `/rooms/configurator${placementSearch(place, compose)}` } }} />;
  return <Screen padded={false}><KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1 }}>
    <AppBar title={t(aiEntry ? 'rooms.routes.ai.title' : 'rooms.buildRoom')} back safeArea={false} />
    <ScrollView keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets contentContainerStyle={{ padding: 16, gap: 16 }}>
      {!!error && <Text accessibilityRole="alert" style={{ color: colors.danger }}>{error}</Text>}
      {!!createdRoom && !busy && <Text style={{ color: colors.ink[700] }}>{t('configurator.designRetry')}</Text>}
      {aiEntry && aiEnabled && !createdRoom && <View pointerEvents={busy ? 'none' : 'auto'}>
        <AiRoomDraftCard dirty={signature !== filledSignature} onApply={applyDraft} structures={structureState.items} droppedStructures={structureState.dropped}
          hiddenStructures={structureState.hidden} structuresMode={draftStructures?.mode ?? mode} onPendingChange={setAiPending} autoFocus />
      </View>}
      <View testID="configurator-form" pointerEvents={busy || createdRoom || aiPending ? 'none' : 'auto'} style={{ gap: 16 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {(['quick', 'freeform'] as const).map((next) => <Chip key={next} testID={`configurator-mode-${next}`} active={mode === next} onPress={() => switchMode(next)}>{t(`configurator.${next}`)}</Chip>)}
        </View>
        <Field testID="configurator-name" label={t('rooms.name')} value={name} maxLength={80} onChangeText={(next) => { change(); setName(next); }} />
        <FloorPlanCanvas key={`${mode}-${draftSerial}`} document={roomDocument(polygon, ceiling || 2.7, openings, getCapabilityClass(), mode)} freeform={mode === 'freeform'} closed={mode === 'quick' || closed} invalidEdges={edges} selectedWall={selected}
          onPoint={(point) => { geometryChanged(); setFreeform((current) => current.closed ? current : addCorner(current.points, point)); }} onWall={mode === 'freeform' ? tapWall : undefined} />
        {mode === 'freeform' && <>
          <Text style={{ color: colors.ink[700] }}>{t(closed ? 'configurator.closedHint' : 'configurator.gridHint')}</Text>
          {badPolygon && <Text testID="polygon-error" accessibilityRole="alert" style={{ color: colors.danger }}>{t('configurator.polygonInvalid')}</Text>}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button variant="secondary" disabled={!points.length} onPress={() => { geometryChanged(); setFreeOpenings([]); setSelected(undefined); if (!closed && points.length <= 1) setCarried(null); setFreeform((current) => current.closed ? { ...current, closed: false } : { ...current, points: current.points.slice(0, -1) }); }}>{t('configurator.undo')}</Button>
            <Button variant="ghost" disabled={!points.length} onPress={() => { geometryChanged(); setFreeform({ points: [], closed: false }); setFreeOpenings([]); setSelected(undefined); setCarried(null); }}>{t('configurator.clear')}</Button>
          </View>
          {closed && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{(['select', 'DOOR', 'WINDOW'] as const).map((next) => <Chip key={next} active={tool === next} onPress={() => setTool(next)}>{t(`configurator.${next}`)}</Chip>)}</View>}
          {closed && selected !== undefined && <Card style={{ gap: 12 }}>
            <Text>{t('configurator.selectedWall', { value: formatLength(wallsOf(points)[selected]?.length ?? 0, locale) })}</Text>
            <Field testID="wall-length" label={t('configurator.wallLength')} keyboardType="decimal-pad" value={lengthText} onChangeText={(next) => { change(); setLength(next); }} />
            <Button disabled={!(parseLength(lengthText, locale) >= 0.1 && parseLength(lengthText, locale) <= 30)} onPress={() => { geometryChanged(); const next = applyWallLength(points, selected, parseLength(lengthText, locale)); if (signedArea(next) <= 0) setSelected((next.length - 2 - selected + next.length) % next.length); setFreeform({ points: ensureCounterClockwise(next), closed: true }); setFreeOpenings((current) => openingsAfterResize(current, next)); }}>{t('configurator.apply')}</Button>
          </Card>}
        </>}
        {mode === 'quick' && <View style={{ flexDirection: 'row', gap: 12 }}>
          <View style={{ flex: 1 }}><Field testID="configurator-width" label={t('configurator.width')} keyboardType="decimal-pad" value={widthText} hint={Number.isFinite(width) ? undefined : t('configurator.numberHint')} onChangeText={(next) => { geometryChanged(); setQuickTouched(true); setWidth(next); }} onBlur={() => { if (Number.isFinite(width)) setWidth(formatLength(width, locale)); }} /></View>
          <View style={{ flex: 1 }}><Field testID="configurator-depth" label={t('configurator.depth')} keyboardType="decimal-pad" value={depthText} hint={Number.isFinite(depth) ? undefined : t('configurator.numberHint')} onChangeText={(next) => { geometryChanged(); setQuickTouched(true); setDepth(next); }} onBlur={() => { if (Number.isFinite(depth)) setDepth(formatLength(depth, locale)); }} /></View>
        </View>}
        {mode === 'quick' && derived && !quickTouched && <Text testID="configurator-derived-note" style={{ color: colors.ink[700] }}>
          {[t('configurator.derivedNote'), ...(derived.dropped > 0 ? [t('configurator.derivedDropped', { count: derived.dropped })] : [])].join(' ')}
        </Text>}
        <Field testID="configurator-ceiling" label={t('configurator.ceiling')} keyboardType="decimal-pad" value={ceilingText} hint={Number.isFinite(ceiling) ? undefined : t('configurator.numberHint')} onChangeText={(next) => { change(); setCeiling(next); }} onBlur={() => { if (Number.isFinite(ceiling)) setCeiling(formatLength(ceiling, locale)); }} />
        {!basicsValid && <Text style={{ color: colors.danger }}>{t('configurator.basicsInvalid')}</Text>}
        {!dimensionsValid && <Text style={{ color: colors.danger }}>{t('configurator.dimensionsInvalid')}</Text>}
        <Text accessibilityRole="header" style={{ fontWeight: '600', color: colors.ink[950] }}>{t('configurator.openings')}</Text>
        {mode === 'quick' && <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {showWindowToggle && <Button testID="configurator-window" variant="secondary" disabled={!quickHasWindow && openings.length >= MAX_OPENINGS} onPress={() => { if (quickHasWindow) updateOpenings(openings.filter((o) => o.type !== 'WINDOW')); else addOpening(2, 'WINDOW'); }}>{t(quickHasWindow ? 'configurator.removeWindow' : 'configurator.addWindow')}</Button>}
          <Button variant="ghost" disabled={openings.length >= MAX_OPENINGS} onPress={() => addOpening(0, 'DOOR')}>{t('configurator.addDoor')}</Button>
        </View>}
        <OpeningEditors key={`openings-${mode}-${draftSerial}`} polygon={polygon} openings={openings} onChange={updateOpenings} errors={openingErrors} />
      </View>
    </ScrollView>
    <View style={{ backgroundColor: colors.white, padding: 16, paddingBottom: Math.max(16, insets.bottom), gap: 8 }}>
      <Text testID="configurator-quota" style={{ color: colors.ink[700] }}>{t('configurator.quota', { used: quota?.used ?? '…', limit: quota ? quota.limit ?? t('plans.unlimited') : '…' })}</Text>
      <Button testID="configurator-save" block disabled={(!createdRoom && !valid) || aiPending} loading={busy} onPress={requestSave}>{t(createdRoom ? 'configurator.retryDesign' : 'configurator.save')}</Button>
    </View>
    <Modal visible={!!confirm} transparent animationType="fade" onRequestClose={() => setConfirm(undefined)}><View style={{ flex: 1, justifyContent: 'center', backgroundColor: '#0008', padding: 24 }}><Card style={{ gap: 16 }}>
      <Text>{confirm?.message}</Text><Button block variant="secondary" onPress={() => setConfirm(undefined)}>{t('common.cancel')}</Button><Button block onPress={() => { const action = confirm?.action; setConfirm(undefined); action?.(); }}>{t('configurator.continue')}</Button>
    </Card></View></Modal>
  </KeyboardAvoidingView></Screen>;
}
