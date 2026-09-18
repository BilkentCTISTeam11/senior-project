import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { wallsOf } from '@keyif/scene-engine';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { FLOOR_MATERIALS, LIGHTING_PRESETS, type MaterialDef, WALL_MATERIALS } from '../materials';
import { selectSelectedItem, useEditorStore } from '../editor.store';
import { Sheet } from './Sheet';

export type RoomTab = 'floor' | 'wall' | 'lighting';
const ROOM_TABS: { key: RoomTab; labelKey: string }[] = [
  { key: 'floor', labelKey: 'editor.floor' },
  { key: 'wall', labelKey: 'editor.wall' },
  { key: 'lighting', labelKey: 'editor.lighting' },
];

function Swatches({
  items,
  current,
  onPick,
}: {
  items: MaterialDef[];
  current: string;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-3 gap-3 md:grid-cols-4">
      {items.map((m) => (
        <button
          key={m.key}
          type="button"
          onClick={() => onPick(m.key)}
          aria-pressed={current === m.key}
          className={cn(
            'overflow-hidden rounded-xl bg-white text-left ring-2 transition-shadow',
            current === m.key ? 'ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
          )}
        >
          <div
            className="aspect-square"
            style={{
              background: m.color,
              backgroundImage:
                m.pattern === 'planks'
                  ? 'repeating-linear-gradient(90deg, rgba(0,0,0,0.08) 0 1px, transparent 1px 18px)'
                  : m.pattern === 'tiles'
                    ? 'repeating-linear-gradient(0deg, rgba(0,0,0,0.08) 0 1px, transparent 1px 16px), repeating-linear-gradient(90deg, rgba(0,0,0,0.08) 0 1px, transparent 1px 16px)'
                    : undefined,
            }}
          />
          <p className="px-2 py-1.5 text-xs font-medium">{t(`editor.materials.${m.nameKey}`)}</p>
        </button>
      ))}
    </div>
  );
}

/** FR-DSN-06: floor material from the library, applied within 1 s (it is a colour swap). */
function FloorTab() {
  const key = useEditorStore((s) => s.scene?.floor.key ?? '');
  const setFloor = useEditorStore((s) => s.setFloor);
  return <Swatches items={FLOOR_MATERIALS} current={key} onPick={setFloor} />;
}

/** FR-DSN-07: wall colour per wall or for all walls. */
function WallTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const setWall = useEditorStore((s) => s.setWall);
  const [target, setTarget] = useState<number | 'all'>('all');
  if (!scene || !room) return null;
  const walls = wallsOf(room.floorPolygon);
  const current =
    target === 'all'
      ? scene.defaultWall.key
      : (scene.walls.find((w) => w.wallIndex === target)?.material.key ?? scene.defaultWall.key);
  return (
    <>
      <ChipRow className="-mx-5 mb-3 px-5">
        <Chip active={target === 'all'} onClick={() => setTarget('all')}>
          {t('editor.allWalls')}
        </Chip>
        {walls.map((w) => (
          <Chip key={w.index} active={target === w.index} onClick={() => setTarget(w.index)}>
            {t('editor.wallN', { n: w.index + 1 })} · {w.length.toFixed(1)} m
          </Chip>
        ))}
      </ChipRow>
      <Swatches
        items={WALL_MATERIALS}
        current={current}
        onPick={(k) => setWall(k, target === 'all' ? undefined : target)}
      />
    </>
  );
}

