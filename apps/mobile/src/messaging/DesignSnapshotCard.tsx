import { unwrap } from '@keyif/api-client';
import { router } from 'expo-router';
import { useState } from 'react';
import { Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { client } from '../api/client';
import { formatPrice } from '../catalog/catalog';
import { colors, spacing, typography } from '../theme';
import { Button, Card, toast } from '../ui';
import { parseSnapshot } from './designs';

export function DesignSnapshotCard({ design, recipientVendorId }: { design: { id: string; name: string; summary: unknown }; recipientVendorId?: string }) {
  const { t, i18n } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [opening, setOpening] = useState(false);
  const snapshot = parseSnapshot(design.summary);
  const metadata = snapshot ? [snapshot.roomName,
    snapshot.version !== undefined ? t('messages.snapshotVersionShort', { version: snapshot.version }) : undefined,
    snapshot.capturedAt && Number.isFinite(Date.parse(snapshot.capturedAt)) ? new Date(snapshot.capturedAt).toLocaleDateString(i18n.language) : undefined,
  ].filter(Boolean).join(' · ') : '';
  const muted = { color: colors.ink[700], fontSize: typography.sizes[12] };
  async function openProduct(id: string) {
    if (opening) return;
    setOpening(true);
    try {
      const products = await unwrap<{ id: string; slug: string }[]>(client.GET('/api/v1/products/batch', { params: { query: { ids: id, placement: 'saved' } } }));
      const product = products.find((p) => p.id === id);
      if (product) router.push({ pathname: '/product/[slug]', params: { slug: product.slug } });
      else toast.show(t('mobile.productUnavailable'));
    } catch { toast.show(t('common.error')); }
    finally { setOpening(false); }
  }
  return <Card style={{ gap: spacing[2] }}>
    <Text accessibilityRole="header" style={{ color: colors.ink[950], fontWeight: typography.weights.semibold }}>{t('messages.snapshotHeading', { name: design.name })}</Text>
    {!!metadata && <Text style={muted}>{metadata}</Text>}
    {snapshot ? <Text style={{ color: colors.ink[950] }}>{t('messages.snapshotTotal', { total: formatPrice(snapshot.total, snapshot.currency, i18n.language), count: snapshot.vendors.reduce((count, vendor) => count + vendor.itemCount, 0) })}</Text> : <Text>{t('messages.designUnavailable')}</Text>}
    {snapshot && <>
      {!!snapshot.otherVendorCount && <Text style={muted}>{t('messages.otherVendors', { count: snapshot.otherVendorCount })}</Text>}
      {!recipientVendorId && snapshot.vendors.map((vendor) => <Text key={vendor.vendorId} style={muted}>{t('messages.sentToVendor', { name: vendor.companyName })}</Text>)}
      {snapshot.vendors.map((vendor) => <View key={vendor.vendorId} testID={`snapshot-vendor-${vendor.vendorId}`} style={{ padding: spacing[2], backgroundColor: recipientVendorId === vendor.vendorId ? colors.emerald[100] : colors.white }}><Text>{vendor.companyName} · {t('messages.vendorItems', { count: vendor.itemCount })} · {formatPrice(vendor.subtotal, snapshot.currency, i18n.language)}</Text>{recipientVendorId === vendor.vendorId && <Text>{t('messages.yourStore')}</Text>}</View>)}
      {!!snapshot.lines.length && <Button variant="ghost" style={{ paddingHorizontal: 0 }} accessibilityState={{ expanded }} onPress={() => setExpanded(!expanded)}>{t(expanded ? 'messages.hideProducts' : 'messages.showProducts')}</Button>}
      {expanded && snapshot.lines.map((line, index) => <View key={`${line.productId}-${index}`} style={{ backgroundColor: !!recipientVendorId && recipientVendorId === line.vendorId ? colors.emerald[100] : colors.white }}><Button variant="ghost" style={{ paddingHorizontal: 0 }} disabled={opening} onPress={() => { void openProduct(line.productId); }}>{`${line.name}${line.variantName ? ` · ${line.variantName}` : ''} · ${formatPrice(line.unitPrice, snapshot.currency, i18n.language)}`}</Button></View>)}
    </>}
  </Card>;
}
