import { Camera, GeoJSONSource, Layer, Map as NativeMap, type CameraRef } from '@maplibre/maplibre-react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useMapLocations } from '../catalog/queries';
import { MAP_FONT, MAP_STYLE, TURKEY_CENTER, directionsUrl, locationAddress } from '../catalog/map';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Chip, ChipRow, Screen, Spinner } from '../ui';

export default function VendorMap() {
  const params = useLocalSearchParams<{ city?: string; vendor?: string; category?: string; location?: string }>();
  const { t } = useTranslation();
  const [city, setCity] = useState(params.city);
  const [vendor, setVendor] = useState(params.vendor);
  const all = useMapLocations({});
  const markers = useMapLocations({ city, vendor, category: params.category });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const camera = useRef<CameraRef>(null);
  // Camera moves issued before the native map finishes loading are dropped; fit only once it is ready.
  const [mapReady, setMapReady] = useState(false);
  const locations = useMemo(() => markers.data ?? [], [markers.data]);
  const selected = locations.find((item) => item.id === selectedId) ?? locations.find((item) => item.id === params.location) ?? (locations.length === 1 ? locations[0]! : null);
  const cities = useMemo(() => [...new Set((all.data ?? []).map((item) => item.city))].sort(), [all.data]);
  const vendors = useMemo(() => [...new Map((all.data ?? []).map((item) => [item.vendor.slug, item.vendor])).values()].sort((a, b) => a.companyName.localeCompare(b.companyName)), [all.data]);
  useEffect(() => {
    if (!mapReady || !locations.length) return;
    const focused = locations.find((item) => item.id === params.location);
    if (focused || locations.length === 1) {
      const point = focused ?? locations[0]!;
      camera.current?.flyTo({ center: [point.longitude, point.latitude], zoom: 13, duration: 400 });
      return;
    }
    const lngs = locations.map((item) => item.longitude);
    const lats = locations.map((item) => item.latitude);
    camera.current?.fitBounds([Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)], { padding: { top: 60, right: 60, bottom: 180, left: 60 }, duration: 400 });
  }, [mapReady, locations, params.location]);
  const geojson = useMemo(() => ({ type: 'FeatureCollection' as const, features: locations.map((item) => ({ type: 'Feature' as const, id: item.id, geometry: { type: 'Point' as const, coordinates: [item.longitude, item.latitude] }, properties: { locationId: item.id } })) }), [locations]);
  return <Screen padded={false}><AppBar title={t('map.title')} back safeArea={false} />
    <View style={{ gap: spacing[2], paddingVertical: spacing[2] }}>
      <ChipRow><Chip active={!city && !vendor} onPress={() => { setCity(undefined); setVendor(undefined); }}>{t('catalog.all')}</Chip>{cities.map((item) => <Chip key={item} active={city === item} onPress={() => setCity(city === item ? undefined : item)}>{item}</Chip>)}</ChipRow>
      <ChipRow>{vendors.map((item) => <Chip key={item.slug} active={vendor === item.slug} onPress={() => setVendor(vendor === item.slug ? undefined : item.slug)}>{item.companyName}</Chip>)}</ChipRow>
    </View>
    <View testID="vendor-map" style={{ flex: 1 }}>
      <NativeMap mapStyle={MAP_STYLE} style={{ flex: 1 }} onDidFinishLoadingMap={() => setMapReady(true)}>
        <Camera ref={camera} initialViewState={{ center: TURKEY_CENTER, zoom: 5.2 }} />
        <GeoJSONSource id="vendors" data={geojson} cluster clusterRadius={50} onPress={(event) => {
          const feature = event.nativeEvent.features[0];
          if (!feature) return;
          const id = feature.properties?.locationId;
          if (typeof id === 'string') setSelectedId(id);
          else if (feature.geometry.type === 'Point') camera.current?.flyTo({ center: feature.geometry.coordinates as [number, number], zoom: 11, duration: 300 });
        }}>
          <Layer id="clusters" type="circle" filter={['has', 'point_count']} paint={{ 'circle-color': colors.emerald[500], 'circle-radius': 22 }} />
          <Layer id="cluster-count" type="symbol" filter={['has', 'point_count']} layout={{ 'text-field': ['get', 'point_count_abbreviated'], 'text-font': MAP_FONT, 'text-size': 13 }} paint={{ 'text-color': '#ffffff' }} />
          <Layer id="vendor-points" type="circle" filter={['!', ['has', 'point_count']]} paint={{ 'circle-color': colors.emerald[500], 'circle-radius': 11, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 }} />
        </GeoJSONSource>
      </NativeMap>
      {markers.isPending && <View style={{ position: 'absolute', top: spacing[3], alignSelf: 'center', backgroundColor: colors.white, padding: spacing[3] }}><Spinner /></View>}
      {markers.data && !locations.length && <View style={{ position: 'absolute', top: spacing[3], alignSelf: 'center', backgroundColor: colors.white, padding: spacing[3] }}><Text>{t('map.empty')}</Text></View>}
      {selected && <View testID="map-location-card" style={{ position: 'absolute', bottom: spacing[4], left: spacing[4], right: spacing[4], padding: spacing[4], gap: spacing[2], backgroundColor: colors.white, borderRadius: 12 }}>
        <Text style={{ fontWeight: typography.weights.semibold, color: colors.ink[950] }}>{selected.vendor.companyName} — {selected.name}</Text>
        <Text style={{ color: colors.ink[700] }}>{locationAddress(selected)}</Text>
        <View style={{ flexDirection: 'row', gap: spacing[2] }}><Button size="sm" onPress={() => { void Linking.openURL(directionsUrl(selected)); }}>{t('map.directions')}</Button><Button size="sm" variant="secondary" onPress={() => router.push({ pathname: '/vendor/[slug]', params: { slug: selected.vendor.slug } })}>{t('mobile.viewVendor')}</Button></View>
      </View>}
    </View>
  </Screen>;
}
