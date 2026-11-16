import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Modal, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { queryClient } from '../../api/queryClient';
import { useSession } from '../../auth/session';
import { HOME_CAPTURE_CHIPS, type HomeCaptureChip } from '../../capture/homeCapture';
import { homeKey, renameHomeLevel, renameHomeRoom, updateHomeSpace, useHome } from '../../capture/homeCapture.api';
import { chipSpace, sameChipSpace } from '../../capture/homePlacement';
import { buildReviewModel, connectedOpeningIds, droppedHintKey, placedSpaceIds, type ReviewLevel, type ReviewModel, type ReviewRoom } from '../../capture/homeReview';
import { HomeRoomOpenings } from '../../capture/HomeRoomOpenings';
import { saveResumedAsNewHome, scheduleHomeUpload, updateHomeLedger, useHomeCaptureStore, type HomeCaptureLedger } from '../../capture/homeUploader';
import { CAPTURE_CONSENT_TEXT_VERSION } from '../../i18n';
import { formatLength } from '../../rooms/configurator';
import { deleteRoom } from '../../rooms/rooms.api';
import { colors, spacing, typography } from '../../theme';
import { announce } from '../../ui/announce';
import { MAX_FONT_SCALE } from '../../ui/fontScale';
import { AppBar, Button, Card, Checkbox, Chip, ChipRow, Field, Screen, Spinner, toast } from '../../ui';

