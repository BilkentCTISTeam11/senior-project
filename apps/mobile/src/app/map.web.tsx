import { router, useLocalSearchParams } from 'expo-router';
import { LngLatBounds, Map as MapLibreMap, type GeoJSONSource, type MapLayerMouseEvent } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { MAP_FONT, MAP_STYLE, TURKEY_CENTER, directionsUrl, locationAddress } from '../catalog/map';
import { useMapLocations } from '../catalog/queries';
import { colors, spacing, typography } from '../theme';
import { AppBar, Button, Chip, ChipRow, Screen } from '../ui';

export default function VendorMapWeb() {
  const params = useLocalSearchParams<{ city?: string; vendor?: string; category?: string; location?: string }>();
  const { t } = useTranslation();
  const [city, setCity] = useState(params.city);
  const [vendor, setVendor] = useState(params.vendor);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const all = useMapLocations({});
  const markers = useMapLocations({ city, vendor, category: params.category });
  const locations = useMemo(() => markers.data ?? [], [markers.data]);
  const selected = locations.find((item) => item.id === selectedId) ?? locations.find((item) => item.id === params.location) ?? (locations.length === 1 ? locations[0]! : null);
  const cities = useMemo(() => [...new Set((all.data ?? []).map((item) => item.city))].sort(), [all.data]);
  const vendors = useMemo(() => [...new Map((all.data ?? []).map((item) => [item.vendor.slug, item.vendor])).values()].sort((a, b) => a.companyName.localeCompare(b.companyName)), [all.data]);
  const container = useRef<HTMLDivElement>(null);
  const map = useRef<MapLibreMap>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    if (!container.current) return;
    const instance = new MapLibreMap({ container: container.current, style: MAP_STYLE, center: TURKEY_CENTER, zoom: 5.2 });
    map.current = instance;
    instance.on('load', () => setLoaded(true));
    return () => { map.current = null; instance.remove(); };
  }, []);
  useEffect(() => {
    const instance = map.current;
    if (!instance || !loaded) return;
    const data = { type: 'FeatureCollection' as const, features: locations.map((item) => ({ type: 'Feature' as const, id: item.id, geometry: { type: 'Point' as const, coordinates: [item.longitude, item.latitude] }, properties: { locationId: item.id } })) };
    const source = instance.getSource('vendors');
    if (source && source.type === 'geojson') (source as GeoJSONSource).setData(data);
    else {
      instance.addSource('vendors', { type: 'geojson', data, cluster: true, clusterRadius: 50 });
      instance.addLayer({ id: 'clusters', type: 'circle', source: 'vendors', filter: ['has', 'point_count'], paint: { 'circle-color': '#1d8869', 'circle-radius': 22 } });
      instance.addLayer({ id: 'cluster-count', type: 'symbol', source: 'vendors', filter: ['has', 'point_count'], layout: { 'text-field': ['get', 'point_count_abbreviated'], 'text-font': MAP_FONT, 'text-size': 13 }, paint: { 'text-color': '#ffffff' } });
      instance.addLayer({ id: 'vendor-points', type: 'circle', source: 'vendors', filter: ['!', ['has', 'point_count']], paint: { 'circle-color': '#1d8869', 'circle-radius': 11, 'circle-stroke-color': '#ffffff', 'circle-stroke-width': 2 } });
    }
    const focused = locations.find((item) => item.id === params.location);
    if (focused || locations.length === 1) {
      const point = focused ?? locations[0]!;
      instance.flyTo({ center: [point.longitude, point.latitude], zoom: 13 });
    } else if (locations.length > 1) {
      const bounds = new LngLatBounds();
      locations.forEach((item) => bounds.extend([item.longitude, item.latitude]));
      instance.fitBounds(bounds, { padding: 60, maxZoom: 13 });
    }
    const onPoint = (event: MapLayerMouseEvent) => {
      const id = event.features?.[0]?.properties?.locationId;
      if (typeof id === 'string') setSelectedId(id);
    };
    const onCluster = (event: MapLayerMouseEvent) => {
      const coordinates = event.features?.[0]?.geometry;
      if (coordinates?.type === 'Point') instance.flyTo({ center: coordinates.coordinates as [number, number], zoom: Math.min(instance.getZoom() + 2, 14) });
    };
    instance.on('click', 'vendor-points', onPoint);
    instance.on('click', 'clusters', onCluster);
    return () => { instance.off('click', 'vendor-points', onPoint); instance.off('click', 'clusters', onCluster); };
  }, [loaded, locations, params.location]);
  return <Screen padded={false}><AppBar title={t('map.title')} back safeArea={false} />
    <View style={{ gap: spacing[2], paddingVertical: spacing[2] }}><ChipRow><Chip active={!city && !vendor} onPress={() => { setCity(undefined); setVendor(undefined); }}>{t('catalog.all')}</Chip>{cities.map((item) => <Chip key={item} active={city === item} onPress={() => setCity(city === item ? undefined : item)}>{item}</Chip>)}</ChipRow><ChipRow>{vendors.map((item) => <Chip key={item.slug} active={vendor === item.slug} onPress={() => setVendor(vendor === item.slug ? undefined : item.slug)}>{item.companyName}</Chip>)}</ChipRow></View>
    <View testID="vendor-map" style={{ flex: 1 }}><div ref={container} style={{ position: 'absolute', inset: 0 }} />
      {markers.data && !locations.length && <View style={{ position: 'absolute', top: spacing[3], alignSelf: 'center', backgroundColor: colors.white, padding: spacing[3] }}><Text>{t('map.empty')}</Text></View>}
      {selected && <View testID="map-location-card" style={{ position: 'absolute', bottom: spacing[4], left: spacing[4], right: spacing[4], padding: spacing[4], gap: spacing[2], backgroundColor: colors.white, borderRadius: 12 }}>
        <Text style={{ fontWeight: typography.weights.semibold }}>{selected.vendor.companyName} — {selected.name}</Text><Text>{locationAddress(selected)}</Text>
        <View style={{ flexDirection: 'row', gap: spacing[2] }}><Button size="sm" onPress={() => { void Linking.openURL(directionsUrl(selected)); }}>{t('map.directions')}</Button><Button size="sm" variant="secondary" onPress={() => router.push({ pathname: '/vendor/[slug]', params: { slug: selected.vendor.slug } })}>{t('mobile.viewVendor')}</Button></View>
      </View>}
    </View>
  </Screen>;
}