/** FR-DSN-08: lighting preset + which placed fixture drives the scene light (no photometric simulation). */
function LightingTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const setLighting = useEditorStore((s) => s.setLighting);
  const setFixture = useEditorStore((s) => s.setFixture);
  if (!scene) return null;
  const fixtures = scene.items.filter(
    (i) => products[i.productId]?.fixtureType && products[i.productId]!.fixtureType !== 'NONE',
  );
  const option = (active: boolean) =>
    cn(
      'w-full rounded-xl bg-white px-3 py-2 text-left text-sm ring-1 transition-shadow',
      active ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
    );
  return (
    <>
      <p className="mb-2 text-sm font-semibold">{t('editor.preset')}</p>
      <div className="grid grid-cols-2 gap-3">
        {LIGHTING_PRESETS.map((p) => (
          <button
            key={p.key}
            type="button"
            onClick={() => setLighting(p.key)}
            aria-pressed={scene.lighting.preset === p.key}
            className={cn(
              'rounded-xl bg-white p-3 text-left ring-2 transition-shadow',
              scene.lighting.preset === p.key
                ? 'ring-emerald-500'
                : 'ring-ink-200 hover:ring-ink-300',
            )}
          >
            <div
              className="mb-2 h-10 rounded-lg"
              style={{
                background: `linear-gradient(135deg, ${p.sunColor}, ${p.background})`,
              }}
            />
            <p className="text-sm font-medium">{t(`editor.lightingPresets.${p.nameKey}`)}</p>
          </button>
        ))}
      </div>
      <p className="mb-2 mt-5 text-sm font-semibold">{t('editor.fixture')}</p>
      {fixtures.length === 0 ? (
        <p className="text-sm text-ink-500">{t('editor.noFixture')}</p>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setFixture(null)}
            className={option(scene.lighting.fixtureItemId === null)}
          >
            {t('editor.noFixtureLight')}
          </button>
          {fixtures.map((f) => (
            <button
              key={f.id}
              type="button"
              onClick={() => setFixture(f.id)}
              className={option(scene.lighting.fixtureItemId === f.id)}
            >
              {products[f.productId]!.name}
            </button>
          ))}
        </div>
      )}
      <p className="mt-4 text-xs text-ink-500">{t('editor.lightingNote')}</p>
    </>
  );
}

/**
 * "Odayı özelleştir" panel: floor · wall · lighting as tabs in one panel. The rail's Zemin / Duvar /
 * Aydınlatma tools and the bottom-centre button all open this panel on the matching tab.
 */
export function RoomSheet({ tab, onClose }: { tab: RoomTab; onClose: () => void }) {
  const { t } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  const tabs = (
    <div role="tablist" aria-label={t('editor.customizeRoom')} className="flex gap-2">
      {ROOM_TABS.map((item) => (
        <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={tab === item.key}
          onClick={() => openSheet(item.key)}
          className={cn(
            'h-9 rounded-full px-4 text-[13px] font-medium transition-colors',
            tab === item.key
              ? 'bg-emerald-500 text-white'
              : 'border border-ink-200 bg-ink-50 text-ink-700 hover:bg-ink-100',
          )}
        >
          {t(item.labelKey)}
        </button>
      ))}
    </div>
  );
  return (
    <Sheet title={t('editor.customizeRoom')} onClose={onClose} tabs={tabs}>
      <div role="tabpanel">
        {tab === 'floor' && <FloorTab />}
        {tab === 'wall' && <WallTab />}
        {tab === 'lighting' && <LightingTab />}
      </div>
    </Sheet>
  );
}

/** FR-DSN-09: vendor-supplied variants only, no arbitrary recolouring. */
export function VariantSheet({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const item = useEditorStore(selectSelectedItem);
  const product = useEditorStore((s) => (item ? s.products[item.productId] : undefined));
  const setVariant = useEditorStore((s) => s.setVariant);
  if (!item || !product) return null;
  const option = (active: boolean) =>
    cn(
      'flex w-full items-center gap-3 rounded-xl bg-white px-3 py-2 text-left text-sm ring-1 transition-shadow',
      active ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
    );
  return (
    <Sheet title={t('editor.variant')} onClose={onClose}>
      <p className="mb-3 text-sm text-ink-700">{product.name}</p>
      {product.variants.length === 0 ? (
        <p className="text-sm text-ink-500">{t('editor.noVariants')}</p>
      ) : (
        <div className="space-y-2">
          <button
            type="button"
            onClick={() => setVariant(item.id, null)}
            className={option(item.variantId === null)}
          >
            {t('catalog.standard')}
          </button>
          {product.variants
            .filter((v) => v.available)
            .map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setVariant(item.id, v.id)}
                className={option(item.variantId === v.id)}
              >
                {v.type === 'COLOUR' && (
                  <span
                    className="size-5 rounded-full border border-ink-300"
                    style={{ background: v.value }}
                    aria-hidden
                  />
                )}
                <span className="flex-1">{v.name}</span>
                {v.priceDelta !== 0 && (
                  <span className="text-xs text-ink-500">
                    {v.priceDelta > 0 ? '+' : ''}
                    {v.priceDelta.toLocaleString('tr-TR')} TL
                  </span>
                )}
              </button>
            ))}
        </div>
      )}
      <p className="mt-4 text-xs text-ink-500">{t('catalog.variantsNote')}</p>
    </Sheet>
  );
}
