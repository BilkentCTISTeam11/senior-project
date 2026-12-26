import { LocateFixed, MapPin, X } from 'lucide-react-native';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { colors, radii, spacing, typography } from '../theme';
import { Button, IconButton, ListGroup, ListRow } from '../ui';
import { detectCurrentCity, type DetectionResult } from './detectLocation';
import { useAvailableCities } from './location.api';
import { useLocationStore } from './location.store';

type Feedback = Exclude<DetectionResult['status'], 'success'> | null;

const subscribeToHydration = (notify: () => void) => {
  const before = useLocationStore.persist.onHydrate(notify);
  const after = useLocationStore.persist.onFinishHydration(notify);
  return () => {
    before();
    after();
  };
};

export function LocationPicker() {
  const { t } = useTranslation();
  const { city, source, autoAttempted, setLocation, markAutoAttempted, clear } =
    useLocationStore();
  const [open, setOpen] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [feedback, setFeedback] = useState<Feedback>(null);
  const hydrated = useSyncExternalStore(
    subscribeToHydration,
    useLocationStore.persist.hasHydrated,
    () => true,
  );
  const requestId = useRef(0);
  const cities = useAvailableCities();

  const detect = useCallback(
    async (manual: boolean) => {
      const currentRequest = ++requestId.current;
      setFeedback(null);
      setDetecting(true);
      const result = await detectCurrentCity();
      markAutoAttempted();
      if (currentRequest !== requestId.current) return;
      setDetecting(false);
      if (result.status === 'success') {
        setLocation(result.city, result.district, 'auto');
        if (manual) setOpen(false);
      } else {
        setFeedback(result.status);
        if (!manual) setOpen(true);
      }
    },
    [markAutoAttempted, setLocation],
  );

  useEffect(() => {
    if (!hydrated || autoAttempted || source !== null) return;
    const timer = setTimeout(() => void detect(false), 0);
    return () => clearTimeout(timer);
  }, [autoAttempted, detect, hydrated, source]);

  const selectCity = (selectedCity: string) => {
    requestId.current += 1;
    setDetecting(false);
    setFeedback(null);
    setLocation(selectedCity, null, 'manual');
    setOpen(false);
  };

  const selectAllCities = () => {
    requestId.current += 1;
    setDetecting(false);
    setFeedback(null);
    clear();
    // Choosing "all cities" must not be undone by the automatic detection.
    markAutoAttempted();
    setOpen(false);
  };

  return (
    <>
      <Pressable
        testID="location-picker-trigger"
        accessibilityRole="button"
        accessibilityLabel={city ? t('location.selected', { city }) : t('location.choose')}
        accessibilityState={{ expanded: open, busy: detecting }}
        onPress={() => setOpen(true)}
        style={({ pressed }) => ({
          minHeight: 44,
          maxWidth: 180,
          flexShrink: 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: spacing[2],
          paddingHorizontal: spacing[3],
          borderRadius: radii.pill,
          borderWidth: 1,
          borderColor: colors.ink[200],
          backgroundColor: pressed ? colors.ink[100] : colors.ink[50],
        })}
      >
        <MapPin size={16} color={colors.emerald[600]} />
        <Text numberOfLines={1} style={{ flexShrink: 1, color: colors.ink[950], fontSize: typography.sizes[14] }}>
          {detecting ? t('location.detecting') : (city ?? t('location.choose'))}
        </Text>
      </Pressable>

      <Modal visible={open} transparent animationType="slide" onRequestClose={() => setOpen(false)}>
        <View style={{ flex: 1, justifyContent: 'flex-end' }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('common.close')}
            onPress={() => setOpen(false)}
            style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]}
          />
          <View
            testID="location-picker-sheet"
            accessibilityViewIsModal
            style={{
              maxHeight: '80%',
              padding: spacing.gutter,
              paddingBottom: spacing[8],
              gap: spacing[3],
              borderTopLeftRadius: radii.card,
              borderTopRightRadius: radii.card,
              backgroundColor: colors.white,
            }}
          >
            <View style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center' }}>
              <Text
                accessibilityRole="header"
                style={{
                  flex: 1,
                  color: colors.ink[950],
                  fontSize: typography.sizes[20],
                  fontWeight: typography.weights.semibold,
                }}
              >
                {t('location.title')}
              </Text>
              <IconButton
                accessibilityLabel={t('common.close')}
                icon={<X size={20} color={colors.ink[700]} />}
                onPress={() => setOpen(false)}
              />
            </View>

            <Button
              testID="location-detect"
              variant="secondary"
              block
              loading={detecting}
              onPress={() => void detect(true)}
            >
              {t('location.detect')}
            </Button>
            {feedback && (
              <Text
                accessibilityRole="alert"
                style={{ color: colors.danger, fontSize: typography.sizes[13] }}
              >
                {t(`location.${feedback}`)}
              </Text>
            )}
            <Text style={{ color: colors.ink[500], fontSize: typography.sizes[13] }}>
              {t('location.pickCity')}
            </Text>
            <ScrollView keyboardShouldPersistTaps="handled">
              <ListGroup>
                <ListRow
                  title={t('location.allCities')}
                  accessibilityState={{ selected: !city }}
                  icon={<MapPin size={18} color={colors.emerald[600]} />}
                  onPress={selectAllCities}
                />
                {cities.data?.map((availableCity) => (
                  <ListRow
                    key={availableCity}
                    title={availableCity}
                    accessibilityState={{ selected: city === availableCity }}
                    icon={<LocateFixed size={18} color={colors.emerald[600]} />}
                    onPress={() => selectCity(availableCity)}
                  />
                ))}
              </ListGroup>
              {cities.isPending && <Text>{t('common.loading')}</Text>}
              {cities.isError && <Text accessibilityRole="alert">{t('common.error')}</Text>}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}
