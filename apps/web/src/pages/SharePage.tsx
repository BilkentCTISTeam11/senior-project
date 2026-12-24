import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { type CostSummary, templateCatalogOf } from '@keyif/scene-engine';
import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { useIsAuthenticated } from '../auth/auth.store';
import { Button } from '../components/ui/Button';
import { EditorShell } from '../editor/EditorShell';
import { mapEditorAssetUrls, type EditorProduct } from '../editor/editor.api';
import { useEditorStore } from '../editor/editor.store';
import { externalEditorProducts } from '../editor/external/externalItems';
import { usePublicShare } from '../editor/share/share.api';
import { useReferrerPolicy } from '../lib/useReferrerPolicy';

export function SharePage() {
  useReferrerPolicy();
  const { t } = useTranslation();
  const { token } = useParams();
  const share = usePublicShare(token);
  const authenticated = useIsAuthenticated();
  const ready = useEditorStore((s) => s.readOnly && s.designId === share.data?.design.id);
  useEffect(() => {
    const previousTitle = document.title;
    const existing = document.querySelector<HTMLMetaElement>('meta[name="robots"]');
    const robots = existing ?? document.createElement('meta');
    const previousContent = robots.getAttribute('content');
    robots.name = 'robots';
    robots.content = 'noindex';
    if (!existing) document.head.append(robots);
    if (share.data) document.title = share.data.design.name;
    return () => {
      document.title = previousTitle;
      if (!existing) robots.remove();
      else if (previousContent === null) robots.removeAttribute('content');
      else robots.content = previousContent;
    };
  }, [share.data]);
  useEffect(() => {
    if (!share.data) return;
    const { design, room, products } = share.data;
    const editorProducts = mapEditorAssetUrls(products as EditorProduct[]);
    const scene = SceneDocumentSchema.parse(design.scene);
    // Public geometry intentionally omits scan metadata; renderer defaults are synthetic, never owner data.
    useEditorStore
      .getState()
      .load({
        designId: design.id,
        roomId: room.id,
        name: design.name,
        version: 0,
        readOnly: true,
        publicCost: design.cost as unknown as CostSummary,
        scene,
        room: RoomDocumentSchema.parse({
          ...room.document,
          source: 'CONFIGURATOR_POLYGON',
          originClass: 'C',
          capturedObjects: [],
        }),
        // PRO-V1-8: the boxes of off-platform products; the share carries their size only.
        products: [...editorProducts, ...externalEditorProducts(scene, [], t('editor.external.nameless'))],
        // CV3-01b §5: the share carries the revisions and line catalogues its configured modules need (absent on an older API).
        templates: templateCatalogOf({
          products: editorProducts,
          revisions: share.data.configRevisions ?? [],
          lines: share.data.configLines ?? [],
        }),
        // Review C2: the share lists configured modules when custom furniture is on (absent on an older API: off).
        customFurnitureEnabled: share.data.features?.customFurniture ?? false,
        customStorageEnabled: share.data.features?.customStorage ?? false,
      });
  }, [share.data, t]);
  if (share.isError)
    return (
      <main className="mx-auto max-w-lg p-8">
        <h1 className="text-xl font-semibold">
          {isApiError(share.error) && share.error.statusCode === 404
            ? t('share.invalid')
            : t('share.error')}
        </h1>
        {!(isApiError(share.error) && share.error.statusCode === 404) && (
          <Button className="my-4" onClick={() => void share.refetch()}>
            {t('share.retry')}
          </Button>
        )}
        <Link className="mt-4 block underline" to="/">
          {t('share.home')}
        </Link>
      </main>
    );
  if (!ready || share.isPending) return <p className="p-6">{t('common.loading')}</p>;
  return (
    <EditorShell
      topBar={
        <header className="absolute inset-x-0 top-0 z-20 flex min-h-16 items-center gap-3 bg-ink-50/95 px-4 py-3 shadow-sm">
          <div className="min-w-0 flex-1">
            <h1 className="truncate font-semibold">{share.data!.design.name}</h1>
            {/* A guest sees credited catalogue models here (CC BY): the credits stay within reach. */}
            <Link
              className="-my-1 block truncate py-1 text-xs text-ink-500 underline"
              to="/credits"
            >
              {t('credits.title')}
            </Link>
          </div>
          <span className="shrink-0 rounded-full bg-ink-100 px-2 py-1 text-xs">
            {t('share.readOnly')}
          </span>
          <Link
            className="max-w-32 text-right text-sm font-semibold text-emerald-600"
            to={authenticated ? '/rooms' : '/register'}
          >
            {t(authenticated ? 'share.myRooms' : 'share.designYourRoom')}
          </Link>
        </header>
      }
    />
  );
}
