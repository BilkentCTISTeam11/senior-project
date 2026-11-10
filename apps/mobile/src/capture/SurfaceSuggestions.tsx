import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useQueries } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { unwrap } from '@keyif/api-client';
import type { ProductPage } from '@keyif/api-client';
import { Box } from 'lucide-react-native';
import { client } from '../api/client';
import { colors, radii, spacing } from '../theme';
import { Button, Card } from '../ui';
import { announce } from '../ui/announce';
import { MAX_FONT_SCALE } from '../ui/fontScale';
import { readSurfaceCrop } from './objectCrops';
import { dismissSurfaceRow, useCaptureStore } from './store';
import { surfaceRowSlug, surfaceRows } from './surfaceLane';
import type { SurfaceSuggestion } from './types';

function focus(node: Text | View | null | undefined) {
  if (Platform.OS !== 'ios' && Platform.OS !== 'android') return;
  const handle = node ? findNodeHandle(node) : null;
  if (handle != null) AccessibilityInfo.setAccessibilityFocus(handle);
}

/**
 * The row thumbnail: the best phone-only crop of the class's first item. The sidecar is committed after the scan result, so the first
 * reads can find nothing; a few retries, then the category icon (also for not flagged, no OBJECT_PHOTOS, count-only and rejected crops).
 */
function useSurfaceThumb(ownerKey: string | undefined, rawScanId: string | null, clusterIds: readonly string[]): string | null {
  // Keyed by the ids it was read for, so a row that changes items never shows the previous items' picture.
  const signature = clusterIds.join('|');
  const [found, setFound] = useState<{ signature: string; uri: string } | null>(null);
  useEffect(() => {
    if (!ownerKey || !rawScanId || !signature) return;
    const ids = signature.split('|');
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const attempt = async (n: number) => {
      // The items are best first: the class thumbnail is the first item that has a crop (one manifest read per attempt).
      const uri = await readSurfaceCrop(ownerKey, rawScanId, ids);
      if (cancelled) return;
      if (uri) { setFound({ signature, uri }); return; }
      if (n < 4) timer = setTimeout(() => { void attempt(n + 1); }, 1500);
    };
    void attempt(0);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [ownerKey, rawScanId, signature]);
  return found && found.signature === signature ? found.uri : null;
}

/**
 * The catalogue slugs of the rows, each with its count of products that have a 3D model: a number, `null` after a failed query (the row
 * stays, the list screen retries), undefined while loading. Only a definite 0 hides a row.
 */
function useSlugCounts(slugs: readonly string[]): Record<string, number | null | undefined> {
  const results = useQueries({
    queries: slugs.map((slug) => ({
      queryKey: ['surface-lane-count', slug],
      staleTime: 60_000,
      queryFn: () => unwrap<ProductPage>(client.GET('/api/v1/products', { params: { query: { category: slug, has3d: true, page: 1, pageSize: 1 } } })).then((page) => page.total),
    })),
  });
  return Object.fromEntries(slugs.map((slug, i) => [slug, results[i]?.isError ? null : results[i]?.data]));
}

function Row({ row, ownerKey, rawScanId, disabled, position, total, rowRef, onRemove }: {
  row: SurfaceSuggestion; ownerKey: string | undefined; rawScanId: string | null; disabled: boolean; position: number; total: number;
  rowRef: (node: View | null) => void; onRemove: () => void;
}) {
  const { t } = useTranslation();
  const pick = useCaptureStore((state) => state.surfacePicks[row.cls]);
  const thumb = useSurfaceThumb(ownerKey, rawScanId, row.items.map((item) => item.id));
  const name = t(`capture.surface.cls.${row.cls}`);
  const count = row.count > 0 ? t(row.approx ? 'capture.surface.approx' : 'capture.surface.count', { count: row.count }) : '';
  const label = [name, count, pick ? t('capture.surface.picked', { product: pick.name }) : ''].filter(Boolean).join(', ');
  return <View ref={rowRef} testID={`capture-surface-row-${row.cls}`}
    style={{ flexDirection: 'row', gap: spacing[3], borderWidth: 1, borderColor: colors.ink[300], borderRadius: radii.card, padding: spacing[3] }}>
    <View style={{ width: 64, height: 64, borderRadius: radii.sm, backgroundColor: colors.ink[100], alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      {thumb
        ? <Image testID={`capture-surface-thumb-${row.cls}`} source={{ uri: thumb }} contentFit="cover" accessible={false} style={{ width: 64, height: 64 }} />
        : <View testID={`capture-surface-icon-${row.cls}`} accessible={false}><Box size={24} color={colors.ink[500]} /></View>}
    </View>
    <View style={{ flex: 1, gap: spacing[2] }}>
      {/* The label (class, count, picked product, position) is on the text, not on the row: a row that is itself accessible would hide its
          buttons from VoiceOver. */}
      <Text testID={`capture-surface-text-${row.cls}`} accessible accessibilityLabel={t('capture.surface.item', { label, n: position + 1, total })}
        maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[950] }}>{count ? `${name} ${count}` : name}</Text>
      {pick && <Text testID={`capture-surface-pick-${row.cls}`} accessible={false} maxFontSizeMultiplier={MAX_FONT_SCALE} style={{ color: colors.ink[700] }}>{pick.name}</Text>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing[3] }}>
        <Button testID={`capture-surface-find-${row.cls}`} size="sm" variant="secondary" disabled={disabled}
          accessibilityLabel={t(pick ? 'capture.surface.changeLabel' : 'capture.surface.findLabel', { name })}
          onPress={() => router.push({ pathname: '/rooms/capture-similar', params: { cls: row.cls } })}>
          {t(pick ? 'capture.surface.change' : 'capture.surface.find')}
        </Button>
        <Button testID={`capture-surface-remove-${row.cls}`} size="sm" variant="secondary" disabled={disabled}
          accessibilityLabel={t('capture.surface.removeLabel', { name })} onPress={onRemove}>
          {t('capture.surface.remove')}
        </Button>
      </View>
    </View>
  </View>;
}

