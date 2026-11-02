import { createElement, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import { useMe } from '../auth/auth.api';
import { fetchProductsBatch } from './editor.api';
import { placeDecision } from './placementLimit';
import { useEditorStore } from './editor.store';

export function placementSearch(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? `?place=${value}` : '';
}

/** Consume the placement intent once, after the scene and entitlements have loaded. */
export function usePlaceProduct(designId: string | undefined, loaded: boolean) {
  const [params, setParams] = useSearchParams();
  const productId = params.get('place');
  const me = useMe();
  const { t } = useTranslation();
  const [notice, setNotice] = useState<ReactNode>(null);
  const request = useRef<{ designId: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    if (!loaded) { request.current = null; return; }
    if (!designId || !placementSearch(productId) || !me.data || request.current?.designId === designId) return;
    const current = { designId };
    request.current = current;
    // Replace before fetching: a reload or failed request must never replay the intent.
    setParams((previous) => { const next = new URLSearchParams(previous); next.delete('place'); next.delete('panel'); next.delete('focus'); return next; }, { replace: true });
    void fetchProductsBatch([productId!]).then(([product]) => {
      const store = useEditorStore.getState();
      if (!mounted.current || request.current !== current || store.designId !== designId || !store.scene) return;
      const decision = placeDecision(product, store.scene.items.length, me.data.entitlements.placementsPerDesign.limit);
      if (decision === 'no3d') setNotice(t('editor.no3dModel'));
      else if (decision === 'quota') setNotice(createElement('span', null, t('editor.placementLimit'), ' ',
        createElement(Link, { to: '/plans', state: { reason: 'quota' }, className: 'underline' }, t('placement.viewPlans'))));
      else store.addItem(product!);
    }).catch(() => { if (mounted.current && request.current === current) setNotice(t('common.error')); });
  }, [designId, loaded, productId, me.data, setParams, t]);
  // The plan limit for the editor's own placements (duplicate, task 58-A): null is unlimited, undefined not loaded yet.
  const limit: number | null | undefined = me.data ? me.data.entitlements.placementsPerDesign.limit : undefined;
  return { notice, limit };
}
