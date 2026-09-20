import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lightBudget, resolveFixtureLights, type FixtureType, wallsOf } from '@keyif/scene-engine';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { FLOOR_MATERIALS, LIGHTING_PRESETS, type MaterialDef, WALL_MATERIALS } from '../materials';
import { selectSelectedItem, useEditorStore } from '../editor.store';
import { availableVariants } from '../variants';
import { DOOR_STYLES, OPENING_COLORS, resolveOpeningFinish, WINDOW_STYLES } from '../openings';
import { DimensionsTab } from './DimensionsTab';
import { Sheet } from './Sheet';
import { surfacePreviewUrl } from '../three/surfaceTextures';

export type RoomTab = 'room' | 'floor' | 'wall' | 'openings' | 'lighting';
/** Panel title per tool: the rail already names the tool, so the panel repeats just that name. */
const ROOM_TAB_LABEL: Record<RoomTab, string> = {
  room: 'editor.dimensions',
  floor: 'editor.floor',
  wall: 'editor.wall',
  openings: 'editor.openings',
  lighting: 'editor.lighting',
};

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
          <img
            src={surfacePreviewUrl(m.key)}
            alt=""
            className="aspect-square w-full object-cover"
            draggable={false}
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

/** Door / window shape + colour per opening: a curated set, like materials (no free-form geometry). */
function OpeningsTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const setOpeningFinish = useEditorStore((s) => s.setOpeningFinish);
  if (!scene || !room) return null;
  if (room.openings.length === 0)
    return <p className="text-sm text-ink-500">{t('editor.noOpenings')}</p>;
  const counters: Record<string, number> = {};
  return (
    <div className="space-y-5">
      {room.openings.map((o) => {
        counters[o.type] = (counters[o.type] ?? 0) + 1;
        const finish = resolveOpeningFinish(scene, o);
        const styles = o.type === 'DOOR' ? DOOR_STYLES : WINDOW_STYLES;
        const styleNs = o.type === 'DOOR' ? 'editor.doorStyles' : 'editor.windowStyles';
        return (
          <section key={o.id} className="rounded-xl border border-ink-200 bg-ink-50 p-3">
            <p className="text-[13px] font-semibold">
              {t(`editor.openingTypes.${o.type}`)} {counters[o.type]}
              <span className="font-normal text-ink-500">
                {' '}
                · {t('editor.wallN', { n: o.wallIndex + 1 })} · {o.width.toFixed(2)} ×{' '}
                {o.height.toFixed(2)} m
              </span>
            </p>
            {o.type !== 'OPENING' && (
              <>
                <p className="mt-2 text-xs text-ink-500">{t('editor.shape')}</p>
                <ChipRow className="mt-1">
                  {styles.map((s) => (
                    <Chip
                      key={s}
                      active={finish.style === s}
                      onClick={() => setOpeningFinish(o.id, { style: s })}
                    >
                      {t(`${styleNs}.${s}`)}
                    </Chip>
                  ))}
                </ChipRow>
              </>
            )}
            <p className="mt-2 text-xs text-ink-500">{t('editor.color')}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {OPENING_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  title={t(`editor.openingColors.${c.key}`)}
                  aria-label={t(`editor.openingColors.${c.key}`)}
                  aria-pressed={finish.colorKey === c.key}
                  onClick={() => setOpeningFinish(o.id, { color: c.key })}
                  className={cn(
                    'size-8 rounded-full border border-ink-950/10 ring-2 ring-offset-2 ring-offset-ink-50 transition-shadow',
                    finish.colorKey === c.key ? 'ring-emerald-500' : 'ring-transparent',
                  )}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </section>
        );
      })}
    </div>
  );
}