/**
 * M9-1f "Masa/raf üstü": one row per surface-lane class (cushions, table lamps, small appliances, ...). Positions are unknown, so nothing is
 * drawn on the plan; the user finds a similar product per class and places it in the editor. A row whose class has no catalogue category,
 * or whose category has no product with a 3D model, is not shown. Save never waits on this card.
 */
export function SurfaceSuggestions(props: { ownerKey: string | undefined; rawScanId: string | null; disabled: boolean }) {
  const meta = useCaptureStore((state) => state.meta);
  const surfaceDismissed = useCaptureStore((state) => state.surfaceDismissed);
  // The catalogue queries live in the inner card, so a scan without lane rows (every scan today) never needs a query client here.
  if (!surfaceRows({ meta, surfaceDismissed }).some((row) => surfaceRowSlug(row))) return null;
  return <SurfaceCard {...props} />;
}

function SurfaceCard({ ownerKey, rawScanId, disabled }: { ownerKey: string | undefined; rawScanId: string | null; disabled: boolean }) {
  const { t } = useTranslation();
  const meta = useCaptureStore((state) => state.meta);
  const surfaceDismissed = useCaptureStore((state) => state.surfaceDismissed);
  const candidates = surfaceRows({ meta, surfaceDismissed }).filter((row) => surfaceRowSlug(row));
  const slugs = [...new Set(candidates.map((row) => surfaceRowSlug(row)!))];
  const counts = useSlugCounts(slugs);
  // Loading: not shown yet (no flicker). Error: shown. A definite zero: hidden.
  const rows = candidates.filter((row) => { const n = counts[surfaceRowSlug(row)!]; return n === null || (n !== undefined && n > 0); });
  const header = useRef<Text>(null);
  const nodes = useRef(new Map<string, View | null>());
  const pending = useRef<{ target: string; message: string } | null>(null);
  const signature = rows.map((row) => row.cls).join('|');
  useEffect(() => {
    const next = pending.current;
    if (!next) return;
    pending.current = null;
    focus(next.target === 'header' ? header.current : nodes.current.get(next.target));
    announce(next.message);
  }, [signature]);
  if (!rows.length) return null;
  return <Card testID="capture-surface" style={{ gap: spacing[3] }}>
    <Text ref={header} testID="capture-surface-header" accessibilityRole="header" maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.surface.title')}</Text>
    <Text maxFontSizeMultiplier={MAX_FONT_SCALE}>{t('capture.surface.help')}</Text>
    {rows.map((row, position) => <Row key={row.cls} row={row} ownerKey={ownerKey} rawScanId={rawScanId} disabled={disabled} position={position} total={rows.length}
      rowRef={(node) => { if (node) nodes.current.set(row.cls, node); else nodes.current.delete(row.cls); }}
      onRemove={() => {
        const message = t('capture.surface.removed', { name: t(`capture.surface.cls.${row.cls}`) });
        pending.current = { target: rows[position + 1]?.cls ?? 'header', message };
        if (!dismissSurfaceRow(row.cls)) pending.current = null;
        // The last row takes the whole card with it, so no effect will run to announce.
        else if (rows.length === 1) { pending.current = null; announce(message); }
      }} />)}
  </Card>;
}
