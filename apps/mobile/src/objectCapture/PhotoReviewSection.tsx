import { CAPTURE_PHOTO_SLOT_CHOICES, CAPTURE_PHOTO_SLOTS, offeredPhotoSlots, type CapturePhotoSlot } from '@keyif/scene-schema';
import { Image } from 'expo-image';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { colors, spacing, typography } from '../theme';
import { Button, Card, Chip } from '../ui';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { PHOTO_MODEL_LATER_SENTENCES_RELEASED } from './unreadSentences';
import { PhotoCredits } from './PhotoCredits';
import type { PhotoModelEngine, StartPrice } from './photoModel.api';
import {
  isLibraryIndex, PHOTO_UPLOAD_MAX, PHOTO_UPLOAD_MIN, photoUploadState, SET_UPLOAD_RULES, type PhotoChoice, type PhotoStill, type PhotoUploadRules, type PhotoUploadState,
} from './photoSlots';

/** The grid's thumbnail side (expo-image at a fixed small size, §14 item 8). */
export const REVIEW_THUMB_PX = 96;

/**
 * The thumbnail's rotation: `turns` are counter-clockwise quarter turns (native `productCaptureUprightTurns`) and a React
 * Native `rotate` is clockwise for positive degrees, so the sign flips. Not yet checked on a device (§13).
 */
export const thumbRotation = (turns: number): string => `${turns === 0 ? 0 : -90 * turns}deg`;

/** The missing required groups as one text: each group's views joined by " / ", the groups by ", ". */
export function missingSlotsText(missing: readonly (readonly CapturePhotoSlot[])[], label: (slot: CapturePhotoSlot) => string): string {
  return missing.map((group) => offeredPhotoSlots(group).map(label).join(' / ')).join(', ');
}

/**
 * Why "Yükle" is disabled, one line (null when it is enabled): fewer than 3 selected, more than 12, a selected photo
 * without a known view (cannot happen through the chips; a guard), then the missing required views.
 */
export function uploadBlockedReason(choices: readonly PhotoChoice[], state: PhotoUploadState, label: (slot: CapturePhotoSlot) => string,
  t: (key: string, options?: Record<string, unknown>) => string, rules: PhotoUploadRules = SET_UPLOAD_RULES): string | null {
  if (state.canUpload) return null;
  // OC-28 §8.3: an append (min 1, max 12 - stored) has no "at least 3" line; nothing chosen yet needs no line.
  if (state.count < rules.min) return rules.min === PHOTO_UPLOAD_MIN ? t('objectCapture.review.needMore') : null;
  if (state.count > rules.max) return rules.max === PHOTO_UPLOAD_MAX ? t('objectCapture.review.tooMany') : t('objectCapture.libraryOnly.appendMax', { count: rules.max });
  if (choices.some((choice) => choice.slot !== null && !(CAPTURE_PHOTO_SLOTS as readonly string[]).includes(choice.slot))) return t('objectCapture.review.needSlot');
  if (state.missing.length > 0) return t('objectCapture.photoModel.slots.reason.missing', { slots: missingSlotsText(state.missing, label) });
  return null;
}

/**
 * OC-15 P2 §5.3-5.5 with §14 B1: the review grid. One tile per still (thumbnail turned upright), its slot chips (the
 * approved `captureAdvice.slot.*`) and "Kullanma"; a tile is selected exactly when it has a slot. The count ("N / 12"),
 * the reason "Yükle" is disabled,
 * "Yükle" (3-12 selected, every required group there), what "Yükle" sends (R8) and "Bir fotoğraf daha çek" (the append).
 * Nothing leaves the phone before "Yükle". OC-17 B3 (spec §9): with `engine` (the product offers more than one) the
 * engine chips ("Model türü", each with its hint) stand above "Yükle"; the selected one is what the start asks for.
 * OC-28: with `onLibrary` "Galeriden ekle" stands under the append with its note; a library photo's tile (index
 * `LIBRARY_INDEX_BASE` and up) has its caption and starts without a view, like any other tile. OC-28 §13: with `onCamera`
 * "Fotoğraf çek" (a plain camera still) stands next to it with its note; such a tile (target `camera`) has its own caption.
 * OC-36: "Yükle" also starts the model, so its price and the balance (`price`) stand above it. With a balance that is too low
 * it still uploads (the photos are kept); only the start waits.
 */