/** FR-DSN-08: lighting preset + which placed fixture drives the scene light (no photometric simulation). */
function LightingTab() {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const products = useEditorStore((s) => s.products);
  const setLighting = useEditorStore((s) => s.setLighting);
  const setFixture = useEditorStore((s) => s.setFixture);
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  if (!scene || !room) return null;
  const fixtures = scene.items.filter(
    (i) => products[i.productId]?.fixtureType && products[i.productId]!.fixtureType !== 'NONE',
  );
  const preset = LIGHTING_PRESETS.find((candidate) => candidate.key === scene.lighting.preset)!;
  const resolved = resolveFixtureLights({
    room,
    scene,
    fixtures: new Map(
      Object.values(products).map((product) => [
        product.id,
        {
          productId: product.id,
          fixtureType: product.fixtureType as FixtureType,
          width: product.width,
          depth: product.depth,
          height: product.height,
          anchorType: product.anchorType,
        },
      ]),
    ),
    preset,
    budget: lightBudget('desktop'),
  });
  const shadowCasters = new Set(resolved.filter((light) => light.castShadow).map((light) => light.itemId));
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
      <p className="mb-2 mt-5 text-sm font-semibold">{t('editor.lamps')}</p>
      {fixtures.length === 0 ? (
        <p className="text-sm text-ink-500">{t('editor.addLamp')}</p>
      ) : (
        <div className="space-y-2">
          {fixtures.map((fixture) => {
            const light = scene.lighting.fixtures?.find((entry) => entry.itemId === fixture.id);
            const on = light?.on ?? true;
            const intensity = light?.intensity ?? 1;
            const percent = Math.round(intensity * 100);
            const product = products[fixture.productId]!;
            const updateBrightness = (value: string, transient: boolean) =>
              setFixtureLight(fixture.id, { intensity: Number(value) / 100 }, { transient });
            return (
              <section key={fixture.id} className="rounded-xl border border-ink-200 bg-ink-50 p-3">
                <div className="flex min-w-0 items-center justify-between gap-3">
                  <p className="truncate text-sm font-medium">{product.name}</p>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label={t('editor.lightOnOff', { name: product.name })}
                    onClick={() => setFixtureLight(fixture.id, { on: !on })}
                    className={cn(
                      'min-h-11 min-w-11 rounded-full px-3 text-xs font-medium',
                      on ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600',
                    )}
                  >
                    {on ? t('editor.on') : t('editor.off')}
                  </button>
                </div>
                <label className="mt-3 block text-xs font-medium text-ink-700">
                  {t('editor.brightness')} · {percent}%
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={percent}
                    aria-label={t('editor.brightnessFor', { name: product.name })}
                    onChange={(event) => updateBrightness(event.currentTarget.value, true)}
                    onPointerUp={(event) => updateBrightness(event.currentTarget.value, false)}
                    onPointerCancel={(event) => updateBrightness(event.currentTarget.value, false)}
                    onLostPointerCapture={(event) =>
                      updateBrightness(event.currentTarget.value, false)
                    }
                    onKeyUp={(event) => updateBrightness(event.currentTarget.value, false)}
                    onBlur={(event) => updateBrightness(event.currentTarget.value, false)}
                    className="mt-2 min-h-11 w-full accent-amber-500"
                  />
                </label>
                <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('editor.colorTemperature')}>
                  {[
                    { label: t('editor.presetColor'), value: null },
                    { label: t('editor.warm'), value: 2700 },
                    { label: t('editor.neutral'), value: 4000 },
                    { label: t('editor.cool'), value: 5500 },
                  ].map((temperature) => (
                    <button
                      key={temperature.label}
                      type="button"
                      aria-pressed={(light?.colorTemp ?? null) === temperature.value}
                      onClick={() => setFixtureLight(fixture.id, { colorTemp: temperature.value })}
                      className={cn(
                        'min-h-11 rounded-full px-3 text-xs ring-1',
                        (light?.colorTemp ?? null) === temperature.value
                          ? 'bg-amber-100 ring-amber-500'
                          : 'bg-white ring-ink-200',
                      )}
                    >
                      {temperature.label}
                    </button>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}
      <p className="mb-2 mt-5 text-sm font-semibold">{t('editor.priorityShadowSource')}</p>
      {fixtures.length > 0 && (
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
              <span>{products[f.productId]!.name}</span>
              {shadowCasters.has(f.id) && (
                <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
                  {t('editor.castsShadow')}
                </span>
              )}
            </button>
          ))}
        </div>
      )}
      <p className="mt-4 text-xs text-ink-500">{t('editor.lightingNote')}</p>
    </>
  );
}

/**
 * Room panel: dimensions · floor · wall · openings · lighting, one section at a time. The rail's tools
 * open the matching section; the bottom-centre "Odayı özelleştir" button opens the dimensions.
 */
export function RoomSheet({ tab, onClose }: { tab: RoomTab; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <Sheet title={t(ROOM_TAB_LABEL[tab])} onClose={onClose}>
      <div role="tabpanel">
        {tab === 'room' && <DimensionsTab />}
        {tab === 'floor' && <FloorTab />}
        {tab === 'wall' && <WallTab />}
        {tab === 'openings' && <OpeningsTab />}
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
  const variants = availableVariants(product);
  const option = (active: boolean) =>
    cn(
      'flex w-full items-center gap-3 rounded-xl bg-white px-3 py-2 text-left text-sm ring-1 transition-shadow',
      active ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
    );
  return (
    <Sheet title={t('editor.variant')} onClose={onClose}>
      <p className="mb-3 text-sm text-ink-700">{product.name}</p>
      {variants.length === 0 ? (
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
          {variants.map((v) => (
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
