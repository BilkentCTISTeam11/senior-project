import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Text, View } from 'react-native';
import { useSession } from '../auth/session';
import { AppBar } from '../ui';
import { isPanelPath, type PanelPrefix } from './model';
import { vendorTools, adminTools } from './tools';
import { PanelWebView } from './PanelWebView';
import { VendorPanelWebView } from './VendorPanelRoute';

export function PanelRoute({ prefix }: { prefix: PanelPrefix }) {
  const { path = prefix, title: titleKey } = useLocalSearchParams<{ path?: string; title?: string }>();
  const { t } = useTranslation();
  const role = useSession((state) => state.principal?.role);
  const close = useCallback(() => { if (router.canGoBack()) router.back(); else router.replace(prefix); }, [prefix]);
  const tool = (prefix === '/vendor' ? vendorTools : adminTools).find((entry) => entry.key === titleKey && entry.path === path);
  const title = tool ? t(`panel.tools.${tool.key}`) : t(prefix === '/vendor' ? 'panel.vendorTitle' : 'panel.adminTitle');
  if (role !== (prefix === '/vendor' ? 'VENDOR_USER' : 'ADMIN')) return <Redirect href="/" />;
  if (!isPanelPath(path, prefix)) return <View style={{ flex: 1 }}><AppBar title={title} back onBack={close} /><Text accessibilityRole="alert">{t('panel.invalidPath')}</Text></View>;
  if (prefix === '/vendor') return <VendorPanelWebView key={`${prefix}:${path}`} path={path} title={title} close={close} />;
  return <PanelWebView key={`${prefix}:${path}`} prefix={prefix} path={path} title={title} close={close} />;
}