/** P3-2f7d: "Ayrıntıları göster" under the drop badge: each dropped opening's type, width and reason. */
function DroppedDetails({ room }: { room: ReviewRoom }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const typeLabel = (type: ReviewRoom['openingsDroppedItems'][number]['type']) =>
    t(`capture.openings.kinds.${type === 'OPENING' ? 'PASSAGE' : type}`);
  return <View style={{ gap: spacing[1] }}>
    <Button testID={`home-review-dropped-toggle-${room.index}`} size="sm" variant="secondary" accessibilityState={{ expanded }}
      onPress={() => setExpanded((value) => !value)}>
      {t(expanded ? 'capture.home.review.droppedHide' : 'capture.home.review.droppedShow')}
    </Button>
    {expanded && (room.openingsDroppedItems.length ? room.openingsDroppedItems.map((item, n) => (
      <Text key={n} testID={`home-review-dropped-${room.index}-${n}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
        {/* An unreadable size never shows a width. P3-2g-g A3: an open-plan line reads as one sentence. */}
        {item.reason === 'OPEN_PLAN' && item.width !== null
          ? t('capture.home.review.droppedOpenPlan', { width: formatLength(item.width, i18n.language) })
          : item.width === null || item.reason === 'INVALID_SIZE'
          ? t('capture.home.review.droppedItemNoWidth', { type: typeLabel(item.type), reason: t(`capture.home.review.droppedReasons.${item.reason}`) })
          : t('capture.home.review.droppedItem', { type: typeLabel(item.type), width: formatLength(item.width, i18n.language),
            reason: t(`capture.home.review.droppedReasons.${item.reason}`) })}
      </Text>
    )) : <Text testID={`home-review-dropped-none-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
      {t('capture.home.review.droppedNoDetails')}
    </Text>)}
  </View>;
}

/** P3-2 §2.4: the review of a multi-room home scan (rooms by level, upload states, badges, per-room edits). */
export default function HomeReview() {
  const { session } = useLocalSearchParams<{ session?: string }>();
  const { t } = useTranslation();
  const ownerKey = useSession((state) => state.principal?.id);
  const view = useHomeCaptureStore((state) => (session ? state.sessions[session] : undefined));
  const home = useHome(view?.ledger.homeId);
  const [loaded, setLoaded] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [editingLevel, setEditingLevel] = useState<string | null>(null);
  const [consentAccepted, setConsentAccepted] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [confirm, setConfirm] = useState<{ kind: 'delete' | 'dismiss'; room: ReviewRoom } | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);
  const [newHomeBusy, setNewHomeBusy] = useState(false);
  /** P3-2f §5.4: the room whose "Açıklıklar" sheet is open. */
  const [openingsRoom, setOpeningsRoom] = useState<ReviewRoom | null>(null);
  useEffect(() => {
    if (!ownerKey || !session) return;
    let disposed = false;
    void scheduleHomeUpload(ownerKey, session, { force: true }).finally(() => {
      if (!disposed) setLoaded(true);
    });
    return () => {
      disposed = true;
    };
  }, [ownerKey, session]);
  const model = useMemo(
    () => (view ? buildReviewModel(view, home.data, (index) => t('capture.home.roomNumbered', { n: index + 1 })) : null),
    [view, home.data, t],
  );
  useDrainAnnouncement(model);
  if (!session) return <Redirect href="/rooms/capture" />;
  if (!view || !model) {
    return (
      <Screen scroll>
        <AppBar title={t('capture.home.review.title')} back safeArea={false} />
        {loaded ? (
          <View style={{ gap: spacing[4] }}>
            <Text testID="home-review-missing" accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.home.review.missing')}</Text>
            <Button testID="home-review-done" onPress={() => router.replace('/rooms')}>{t('capture.home.review.done')}</Button>
          </View>
        ) : <Spinner />}
      </Screen>
    );
  }
  const sessionView = view;
  const homeId = sessionView.ledger.homeId;
  const roomCount = model.levels.reduce((sum, level) => sum + level.rooms.length, 0) + model.waiting.length;
  const ledgerChange = (change: (ledger: HomeCaptureLedger) => void) =>
    updateHomeLedger(sessionView.ownerKey, sessionView.sessionId, change).catch(() => toast.show(t('common.error')));
  const retryUploads = () => void scheduleHomeUpload(sessionView.ownerKey, sessionView.sessionId, { force: true });

  /** P3-5a: "Yeni ev olarak kaydet" (a resumed session whose home was deleted); only this tap lets the queue create a new home. */
  async function saveAsNewHome() {
    if (newHomeBusy) return;
    setNewHomeBusy(true);
    try {
      await saveResumedAsNewHome(sessionView.ownerKey, sessionView.sessionId);
    } catch {
      toast.show(t('common.error'));
    } finally {
      setNewHomeBusy(false);
    }
  }
  function finish() {
    if (finishing) return;
    setFinishing(true);
    // The edit is queued in the uploader, which outlives this screen, so leaving does not wait for the pass.
    void ledgerChange((ledger) => {
      ledger.reviewed = true;
    });
    router.replace('/rooms');
  }
  async function confirmAction() {
    if (!confirm || confirmBusy) return;
    const { kind, room } = confirm;
    setConfirmBusy(true);
    try {
      if (kind === 'delete') {
        if (!room.roomId) return;
        await deleteRoom(room.roomId);
        await ledgerChange((ledger) => {
          const entry = ledger.rooms[room.index];
          if (entry) entry.state = 'deleted';
        });
        if (homeId) await queryClient.invalidateQueries({ queryKey: homeKey(homeId) });
        setEditing(null);
        announce(t('capture.home.review.deleted', { name: room.name }));
      } else {
        await ledgerChange((ledger) => {
          const entry = ledger.rooms[room.index];
          if (entry) entry.dismissed = true;
        });
        announce(t('capture.home.review.dismissed', { name: room.name }));
      }
      setConfirm(null);
    } catch {
      toast.show(t('common.error'));
    } finally {
      setConfirmBusy(false);
    }
  }

  const summary = [
    home.data?.name ?? sessionView.ledger.homeName,
    t('capture.home.review.summaryRooms', { count: roomCount }),
    ...(model.levels.length ? [t('capture.home.review.summaryLevels', { count: model.levels.length })] : []),
  ].filter(Boolean).join(' · ');
  const levelChoices = model.levels.map((level) => ({ id: level.id, name: level.name }));
  return (
    <Screen scroll>
      <AppBar title={t('capture.home.review.title')} back safeArea={false} />
      <View style={{ gap: spacing[4] }}>
        <Text testID="home-review-summary" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{summary}</Text>
        {model.homeGone && (
          <Card testID="home-review-home-gone" style={{ gap: spacing[3] }}>
            <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>
              {t('capture.home.review.homeGone.question')}
            </Text>
            <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.home.review.homeGone.body')}</Text>
            <Button testID="home-review-home-gone-new" loading={newHomeBusy} onPress={() => { void saveAsNewHome(); }}>
              {t('capture.home.review.homeGone.saveNew')}
            </Button>
            <Button testID="home-review-home-gone-cancel" variant="secondary" disabled={newHomeBusy} onPress={() => router.replace('/rooms')}>
              {t('capture.home.review.homeGone.cancel')}
            </Button>
          </Card>
        )}
        {/* Ledgers of older builds have no base level: their rooms were added to the home's lowest level. */}
        {sessionView.ledger.resume && !sessionView.ledger.resume.group && sessionView.ledger.resume.baseElevation === undefined && !model.homeGone && roomCount > 0 && (
          <Text testID="home-review-level-unknown" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.home.review.levelUnknown')}</Text>
        )}
        {model.interrupted && (
          <Card testID="home-review-interrupted">
            <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {t('capture.home.review.interrupted', { count: model.savedRooms })}
            </Text>
          </Card>
        )}
        <PauseCard
          paused={sessionView.paused}
          pausedLimit={sessionView.pausedLimit ?? null}
          retrying={sessionView.retrying}
          localError={!!sessionView.localError}
          consentAccepted={consentAccepted}
          onConsent={setConsentAccepted}
          onRetry={retryUploads}
          onContinue={() => {
            void ledgerChange((ledger) => {
              ledger.consentVersion = CAPTURE_CONSENT_TEXT_VERSION;
              ledger.consentAcceptedAt = new Date().toISOString();
              ledger.consentRecorded = false;
            });
          }}
        />
        {model.layoutError && (
          <Card testID="home-review-layout-error" style={{ gap: spacing[3] }}>
            <Text accessibilityRole="alert" maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {t(model.layoutError === 'HOME_LIMIT' ? 'capture.home.review.layoutLimit' : 'capture.home.review.layoutError')}
            </Text>
            <Button testID="home-review-layout-retry" size="sm" variant="secondary" onPress={() => {
              void ledgerChange((ledger) => {
                ledger.layout.errorRevision = null;
                delete ledger.layout.error;
                ledger.layout.dirty = true;
              });
            }}>
              {t('capture.home.review.retry')}
            </Button>
          </Card>
        )}
        {!model.unlocked && roomCount > 0 && (
          <Text testID="home-review-locked" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
            {t('capture.home.review.locked')}
          </Text>
        )}
        {model.levels.map((level) => (
          <LevelSection
            key={level.id}
            level={level}
            unlocked={model.unlocked && !!homeId}
            editingLevel={editingLevel === level.id}
            onEditLevel={(open) => setEditingLevel(open ? level.id : null)}
            onRenameLevel={async (name) => {
              if (!homeId) return;
              try {
                await renameHomeLevel(homeId, level.id, name);
                setEditingLevel(null);
                announce(t('capture.home.review.saved', { name }));
              } catch {
                toast.show(t('common.error'));
              }
            }}
          >
            {level.rooms.map((room) => (
              <RoomRow
                key={room.index}
                room={room}
                unlocked={model.unlocked && !!homeId}
                editing={editing === room.index}
                levels={levelChoices}
                onEdit={(open) => setEditing(open ? room.index : null)}
                onRetry={room.canRetry ? () => {
                  void ledgerChange((ledger) => {
                    const entry = ledger.rooms[room.index];
                    if (entry) { delete entry.removeFailed; entry.deleteAttempts = 0; }
                  });
                } : undefined}
                onSave={async (patch) => {
                  if (!homeId || !room.spaceId || !room.roomId) return;
                  try {
                    if (patch.name !== undefined) await renameHomeRoom(homeId, room.roomId, patch.name);
                    // P3-2f6d: storage ↔ other share their space values; only the ledger keeps the choice.
                    const sendChip = patch.chip !== undefined && !sameChipSpace(patch.chip, room.chip);
                    if (sendChip || patch.levelId !== undefined) {
                      await updateHomeSpace(homeId, room.spaceId, {
                        ...(sendChip && patch.chip !== undefined ? chipSpace(patch.chip) : {}),
                        ...(patch.levelId !== undefined ? { levelId: patch.levelId } : {}),
                      });
                    }
                    if (patch.chip !== undefined) {
                      const chip = patch.chip;
                      // Not `ledgerChange`: a failed write must reach the catch (no "saved", the editor stays open).
                      await updateHomeLedger(sessionView.ownerKey, sessionView.sessionId, (ledger) => {
                        const entry = ledger.rooms[room.index];
                        if (entry) entry.chip = chip;
                      });
                    }
                    setEditing(null);
                    announce(t('capture.home.review.saved', { name: patch.name ?? room.name }));
                  } catch {
                    toast.show(t('common.error'));
                  }
                }}
                onDelete={() => setConfirm({ kind: 'delete', room })}
                onOpenings={room.roomId ? () => setOpeningsRoom(room) : undefined}
              />
            ))}
          </LevelSection>
        ))}
        {model.waiting.length > 0 && (
          <View testID="home-review-waiting" style={{ gap: spacing[2] }}>
            <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>
              {t('capture.home.review.pendingGroup')}
            </Text>
            {model.waiting.map((room) => (
              <RoomRow
                key={room.index}
                room={room}
                unlocked={false}
                editing={false}
                levels={[]}
                onEdit={() => {}}
                onRetry={room.canRetry ? () => {
                  void ledgerChange((ledger) => {
                    const entry = ledger.rooms[room.index];
                    if (entry?.state === 'failed') {
                      entry.state = 'pending';
                      delete entry.error;
                    }
                  });
                } : undefined}
                onDismiss={room.canDismiss ? () => setConfirm({ kind: 'dismiss', room }) : undefined}
                onLeaveOut={room.openingConflictReasons.length ? (indices) => {
                  // E22c: the user decided which scanned openings to leave out; the room is rebuilt from the scan and retried.
                  void ledgerChange((ledger) => {
                    const entry = ledger.rooms[room.index];
                    if (entry?.state !== 'failed') return;
                    entry.excludedOpenings = [...new Set([...(entry.excludedOpenings ?? []), ...indices])].sort((a, b) => a - b);
                    delete entry.openingConflicts;
                    delete entry.openingConflictsAll;
                    delete entry.openingConflictReasons;
                    entry.state = 'pending';
                    delete entry.error;
                  });
                } : undefined}
              />
            ))}
          </View>
        )}
        <Text testID="home-review-doors" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
          {t('capture.home.review.doorLinks', { count: model.doorLinks })}
        </Text>
        <Text testID="home-review-doors-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
          {t('capture.home.review.doorLinksNote')}
        </Text>
        <Button testID="home-review-done" loading={finishing} onPress={finish}>
          {t('capture.home.review.done')}
        </Button>
        {model.pendingRooms > 0 && (
          <Text testID="home-review-waiting-note" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
            {t('capture.home.review.waitingNote')}
          </Text>
        )}
      </View>
      {openingsRoom?.roomId && homeId && (() => {
        // Linked openings are known only with the home loaded and the room's space: until then the sheet is read-only.
        const linksKnown = !!home.data && !!openingsRoom.spaceId;
        return <HomeRoomOpenings homeId={homeId} roomId={openingsRoom.roomId} roomName={openingsRoom.name} home={home.data} spaceId={openingsRoom.spaceId} placedSpaceIds={placedSpaceIds(sessionView, home.data)}
          connectedIds={connectedOpeningIds(home.data, openingsRoom.spaceId)} disabled={!model.unlocked || !linksKnown}
          lockedNote={t(!linksKnown ? 'capture.home.review.openingsReadOnly' : 'capture.home.review.locked')}
          onClose={() => setOpeningsRoom(null)} />;
      })()}
      <Modal visible={!!confirm} transparent animationType="fade" onRequestClose={() => { if (!confirmBusy) setConfirm(null); }}>
        <View accessibilityViewIsModal style={{ flex: 1, justifyContent: 'center', padding: spacing.gutter, backgroundColor: '#0008' }}>
          <Card style={{ gap: spacing[4] }}>
            <Text testID="home-review-confirm-text" maxFontSizeMultiplier={MAX_FONT_SCALE}>
              {confirm ? t(confirm.kind === 'delete' ? 'capture.home.review.deleteConfirm' : 'capture.home.review.dismissConfirm', { name: confirm.room.name }) : ''}
            </Text>
            <Button testID="home-review-confirm" variant="danger" loading={confirmBusy} onPress={() => { void confirmAction(); }}>
              {t(confirm?.kind === 'dismiss' ? 'capture.home.review.dismiss' : 'capture.home.review.delete')}
            </Button>
            <Button testID="home-review-confirm-cancel" variant="secondary" disabled={confirmBusy} onPress={() => setConfirm(null)}>
              {t('common.cancel')}
            </Button>
          </Card>
        </View>
      </Modal>
    </Screen>
  );
}

/** Announces the totals once the queue drains ("Tüm odalar kaydedildi" / "N oda kaydedilemedi"). */
function useDrainAnnouncement(model: ReviewModel | null) {
  const { t } = useTranslation();
  const pending = useRef<number | null>(null);
  const pendingRooms = model?.pendingRooms ?? null;
  const failedRooms = model?.failedRooms ?? 0;
  useEffect(() => {
    const before = pending.current;
    pending.current = pendingRooms;
    if (before === null || pendingRooms === null || before === 0 || pendingRooms !== 0) return;
    announce(failedRooms ? t('capture.home.review.drainedFailed', { count: failedRooms }) : t('capture.home.review.drained'));
  }, [pendingRooms, failedRooms, t]);
}

function PauseCard({ paused, pausedLimit, retrying, localError, consentAccepted, onConsent, onContinue, onRetry }: {
  paused: string | null;
  pausedLimit: number | null;
  retrying: boolean;
  localError: boolean;
  consentAccepted: boolean;
  onConsent: (value: boolean) => void;
  onContinue: () => void;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  const [details, setDetails] = useState(false);
  if (!paused && !retrying && !localError) return null;
  const message = paused ? t(`capture.home.review.paused.${paused}`, { limit: pausedLimit ?? 30 }) : localError ? t('capture.home.review.localError') : t('capture.home.review.retrying');
  return (
    <Card testID="home-review-paused" style={{ gap: spacing[3] }}>
      <Text accessibilityRole="alert" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE}>{message}</Text>
      {(paused === 'quota' || paused === 'capture') && (
        <Button testID="home-review-upgrade" onPress={() => router.push(`/plans?reason=${paused}`)}>
          {t('capture.home.review.upgrade')}
        </Button>
      )}
      {(paused === 'limit' || paused === 'rooms' || (!paused && localError)) && (
        <Button testID="home-review-paused-retry" size="sm" variant="secondary" onPress={onRetry}>
          {t('capture.home.review.retry')}
        </Button>
      )}
      {(paused === 'consent' || paused === 'outdated') && (
        <>
          <Button testID="home-review-consent-details" size="sm" variant="ghost" accessibilityState={{ expanded: details }} onPress={() => setDetails((value) => !value)}>
            {t('capture.home.review.details')}
          </Button>
          {details && <Text testID="home-review-consent-body" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.consentBody')}</Text>}
          <Checkbox testID="home-review-consent" checked={consentAccepted} onChange={onConsent} label={t('capture.accept')} />
          <Button testID="home-review-consent-continue" disabled={!consentAccepted} onPress={onContinue}>
            {t('capture.home.review.consentContinue')}
          </Button>
        </>
      )}
    </Card>
  );
}

function LevelSection({ level, unlocked, editingLevel, onEditLevel, onRenameLevel, children }: {
  level: ReviewLevel;
  unlocked: boolean;
  editingLevel: boolean;
  onEditLevel: (open: boolean) => void;
  onRenameLevel: (name: string) => Promise<void>;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(level.name);
  const [busy, setBusy] = useState(false);
  return (
    <View testID={`home-review-level-${level.id}`} style={{ gap: spacing[2] }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing[2] }}>
        <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ flexShrink: 1, fontWeight: typography.weights.semibold }}>
          {level.name}
        </Text>
        {unlocked && !editingLevel && (
          <Button testID={`home-review-level-rename-${level.id}`} size="sm" variant="ghost"
            accessibilityLabel={`${t('capture.home.review.levelRename')}: ${level.name}`}
            onPress={() => { setName(level.name); onEditLevel(true); }}>
            {t('capture.home.review.levelRename')}
          </Button>
        )}
      </View>
      {unlocked && editingLevel && (
        <Card style={{ gap: spacing[2] }}>
          <Field testID={`home-review-level-name-${level.id}`} label={t('capture.home.review.levelNameLabel')} value={name} maxLength={80} onChangeText={setName} />
          <View style={{ flexDirection: 'row', gap: spacing[2], flexWrap: 'wrap' }}>
            <Button testID={`home-review-level-save-${level.id}`} size="sm" loading={busy} disabled={!name.trim() || name.trim() === level.name}
              onPress={() => {
                setBusy(true);
                void onRenameLevel(name.trim()).finally(() => setBusy(false));
              }}>
              {t('capture.home.review.save')}
            </Button>
            <Button testID={`home-review-level-cancel-${level.id}`} size="sm" variant="ghost" onPress={() => onEditLevel(false)}>
              {t('capture.home.review.cancel')}
            </Button>
          </View>
        </Card>
      )}
      {children}
    </View>
  );
}

interface RoomPatch { name?: string; chip?: HomeCaptureChip; levelId?: string }
function RoomRow({ room, unlocked, editing, levels, onEdit, onSave, onDelete, onRetry, onDismiss, onOpenings, onLeaveOut }: {
  room: ReviewRoom;
  unlocked: boolean;
  editing: boolean;
  levels: { id: string; name: string }[];
  onEdit: (open: boolean) => void;
  onSave?: (patch: RoomPatch) => Promise<void>;
  onDelete?: () => void;
  onRetry?: () => void;
  onDismiss?: () => void;
  /** E22c: leaves the chosen conflicting scanned openings out and retries the room. */
  onLeaveOut?: (indices: number[]) => void;
  /** Opens the room's "Açıklıklar" sheet (P3-2f §5.4). */
  onOpenings?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [name, setName] = useState(room.name);
  const [chip, setChip] = useState<HomeCaptureChip | null>(room.chip);
  const [levelId, setLevelId] = useState(room.levelId);
  const [saving, setSaving] = useState(false);
  const [leaveOut, setLeaveOut] = useState<number[]>([]);
  const chipLabel = room.chip ? t(`capture.home.chips.${room.chip}`) : null;
  const stateLabel = t(`capture.home.review.state.${room.state}`);
  // P3-5a: a resumed room is saved unplaced on purpose: its own wording instead of "Yerleşim bulunamadı".
  const badgeKey = (badge: ReviewRoom['badges'][number]) => badge === 'unplaced' && room.resumed ? 'unplacedResumed' : badge;
  const badgeLabels = room.badges.map((badge) => t(`capture.home.review.badges.${badgeKey(badge)}`, badge === 'openingsDropped' ? { count: room.openingsDropped } : undefined));
  const badgeHints = room.badges.map((badge) => t(`capture.home.review.badgeHints.${badge === 'openingsDropped' ? droppedHintKey(room.openingsDroppedItems) : badgeKey(badge)}`));
  const area = room.area !== null ? t('capture.home.review.area', { area: room.area.toLocaleString() }) : null;
  const failedHint = room.state === 'failed'
    ? room.error === 'TOO_COMPLEX' || room.error === 'PAYLOAD_TOO_LARGE' ? t('capture.home.review.failedHint')
      : room.error === 'CAPTURE_KEY_CONFLICT' ? t('capture.home.review.conflictHint')
        : room.error === 'OPENING_CONFLICT' ? t('capture.home.review.openingConflictHint')
          : room.error === 'HOME_NOT_FOUND' ? t('capture.home.review.homeGone.roomHint') : null
    : null;
  // M9-2: marks of the person that could not be saved with the room (the build fallback), from the ledger note.
  const marksDropped = room.marksDropped > 0 ? t('capture.home.review.marksDropped', { count: room.marksDropped }) : null;
  const neighbourDoors = room.neighbourDoors > 0 ? t('capture.home.review.neighbourDoors') : null;
  // P3-2h §3: linked doors measured at two widths (a hint; never blocks).
  const widthMismatches = room.widthMismatches > 0 ? t('capture.home.review.widthMismatches', { count: room.widthMismatches }) : null;
  const summary = [room.name, chipLabel, area, stateLabel, ...badgeLabels, ...badgeHints, marksDropped, neighbourDoors, widthMismatches, failedHint].filter(Boolean).join(', ');
  function open() {
    setName(room.name);
    setChip(room.chip);
    setLevelId(room.levelId);
    onEdit(true);
  }
  return (
    <Card testID={`home-review-room-${room.index}`} style={{ gap: spacing[2] }}>
      <View accessible accessibilityLabel={summary} style={{ gap: spacing[1] }}>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{room.name}</Text>
        <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
          {[chipLabel, area].filter(Boolean).join(' · ')}
        </Text>
        <Text testID={`home-review-state-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
          style={{ color: room.state === 'failed' ? colors.danger : room.state === 'saved' ? colors.success : colors.ink[700] }}>
          {stateLabel}
        </Text>
        {room.badges.map((badge, i) => (
          <View key={badge} style={{ gap: 2 }}>
            <Text testID={`home-review-badge-${room.index}-${badge}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
              style={{ alignSelf: 'flex-start', paddingHorizontal: spacing[2], paddingVertical: 2, borderRadius: 999, backgroundColor: colors.ink[100], color: colors.ink[900], fontSize: typography.sizes[13] }}>
              {badgeLabels[i]}
            </Text>
            <Text testID={`home-review-badge-hint-${room.index}-${badge}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
              {badgeHints[i]}
            </Text>
          </View>
        ))}
        {marksDropped && <Text testID={`home-review-marks-dropped-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{marksDropped}</Text>}
        {neighbourDoors && <Text testID={`home-review-neighbour-doors-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{neighbourDoors}</Text>}
        {widthMismatches && <Text testID={`home-review-width-mismatches-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{widthMismatches}</Text>}
        {failedHint && <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{failedHint}</Text>}
      </View>
      {/* P3-2f7d (F14): outside the grouped summary, so VoiceOver reaches the toggle and the rows. */}
      {room.badges.includes('openingsDropped') && <DroppedDetails room={room} />}
      {room.state === 'failed' && onLeaveOut && room.openingConflictReasons.length > 0 && (
        <View testID={`home-review-conflicts-${room.index}`} style={{ gap: spacing[1] }}>
          <Text testID={`home-review-conflict-reasons-${room.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}>
            {room.openingConflictReasons.map((reason) => t(`capture.openings.reasons.${reason}`)).join(' ')}
          </Text>
          {room.openingConflicts.length > 0 && (
            <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>
              {room.openingConflictsAll ? t('capture.home.review.conflictAllOpenings') : t('capture.home.review.conflictOpenings')}
            </Text>
          )}
          {room.openingConflicts.map((conflict) => (
            <Checkbox key={conflict.index} testID={`home-review-conflict-${room.index}-${conflict.index}`}
              checked={leaveOut.includes(conflict.index)}
              onChange={(next) => setLeaveOut((current) => next ? [...current, conflict.index] : current.filter((index) => index !== conflict.index))}
              label={t('capture.home.review.conflictLeaveOut', { type: t(`configurator.${conflict.type}`), width: formatLength(conflict.width, i18n.language), height: formatLength(conflict.height, i18n.language) })} />
          ))}
          <Button testID={`home-review-conflict-apply-${room.index}`} size="sm" variant="secondary" disabled={leaveOut.length === 0}
            accessibilityLabel={`${t('capture.home.review.conflictApply')}: ${room.name}`} onPress={() => onLeaveOut(leaveOut)}>
            {t('capture.home.review.conflictApply')}
          </Button>
          {room.openingConflictsAll && (
            // Nothing could be named: the user may send the room as it is (it fails again with the same reason if nothing changed).
            <Button testID={`home-review-conflict-anyway-${room.index}`} size="sm" variant="ghost"
              accessibilityLabel={`${t('capture.home.review.conflictTryAnyway')}: ${room.name}`} onPress={() => onLeaveOut([])}>
              {t('capture.home.review.conflictTryAnyway')}
            </Button>
          )}
        </View>
      )}
      {room.state === 'failed' && (onRetry || onDismiss) && (
        <View style={{ flexDirection: 'row', gap: spacing[2], flexWrap: 'wrap' }}>
          {onRetry && (
            <Button testID={`home-review-retry-${room.index}`} size="sm" variant="secondary" accessibilityLabel={`${t('capture.home.review.retry')}: ${room.name}`} onPress={onRetry}>
              {t('capture.home.review.retry')}
            </Button>
          )}
          {onDismiss && (
            <Button testID={`home-review-dismiss-${room.index}`} size="sm" variant="ghost" accessibilityLabel={`${t('capture.home.review.dismiss')}: ${room.name}`} onPress={onDismiss}>
              {t('capture.home.review.dismiss')}
            </Button>
          )}
        </View>
      )}
      {unlocked && room.state === 'saved' && !editing && onSave && (
        <Button testID={`home-review-edit-${room.index}`} size="sm" variant="secondary"
          accessibilityLabel={t('capture.home.review.editRoom', { name: room.name })} onPress={open}>
          {t('capture.home.review.edit')}
        </Button>
      )}
      {unlocked && room.state === 'saved' && onOpenings && (
        <>
          <Button testID={`home-review-openings-${room.index}`} size="sm" variant="secondary"
            accessibilityLabel={[t('capture.home.review.openings', { count: room.openings }), room.name,
              ...(room.openingsToCheck ? [t('capture.home.review.openingsToCheck', { count: room.openingsToCheck })] : [])].join(', ')}
            onPress={onOpenings}>
            {t('capture.home.review.openings', { count: room.openings })}
          </Button>
          {room.openingsToCheck > 0 && (
            // The button's label already speaks it.
            <Text testID={`home-review-openings-check-${room.index}`} accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
              maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>
              {t('capture.home.review.openingsToCheck', { count: room.openingsToCheck })}
            </Text>
          )}
        </>
      )}
      {unlocked && editing && onSave && (
        <View testID={`home-review-editor-${room.index}`} style={{ gap: spacing[3] }}>
          <Field testID={`home-review-name-${room.index}`} label={t('capture.home.review.renameLabel')} value={name} maxLength={80} onChangeText={setName} />
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.home.review.chipLabel')}</Text>
          <ChipRow>
            {HOME_CAPTURE_CHIPS.map((option) => (
              <Chip key={option} testID={`home-review-chip-${room.index}-${option}`} active={chip === option} onPress={() => setChip(option)}>
                {t(`capture.home.chips.${option}`)}
              </Chip>
            ))}
          </ChipRow>
          {levels.length > 1 && (
            <>
              <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('capture.home.review.levelLabel')}</Text>
              <ChipRow>
                {levels.map((level) => (
                  <Chip key={level.id} testID={`home-review-level-choice-${room.index}-${level.id}`} active={levelId === level.id} onPress={() => setLevelId(level.id)}>
                    {level.name}
                  </Chip>
                ))}
              </ChipRow>
            </>
          )}
          <View style={{ flexDirection: 'row', gap: spacing[2], flexWrap: 'wrap' }}>
            <Button testID={`home-review-save-${room.index}`} size="sm" loading={saving} disabled={!name.trim()}
              onPress={() => {
                const patch: RoomPatch = {
                  ...(name.trim() !== room.name ? { name: name.trim() } : {}),
                  ...(chip && chip !== room.chip ? { chip } : {}),
                  ...(levelId && levelId !== room.levelId ? { levelId } : {}),
                };
                if (!Object.keys(patch).length) { onEdit(false); return; }
                setSaving(true);
                void onSave(patch).finally(() => setSaving(false));
              }}>
              {t('capture.home.review.save')}
            </Button>
            <Button testID={`home-review-cancel-${room.index}`} size="sm" variant="ghost" disabled={saving} onPress={() => onEdit(false)}>
              {t('capture.home.review.cancel')}
            </Button>
          </View>
          {onDelete && (
            <Button testID={`home-review-delete-${room.index}`} size="sm" variant="danger" disabled={saving} onPress={onDelete}>
              {t('capture.home.review.delete')}
            </Button>
          )}
        </View>
      )}
    </Card>
  );
}
