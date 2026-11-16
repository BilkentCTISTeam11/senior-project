import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { geometricSize, wallMountRefusal, wallsOf } from '@keyif/scene-engine';
import { type FamilyMember } from '../../catalog/family';
import { Button } from '../../components/ui/Button';
import { FamilyPicker, type FamilyOptionState } from '../../components/catalog/FamilyPicker';
import { prefetchGuestFamilies } from '../beddingPrefetch';
import { fetchProductsBatch, type EditorProduct, useProductFamily } from '../editor.api';
import { familySwapPlan, useEditorStore } from '../editor.store';
import { lowestCeilingForWallMount } from '../lowestCeilingOverItem';

/**
 * CV2-05v-3b: "Model seçenekleri" inside the variant sheet. The family is read lazily when the sheet opens (never at design
 * load). Each option shows what choosing it does (`familySwapPlan`): it switches in place, re-mounts the item onto the wall or
 * the floor, or it is disabled with an announced reason. One tap fetches the present and the chosen product fresh, the store
 * re-checks everything on that fresh data and swaps in one undo step.
 */
export function FamilyOptionsSection({
  item,
  product,
}: {
  item: PlacedItem;
  product: EditorProduct;
}) {
  const { t } = useTranslation();
  const family = useProductFamily(product.id);
  const room = useEditorStore((s) => s.room);
  const swapFamilyMember = useEditorStore((s) => s.swapFamilyMember);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const optionState = (member: FamilyMember): FamilyOptionState | undefined => {
    if (member.productId === product.id) return undefined;
    if (!member.available) return { disabled: true, reason: t('editor.family.unavailable') };
    if (!member.has3d) return { disabled: true, reason: t('editor.family.noModel') };
    const plan = familySwapPlan(item, member);
    if (plan.kind === 'refused') return { disabled: true, reason: t(plan.reason) };
    const onWall = plan.kind === 'remount' ? plan.target === 'WALL' : item.anchor === 'WALL';
    if (onWall && room) {
      // Siblings share their category, so the current product's category slug judges the wall rule on the sibling's size.
      // CV2-23 C0d: the sibling's size is known, so the wall rule reads the lowest ceiling over its footprint where it would hang on the wall.
      const size = geometricSize(member);
      const refusal = wallMountRefusal(
        member,
        product.categorySlug,
        size,
        lowestCeilingForWallMount(room, item, size),
        { walls: wallsOf(room.floorPolygon) },
      );
      if (!refusal.ok) return { disabled: true, reason: t(`editor.mount.${refusal.reason}`) };
    }
    if (plan.kind === 'remount')
      return {
        note: t(
          plan.target === 'WALL' ? 'editor.family.remountWall' : 'editor.family.remountFloor',
        ),
      };
    return member.anchorType !== item.anchor ? { note: t('editor.family.inPlace') } : undefined;
  };

  const choose = async (member: FamilyMember) => {
    if (busy) return;
    setBusy(member.productId);
    setError(null);
    try {
      const fresh = await fetchProductsBatch([item.productId, member.productId], { saved: true });
      const current = fresh.find((p) => p.id === item.productId);
      const candidate = fresh.find((p) => p.id === member.productId);
      if (!current || !candidate) {
        setError(t('editor.family.swapFailed'));
        return;
      }
      // Task 66-D: the size families of the bedding on a bed are read first, so its guests swap to the new size in the same step.
      await prefetchGuestFamilies(item.id);
      const result = swapFamilyMember(item.id, candidate, current);
      // On success the store closes the variant sheet (and raises the size notice) itself.
      if (!result?.ok) setError(t(result?.reason ?? 'editor.family.swapFailed', result && !result.ok ? result.params : undefined));
    } catch {
      setError(t('editor.family.swapFailed'));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label={t('editor.family.title')} className="mb-5" data-testid="family-options">
      <h3 className="mb-2 text-sm font-semibold">{t('editor.family.title')}</h3>
      {family.isPending && (
        <p role="status" className="text-sm text-ink-500">
          {t('editor.family.loading')}
        </p>
      )}
      {family.isError && (
        <div role="alert" className="flex items-center gap-3 text-sm text-danger-600">
          <span>{t('editor.family.loadFailed')}</span>
          <Button size="sm" variant="secondary" onClick={() => void family.refetch()}>
            {t('editor.family.retry')}
          </Button>
        </div>
      )}
      {family.data === null && <p className="text-sm text-ink-500">{t('editor.noVariants')}</p>}
      {family.data && (
        <FamilyPicker
          family={family.data}
          selectedId={product.id}
          busy={busy !== null}
          optionState={optionState}
          onSelect={(member) => void choose(member)}
        />
      )}
      {busy && (
        <p role="status" className="mt-2 text-xs text-ink-700">
          {t('editor.family.swapping')}
        </p>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-danger-600">
          {error}
        </p>
      )}
    </section>
  );
}
