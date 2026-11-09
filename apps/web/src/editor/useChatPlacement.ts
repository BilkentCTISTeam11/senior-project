import { useEffect, useRef } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { useAuthStore } from '../auth/auth.store';
import { useAiStore } from './ai/ai.store';
import { useEditorStore } from './editor.store';

const intentSchema = z.object({
  designId: z.string().uuid(),
  userId: z.string().min(1),
  productIds: z
    .array(z.string().uuid())
    .min(1)
    .max(6)
    .refine((ids) => new Set(ids).size === ids.length),
});
/** The card click is the confirmation. Consume its navigation intent once, after the owned editor is ready. */
export function useChatPlacement(designId: string | undefined, editable: boolean) {
  const location = useLocation();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const userId = useAuthStore((s) => s.principal?.id);
  const consumed = useRef<string | null>(null);
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null;
    if (
      !state ||
      !Object.hasOwn(state, 'chatPlacement') ||
      !editable ||
      consumed.current === location.key
    )
      return;
    consumed.current = location.key;
    const { chatPlacement, chatPlacementNotice: _notice, ...rest } = state;
    // Strip first, including invalid or blocked requests: refresh/back must not replay a paid operation.
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: Object.keys(rest).length ? rest : null },
    );
    const intent = intentSchema.safeParse(chatPlacement);
    if (
      !intent.success ||
      !userId ||
      intent.data.userId !== userId ||
      intent.data.designId !== designId
    )
      return;
    const editor = useEditorStore.getState();
    if (editor.readOnly || !editor.scene || editor.designId !== designId) return;
    const ai = useAiStore.getState();
    editor.openSheet('ai');
    if (ai.phase !== 'idle' || editor.aiPhase !== 'idle') {
      void navigate(
        { pathname: location.pathname, search: location.search, hash: location.hash },
        { replace: true, state: { ...rest, chatPlacementNotice: 'blocked' } },
      );
      return;
    }
    const previous = ai.form;
    ai.setForm({
      mode: 'PLACE_ONLY',
      pins: intent.data.productIds,
      moveConsent: false,
      brief: t('assistant.design.brief'),
      min: null,
      max: null,
    });
    if (!ai.submit()) {
      ai.setForm(previous);
      void navigate(
        { pathname: location.pathname, search: location.search, hash: location.hash },
        { replace: true, state: { ...rest, chatPlacementNotice: 'blocked' } },
      );
    }
  }, [designId, editable, location, navigate, t, userId]);
  return (location.state as { chatPlacementNotice?: string } | null)?.chatPlacementNotice ===
    'blocked'
    ? t('assistant.design.blocked')
    : null;
}
