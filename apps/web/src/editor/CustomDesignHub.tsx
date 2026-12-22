/**
 * CV3-09 §7.1 (09h) — the "Özel tasarım" hub: one editor entry, cards grouped Mutfak / Dolap ve depolama / Duvar tasarımı from the
 * `customDesignTypes` registry (a card shows when its flag is on; unreleased types and storage presets whose template the line does
 * not have are "yakında"), and "Tasarımımdaki özel işler": the design's runs, a tap selects one and opens its tool. A vertical list at
 * every width, 44 px targets. It opens a tool; it never writes the scene.
 */
import { BookOpen, ChefHat, Layers, PanelsTopLeft, Shirt, Tv, Library, type LucideIcon } from 'lucide-react';
import { useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { layoutRuns } from '@keyif/scene-engine';
import { cn } from '../lib/cn';
import { CUSTOM_DESIGN_GROUPS, toolReleased, visibleDesignTypes, type CustomDesignArt, type CustomDesignGroup, type CustomDesignType } from './customDesignTypes';
import { useWallTool } from './wallTool/wallTool.store';
import { familyOfStyle, treatedZonesOf } from './wallTool/wallToolActions';
import { dimsOf, useEditorStore } from './editor.store';
import { STORAGE_LINE_SLUG } from './kitchen';
import { PRESS } from './KitchenControls';
import { availablePresets, presetOfRun, STORAGE_PRESETS, type StorageFamily } from './storage';
import { Sheet } from './sheets/Sheet';
import { HubPicture } from './StoragePictures';

const ART: Record<CustomDesignArt, LucideIcon> = {
  kitchen: ChefHat,
  wardrobe: Shirt,
  bookcase: Library,
  tv: Tv,
  vestiyer: BookOpen,
  wallPanel: PanelsTopLeft,
  wainscot: Layers,
};

const FAMILY_NAME: Record<StorageFamily, string> = { wardrobe: 'wardrobe', bookcase: 'bookcase', tv: 'tv', vestiyer: 'vestiyer' };

export function CustomDesignHub({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const customFurniture = useEditorStore((s) => s.customFurnitureEnabled);
  const customStorage = useEditorStore((s) => s.customStorageEnabled);
  // CV3-10-3: the wall tool writes WALL_ZONEs, so it needs the wall-treatment AND the design-walls flag (both API-gated on save).
  const wallTool = useEditorStore((s) => s.wallTreatmentsEnabled && s.designWallsEnabled);
  const status = useEditorStore((s) => s.storageCatalog.status);
  const seedKeys = useEditorStore((s) => s.storageCatalog.seedKeys);
  const loadLineCatalog = useEditorStore((s) => s.loadLineCatalog);
  const openSheet = useEditorStore((s) => s.openSheet);
  const openStorageTool = useEditorStore((s) => s.openStorageTool);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);

  useEffect(() => {
    if (customStorage && status === 'idle') void loadLineCatalog(STORAGE_LINE_SLUG);
  }, [customStorage, status, loadLineCatalog]);

  const types = useMemo(() => visibleDesignTypes({ customFurniture, customStorage }), [customFurniture, customStorage]);
  // While the line is still being read a storage card stays tappable (the tool shows its own loading state); once it is read, a
  // preset the line has no template for is "yakında" (Q2: a card that would not work is not offered).
  const ready = useMemo(() => new Set(availablePresets(seedKeys)), [seedKeys]);
  const comingSoon = (type: CustomDesignType) =>
    !toolReleased(type, { wallTool }) || (type.tool === 'storage' && (status === 'unavailable' || (status === 'ready' && !ready.has(type.preset!))));

  const runs = useMemo(() => {
    if (!room || !scene) return [];
    return [...layoutRuns(room, scene, dimsOf(products), templates).runs.values()]
      .filter((l) => l.members.length > 0)
      .map((l) => {
        const storage = l.lineKind === 'STORAGE';
        const preset = storage ? presetOfRun(l.members.map((m) => m.item.productId), seedKeys) : null;
        return { l, storage, preset };
      });
  }, [room, scene, products, templates, seedKeys]);

  const open = (type: CustomDesignType) => {
    if (type.tool === 'kitchen') openSheet('kitchen');
    else if (type.tool === 'storage' && type.preset) openStorageTool(type.preset);
    else if (type.tool === 'wall' && type.wallFamily) openWallTool(type.wallFamily);
  };
  const openWallTool = (family: NonNullable<CustomDesignType['wallFamily']>, zoneId: string | null = null) => {
    useWallTool.getState().start(family, zoneId);
    openSheet('wallTool');
  };
  // "Tasarımımdaki özel işler" also lists the wall treatments (one row per treated zone; a tap opens the tool on it).
  const treated = useMemo(() => (wallTool && room ? treatedZonesOf(scene?.designZones ?? []) : []), [wallTool, room, scene]);
  const openRun = (r: (typeof runs)[number]) => {
    // The wardrobe editor opens on "Tümü" (no bölüm selected); a kitchen run selects its first module as before.
    useEditorStore.getState().select(r.storage ? null : r.l.members[0]!.item.id);
    if (r.storage) openStorageTool(r.preset ?? 'wardrobe-hinged', r.l.run.id);
    else openSheet('kitchen');
  };

  const groups: CustomDesignGroup[] = CUSTOM_DESIGN_GROUPS.filter((g) => types.some((x) => x.group === g));
  return (
    <Sheet title={t('editor.customDesign.title')} onClose={onClose} testId="custom-design-hub">
      <p className="mb-3 text-[13px] text-ink-700">{t('editor.customDesign.intro')}</p>
      {groups.map((group) => (
        <section key={group} className="mb-4" aria-labelledby={`hub-group-${group}`}>
          <h3 id={`hub-group-${group}`} className="mb-1.5 text-[13px] font-semibold text-ink-950">
            {t(`editor.customDesign.group.${group}`)}
          </h3>
          <ul className="space-y-2">
            {types
              .filter((x) => x.group === group)
              .map((type) => {
                const Icon = ART[type.cardArt];
                const soon = comingSoon(type);
                return (
                  <li key={type.key}>
                    <button
                      type="button"
                      data-testid={`hub-card-${type.key}`}
                      aria-disabled={soon || undefined}
                      onClick={() => (soon ? undefined : open(type))}
                      className={cn(
                        'flex min-h-14 w-full items-center gap-3 rounded-xl border border-ink-200 bg-white p-3 text-left',
                        soon ? 'opacity-60' : PRESS,
                      )}
                    >
                      {type.group === 'storage' ? (
                        <span className="flex size-14 shrink-0 items-center justify-center rounded-lg bg-ink-50" data-testid={`hub-art-${type.key}`}>
                          <HubPicture art={type.cardArt} />
                        </span>
                      ) : (
                        <Icon className="size-6 shrink-0 text-emerald-700" aria-hidden />
                      )}
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-semibold text-ink-950">
                          {t(`editor.customDesign.card.${type.key}.title`)}
                          {soon && <span className="ml-2 rounded-full bg-ink-100 px-2 py-0.5 text-xs font-medium text-ink-700">{t('editor.customDesign.soon')}</span>}
                        </span>
                        <span className="block text-xs text-ink-700">{t(`editor.customDesign.card.${type.key}.body`)}</span>
                        {!soon && <span className="block text-xs text-ink-500">{t('editor.customDesign.estimateHint')}</span>}
                      </span>
                      {!soon && type.group !== 'kitchen' && <span className="shrink-0 rounded-full bg-emerald-50 px-3 py-1 text-xs font-semibold text-emerald-700">{t('editor.customDesign.start')}</span>}
                    </button>
                  </li>
                );
              })}
          </ul>
        </section>
      ))}
      {(runs.length > 0 || treated.length > 0) && (
        <section aria-labelledby="hub-runs" data-testid="hub-runs">
          <h3 id="hub-runs" className="mb-1.5 text-[13px] font-semibold text-ink-950">
            {t('editor.customDesign.mine')}
          </h3>
          <ul className="space-y-1.5">
            {runs.map((r, k) => {
              const name = r.storage
                ? t(`editor.customDesign.card.${r.preset ? FAMILY_NAME[STORAGE_PRESETS[r.preset].family] : 'storage'}.title`, { defaultValue: t('editor.customDesign.storageRun') })
                : t('editor.customDesign.card.kitchen.title');
              return (
                <li key={r.l.run.id}>
                  <button
                    type="button"
                    data-testid={`hub-run-${k}`}
                    onClick={() => openRun(r)}
                    className={cn('min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-left text-[13px]', PRESS)}
                  >
                    <span className="font-medium text-ink-950">{name}</span> <span className="text-ink-700">{t('editor.customDesign.runModules', { count: r.l.members.length })}</span>
                  </button>
                </li>
              );
            })}
            {treated.map((zone, i) => {
              const family = familyOfStyle(zone.panel!.style);
              const n = (room?.walls ?? []).findIndex((w) => w.id === zone.wallId) + 1;
              // CV3-10-4: a "TV duvarı" (zones sharing a group id) is one row; a tap opens the tool on its centre band.
              const group = zone.groupId ? treated.filter((z) => z.groupId === zone.groupId) : [];
              if (group.length > 1) {
                if (treated.findIndex((z) => z.groupId === zone.groupId) !== i) return null;
                const centre = group.find((z) => z.panel!.style === 'SLAT') ?? zone;
                return (
                  <li key={zone.groupId}>
                    <button
                      type="button"
                      data-testid={`hub-wall-group-${zone.groupId}`}
                      onClick={() => openWallTool(familyOfStyle(centre.panel!.style), centre.id)}
                      className={cn('min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-left text-[13px]', PRESS)}
                    >
                      <span className="font-medium text-ink-950">{t('editor.wallTool.preset.tv')}</span>{' '}
                      <span className="text-ink-700">{t('editor.wallTool.group.hubRow', { n })}</span>
                    </button>
                  </li>
                );
              }
              return (
                <li key={zone.id}>
                  <button
                    type="button"
                    data-testid={`hub-wall-${zone.id}`}
                    onClick={() => openWallTool(family, zone.id)}
                    className={cn('min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-1.5 text-left text-[13px]', PRESS)}
                  >
                    <span className="font-medium text-ink-950">{t(`editor.wallTool.family.${family}`)}</span>{' '}
                    <span className="text-ink-700">{t('editor.wallTool.hubRow', { n, style: t(`editor.wallTool.style.${zone.panel!.style}`) })}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Sheet>
  );
}
