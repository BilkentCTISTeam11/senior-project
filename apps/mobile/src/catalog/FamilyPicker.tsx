import { Image } from 'expo-image';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, radii, spacing, typography } from '../theme';
import { formatPrice } from './catalog';
import { dimensions } from './detail';
import { familyAxisFlags, familyHeadingKeys, pickerMembers, priceDelta, type FamilyAxis, type FamilyMember } from './family';

/** Photo chips are 56 pt square thumbnails (spec 6.1). */
const PHOTO_SIZE = 56;

interface Props {
  family: { id: string; axis: FamilyAxis; members: readonly FamilyMember[] };
  /** Product id of the selected option. */
  selectedId: string;
  onSelect: (member: FamilyMember) => void;
  /** Marks the group busy while the chosen option's page loads. */
  busy?: boolean;
  testID?: string;
}

/**
 * CV2-05v-4: the colour / material / size options of a product family on the product screen.
 *
 * - The group heading comes from the family's union axis (`Renk`, `Malzeme · Boyut`, else `Seçenekler`).
 * - The chip kind is the API's `chip` field, never the label text: `colour` a dot, `text` a text chip, `photo` the
 *   member's own first photograph. The label is part of every option's accessible name, and the selected option is
 *   marked with a ring AND a check mark, never colour alone.
 * - `radiogroup` of `radio` options, each at least 44 pt. `checked` and `selected` are both set: VoiceOver has no radio trait,
 *   so it speaks `selected`; TalkBack speaks `checked`. Size and price difference are read out with the label.
 */
export function FamilyPicker({ family, selectedId, onSelect, busy, testID = 'family-picker' }: Props) {
  const { t, i18n } = useTranslation();
  const members = pickerMembers(family.members);
  if (members.length < 2) return null;
  const selected = members.find((member) => member.productId === selectedId) ?? members[0]!;
  const heading = familyHeadingKeys(family.axis).map((key) => t(key)).join(' · ');
  return <View testID={testID} style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" style={{ fontWeight: typography.weights.semibold, color: colors.ink[950] }}>{heading}</Text>
    <View testID={`${testID}-group`} accessibilityRole="radiogroup" accessibilityLabel={heading} accessibilityState={{ busy: !!busy }} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', gap: spacing[2] }}>
      {members.map((member) => {
        const checked = member.productId === selected.productId;
        return <FamilyOption key={member.productId} member={member} checked={checked}
          delta={checked ? null : priceDelta(member.price, selected.price)} locale={i18n.language} onSelect={onSelect} />;
      })}
    </View>
  </View>;
}

function FamilyOption({ member, checked, delta, locale, onSelect }: {
  member: FamilyMember; checked: boolean; delta: number | null; locale: string; onSelect: (member: FamilyMember) => void;
}) {
  const { t } = useTranslation();
  const disabled = !member.available;
  const photo = member.chip === 'photo';
  const details = [
    familyAxisFlags(member.axis).size ? dimensions(member, locale) : null,
    delta !== null ? `${delta > 0 ? '+' : '−'}${formatPrice(Math.abs(delta), member.currency, locale)}` : null,
    disabled ? t('catalog.family.unavailableOption') : null,
  ].filter((part): part is string => !!part);
  // One spoken name: label first, then size / price difference / unavailability.
  const accessibilityLabel = [member.label, ...details].join(', ');
  return <Pressable
    testID={`family-option-${member.slug}`}
    accessibilityRole="radio"
    accessibilityLabel={accessibilityLabel}
    accessibilityState={{ checked, selected: checked, disabled }}
    onPress={() => { if (!disabled && !checked) onSelect(member); }}
    style={({ pressed }) => ({
      minHeight: 44, minWidth: 44, maxWidth: '100%', paddingHorizontal: spacing[3], paddingVertical: photo ? spacing[2] : spacing[1],
      flexDirection: photo ? 'column' : 'row', alignItems: 'center', justifyContent: 'center', gap: spacing[2],
      borderWidth: checked ? 2 : 1, margin: checked ? 0 : 1, borderColor: checked ? colors.emerald[500] : colors.ink[500], borderRadius: radii.md,
      backgroundColor: colors.white, opacity: pressed ? 0.7 : 1,
    })}
  >
    {photo && <View accessible={false} testID={`family-photo-${member.slug}`} style={{ width: PHOTO_SIZE, height: PHOTO_SIZE, borderRadius: radii.sm, overflow: 'hidden', backgroundColor: colors.ink[100], opacity: disabled ? 0.5 : 1 }}>
      {!!member.thumbnailUrl && <Image source={{ uri: member.thumbnailUrl }} cachePolicy="memory-disk" recyclingKey={member.productId} contentFit="cover" accessible={false} style={{ width: PHOTO_SIZE, height: PHOTO_SIZE }} />}
    </View>}
    {member.chip === 'colour' && !!member.colourHex && <View accessible={false} testID={`family-dot-${member.slug}`} style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 1, borderColor: colors.ink[500], backgroundColor: member.colourHex, opacity: disabled ? 0.5 : 1 }} />}
    <View accessible={false} style={{ flexShrink: 1, alignItems: photo ? 'center' : 'flex-start' }}>
      <Text accessible={false} style={{ color: colors.ink[950], fontSize: typography.sizes[14], fontWeight: typography.weights.medium, opacity: disabled ? 0.5 : 1, textAlign: photo ? 'center' : 'left' }}>{member.label}</Text>
      {/* Never dimmed, also for an unavailable option: the reason is what the shopper needs. */}
      {details.length > 0 && <Text accessible={false} style={{ color: colors.ink[700], fontSize: typography.sizes[12], textAlign: photo ? 'center' : 'left' }}>{details.join(' · ')}</Text>}
    </View>
    {checked && <View accessible={false} testID={`family-check-${member.slug}`} style={{ position: photo ? 'absolute' : 'relative', top: photo ? 4 : undefined, right: photo ? 4 : undefined, width: 18, height: 18, borderRadius: 9, backgroundColor: colors.emerald[500], alignItems: 'center', justifyContent: 'center' }}>
      <Text accessible={false} maxFontSizeMultiplier={1} style={{ color: colors.white, fontSize: typography.sizes[11], fontWeight: typography.weights.bold }}>✓</Text>
    </View>}
  </Pressable>;
}