export function PhotoReviewSection({ stills, choices, busy, onChoose, onUpload, onMore, onLibrary, onCamera, engine, price = null, onRefreshCredits, rules = SET_UPLOAD_RULES, setMode }: {
  stills: readonly PhotoStill[]; choices: readonly PhotoChoice[]; busy: boolean;
  onChoose: (index: number, slot: CapturePhotoSlot | null) => void; onUpload: () => void; onMore?: () => void; onLibrary?: () => void;
  /** OC-28 §13: "Fotoğraf çek", a plain camera still kept as a library photo (held sentences). */
  onCamera?: () => void;
  engine?: { engines: readonly PhotoModelEngine[]; chosen: PhotoModelEngine; onChoose: (engine: PhotoModelEngine) => void };
  /** OC-36: what the start after "Yükle" costs; null when the API sent no credits. */
  price?: StartPrice | null;
  /** Reads the balance again (shown while it is too low). */
  onRefreshCredits?: () => void;
  /** OC-28 §8.3: the upload's rules (default: a new or replacing set). */
  rules?: PhotoUploadRules;
  /** OC-28 §8.3: a library-only grid over a product's set: the set line and the append / replace switch (held sentences). */
  setMode?: { stored: number; append: boolean; canAppend: boolean; onAppend: (append: boolean) => void; blocked?: boolean };
}) {
  const { t } = useTranslation();
  const state = photoUploadState(choices, rules);
  const slotLabel = (slot: CapturePhotoSlot) => t(`captureAdvice.slot.${slot}`);
  const slotOf = (index: number) => choices.find((choice) => choice.index === index)?.slot ?? null;
  const reason = uploadBlockedReason(choices, state, slotLabel, t, rules);
  return <Card testID="photo-review" style={{ gap: spacing[3] }}>
    <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.review.title')}</Text>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.review.intro')}</Text>
    {setMode && <View testID="photo-set-mode" style={{ gap: spacing[2] }}>
      <Text testID="photo-set-stored" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.libraryOnly.hasSet', { count: setMode.stored })}</Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
        <Chip testID="photo-set-append" active={setMode.append} disabled={busy || !setMode.canAppend} onPress={() => setMode.onAppend(true)}>{t('objectCapture.libraryOnly.append')}</Chip>
        <Chip testID="photo-set-replace" active={!setMode.append} disabled={busy} onPress={() => setMode.onAppend(false)}>{t('objectCapture.libraryOnly.replace')}</Chip>
      </View>
      {(setMode.blocked ?? !setMode.canAppend) && <Text testID="photo-set-append-blocked" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.libraryOnly.appendBlocked')}</Text>}
    </View>}
    {stills.map((still) => {
      const slot = slotOf(still.index);
      return <View key={still.index} testID={`photo-tile-${still.index}`} style={{ gap: spacing[2] }}>
        <View style={{ width: REVIEW_THUMB_PX, height: REVIEW_THUMB_PX, overflow: 'hidden', borderRadius: 8 }}>
          <Image testID={`photo-thumb-${still.index}`} source={{ uri: still.uri }} cachePolicy="memory" contentFit="cover" accessible={false}
            accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
            style={{ width: REVIEW_THUMB_PX, height: REVIEW_THUMB_PX, transform: [{ rotate: thumbRotation(still.turns) }] }} />
        </View>
        {isLibraryIndex(still.index) && (still.target === 'camera'
          ? <Text testID={`photo-camera-tile-${still.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.ink[700] }}>{t('objectCapture.cameraStills.tile')}</Text>
          : <Text testID={`photo-library-tile-${still.index}`} maxFontSizeMultiplier={MAX_FONT_SCALE}
            style={{ color: colors.ink[700] }}>{t('objectCapture.library.tile')}</Text>)}
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[2] }}>
          {CAPTURE_PHOTO_SLOT_CHOICES.map((option) => <Chip key={option} testID={`photo-slot-${still.index}-${option}`} active={slot === option} disabled={busy}
            onPress={() => onChoose(still.index, option)}>{slotLabel(option)}</Chip>)}
          <Chip testID={`photo-slot-${still.index}-none`} active={slot === null} disabled={busy} onPress={() => onChoose(still.index, null)}>{t('objectCapture.review.unused')}</Chip>
        </View>
      </View>;
    })}
    <Text testID="photo-review-count" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('objectCapture.review.count', { count: state.count })}</Text>
    {reason && <Text testID="photo-review-reason" accessibilityLiveRegion="polite" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.danger }}>{reason}</Text>}
    {engine && <View testID="photo-engine" style={{ gap: spacing[2] }}>
      <Text accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ fontWeight: typography.weights.semibold }}>{t('objectCapture.photoModel.engine.title')}</Text>
      {engine.engines.map((option) => {
        const key = option === 'DETAILED' ? 'detailed' : 'fast';
        return <View key={option} style={{ gap: spacing[1] }}>
          <View style={{ flexDirection: 'row' }}>
            <Chip testID={`photo-engine-${option}`} active={engine.chosen === option} disabled={busy}
              onPress={() => engine.onChoose(option)}>{t(`objectCapture.photoModel.engine.${key}`)}</Chip>
          </View>
          <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t(key === 'detailed' && PHOTO_MODEL_LATER_SENTENCES_RELEASED ? 'objectCapture.photoModel.wait.detailedHint' : `objectCapture.photoModel.engine.${key}Hint`)}</Text>
        </View>;
      })}
    </View>}
    <PhotoCredits testID="photo-credits" price={price} busy={busy} onRefresh={onRefreshCredits} />
    <Button testID="photo-review-upload" accessibilityLabel={t('objectCapture.review.upload')} loading={busy} disabled={!state.canUpload || busy}
      onPress={onUpload}>{t('objectCapture.review.upload')}</Button>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.review.sendNote')}</Text>
    {onMore && <Button testID="photo-review-more" variant="secondary" disabled={busy} accessibilityLabel={t('objectCapture.review.more')}
      onPress={onMore}>{t('objectCapture.review.more')}</Button>}
    {onLibrary && <>
      <Button testID="photo-review-library" variant="secondary" disabled={busy} accessibilityLabel={t('objectCapture.library.add')}
        onPress={onLibrary}>{t('objectCapture.library.add')}</Button>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.library.note')}</Text>
    </>}
    {onCamera && <>
      <Button testID="photo-review-camera" variant="secondary" disabled={busy} accessibilityLabel={t('objectCapture.cameraStills.take')}
        onPress={onCamera}>{t('objectCapture.cameraStills.take')}</Button>
      <Text maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{t('objectCapture.cameraStills.note')}</Text>
    </>}
  </Card>;
}
