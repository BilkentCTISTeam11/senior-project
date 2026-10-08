import { Check, Circle } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { formatDayTime } from '../format';
import { adminButton, adminControl } from '../styles';
import { useAdminReadOnly } from './AdminWrite';
import { type AdminNoteView, CHECKLIST_ITEMS, type ChecklistEntry, type ChecklistItem, useAddNote, useChecklist } from '../vendors.api';

/** A02 "İnceleme Kontrolü" / A27 "Kontrol listesi": the four checks, each ticked separately (and logged). */
export function VendorChecklist({
  vendorId,
  checklist,
  readOnly,
}: {
  vendorId: string;
  checklist: Partial<Record<ChecklistItem, ChecklistEntry>> | null;
  readOnly?: boolean;
}) {
  const { t } = useTranslation();
  const roleReadOnly = useAdminReadOnly();
  const toggle = useChecklist(vendorId);
  return (
    <ul className="space-y-2">
      {CHECKLIST_ITEMS.map((item) => {
        const checked = checklist?.[item]?.checked ?? false;
        const busy = toggle.isPending && toggle.variables?.item === item;
        return (
          <li key={item}>
            <button
              type="button"
              role="checkbox"
              aria-checked={checked}
              disabled={readOnly || roleReadOnly || busy}
              onClick={() => toggle.mutate({ item, checked: !checked })}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-full px-3 py-[7px] text-xs font-semibold transition-colors disabled:cursor-default',
                checked ? 'bg-copper-100 text-[#1a8552]' : 'bg-white text-ink-900 hover:bg-ink-100',
              )}
            >
              {checked ? <Check className="size-3.5" aria-hidden /> : <Circle className="size-3" aria-hidden />}
              {t(`admin.vendorReview.checklist.${item}`)}
            </button>
          </li>
        );
      })}
      {toggle.isError && <li className="text-xs text-danger-600">{t('admin.decision.failed')}</li>}
    </ul>
  );
}

/** A02 "İç not": admin-only notes, newest first. Never shown to the vendor. */
export function InternalNotes({ vendorId, notes }: { vendorId: string; notes: AdminNoteView[] }) {
  const { t } = useTranslation();
  const readOnly = useAdminReadOnly();
  const add = useAddNote(vendorId);
  const [body, setBody] = useState('');
  const submit = () => {
    const text = body.trim();
    if (!text) return;
    add.mutate(text, { onSuccess: () => setBody('') });
  };
  return (
    <div className="space-y-3">
      <label htmlFor="admin-internal-note" className="block text-xs font-semibold text-ink-700">
        {t('admin.vendorReview.notes.label')}
      </label>
      <textarea
        id="admin-internal-note"
        value={body}
        maxLength={2000}
        rows={2}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t('admin.vendorReview.notes.placeholder')}
        className={cn(adminControl, 'h-auto py-2.5')}
      />
      <div className="flex justify-end">
        <Button
          variant="secondary"
          className={adminButton.secondary}
          disabled={!body.trim() || readOnly}
          loading={add.isPending}
          onClick={submit}
        >
          {t('admin.vendorReview.notes.add')}
        </Button>
      </div>
      {add.isError && <p className="text-xs text-danger-600">{t('admin.decision.failed')}</p>}
      <ul className="space-y-2">
        {notes.map((n) => (
          <li key={n.id} className="rounded-[10px] bg-ink-50 p-3 text-sm">
            <p className="whitespace-pre-wrap text-ink-950">{n.body}</p>
            <p className="mt-1 text-xs text-ink-500">
              {n.author.name ?? t('admin.vendorReview.notes.formerAdmin')} · {formatDayTime(n.createdAt)}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}
