import { useTranslation } from 'react-i18next';
import { type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import {
  activeProfileIdForFixture,
  offeredProfilesForFixture,
  profileDisplayName,
  washAvailable,
} from '../lightOptics';

const FIELD = 'flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700';

/**
 * S7-02 (Işık-2): unified light profile selector in the 3D selection toolbar for SPOT fixtures,
 * replacing the raw beam-angle input with the allowed LightProfile list (including manufacturer IES when present
 * and disabling `wallwasher` when the spot is too far from any wall).
 */
export function BeamAngleControl({ item, scene }: { item: PlacedItem; scene: SceneDocument | null }) {
  const { t, i18n } = useTranslation();
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const product = useEditorStore((s) => s.products[item.productId]);
  const room = useEditorStore((s) => s.room);
  const entry = scene?.lighting.fixtures?.find((f) => f.itemId === item.id);

  const info = product ?? { id: item.productId, fixtureType: 'SPOT' };
  const { choices } = offeredProfilesForFixture(info);
  if (choices.length === 0) return null;

  const activeId = activeProfileIdForFixture(info, entry);
  const washOk = washAvailable(room, item);

  return (
    <div className={FIELD}>
      <select
        aria-label={t('editor.lightProfileCaption')}
        title={t('editor.lightProfileCaption')}
        value={activeId === undefined ? 'analytic' : activeId ?? ''}
        onChange={(event) => {
          const val = event.target.value;
          setFixtureLight(item.id, { profileId: val === '' ? null : val });
        }}
        onKeyDown={(event) => event.stopPropagation()}
        className="max-w-[11rem] truncate bg-transparent text-xs outline-none"
      >
        {activeId === undefined && <option disabled value="analytic">{t('editor.analyticProfile')}</option>}
        {choices.map((choice) =>
          choice.kind === 'custom' ? (
            <option key="custom-ies" value="">
              {t('editor.manufacturerProfile')}
            </option>
          ) : (
            <option
              key={choice.id}
              value={choice.id}
              disabled={choice.id === 'wallwasher' && !washOk}
            >
              {profileDisplayName(choice.id, i18n?.language ?? 'tr')}
            </option>
          ),
        )}
      </select>
    </div>
  );
}
