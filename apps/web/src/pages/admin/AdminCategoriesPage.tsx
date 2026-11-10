import { ArrowDown, ArrowUp } from 'lucide-react';
import { type ReactNode, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { apiErrorMessage } from '../../admin/components/apiErrorMessage';
import { ConfirmModal } from '../../admin/components/ConfirmModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { StatusChip } from '../../admin/components/StatusChip';
import {
  type AdminCategory,
  type CategoryDetail,
  type CategoryField,
  type CategoryStatus,
  type RoomType,
  FIELD_TYPES,
  type FieldInput,
  type FieldType,
  useAdminCategories,
  useAdminCategory,
  useCreateCategory,
  useDeleteCategory,
  useDeleteField,
  useReorderCategories,
  useSaveField,
  useUpdateCategory,
} from '../../admin/content.api';
import { adminButton, adminControl, adminLinkButton } from '../../admin/styles';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { AdminWrite } from '../../admin/components/AdminWrite';

const MAX_DEPTH = 2;
const ROOM_TYPES: RoomType[] = ['LIVING', 'DINING', 'KITCHEN', 'BEDROOM', 'KIDS', 'BATHROOM', 'WC', 'HALLWAY', 'STUDY', 'LAUNDRY', 'OUTDOOR', 'OFFICE', 'RETAIL', 'HOSPITALITY', 'GYM', 'CLINIC', 'SCHOOL', 'WAREHOUSE'];

function RoomTypeChips({ value, onChange }: { value: RoomType[]; onChange: (value: RoomType[]) => void }) {
  const { t } = useTranslation();
  return (
    <fieldset>
      <legend className="mb-2 text-xs font-semibold text-ink-700">{t('admin.categories.roomTypes')}</legend>
      <div className="flex flex-wrap gap-1.5">
        {ROOM_TYPES.map((roomType) => (
          <button key={roomType} type="button" aria-pressed={value.includes(roomType)} onClick={() => onChange(value.includes(roomType) ? value.filter((item) => item !== roomType) : [...value, roomType])} className={cn('rounded-full border px-2.5 py-1 text-xs', value.includes(roomType) ? 'border-copper-600 bg-copper-50 text-copper-700' : 'border-ink-200 text-ink-700')}>
            {t(`roomType.${roomType}`)}
          </button>
        ))}
      </div>
    </fieldset>
  );
}
const linkAction = 'text-xs font-semibold text-copper-600 hover:underline disabled:text-ink-300 disabled:no-underline';

/** Product counts including everything beneath (a parent shows its whole branch, as in the public tree). */
function rollUp(rows: AdminCategory[]): Map<string, { products: number; live: number }> {
  const totals = new Map(rows.map((r) => [r.id, { products: r.products, live: r.liveProducts }]));
  for (const r of [...rows].sort((a, b) => b.depth - a.depth)) {
    const own = totals.get(r.id)!;
    const parent = r.parentId ? totals.get(r.parentId) : undefined;
    if (parent) {
      parent.products += own.products;
      parent.live += own.live;
    }
  }
  return totals;
}

/** Tree order: each category followed by its subtree, siblings by their order. */
function treeOrder(rows: AdminCategory[]): AdminCategory[] {
  const byParent = new Map<string | null, AdminCategory[]>();
  for (const r of rows) byParent.set(r.parentId, [...(byParent.get(r.parentId) ?? []), r]);
  for (const list of byParent.values()) list.sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name, 'tr'));
  const out: AdminCategory[] = [];
  const walk = (parentId: string | null) => {
    for (const r of byParent.get(parentId) ?? []) {
      out.push(r);
      walk(r.id);
    }
  };
  walk(null);
  return out;
}

/**
 * A12 Kategoriler ve Taksonomi [FR-ADM-02]: the three-level tree with product counts, the selected category's
 * details and the product fields it expects. A category with products or subcategories is hidden, not deleted.
 * Required fields are defined here and shown to the team (A11); the vendor editor does not enforce them (?C).
 */
export function AdminCategoriesPage() {
  const { t } = useTranslation();
  const list = useAdminCategories();
  const [selectedId, setSelectedId] = useState<string>();
  const [creating, setCreating] = useState(false);
  const rows = useMemo(() => treeOrder(list.data ?? []), [list.data]);
  const current = selectedId ?? rows[0]?.id;

  return (
    <AdminPage
      title={t('admin.categories.title')}
      description={t('admin.categories.subtitle')}
      actions={
        <>
          <Link to="/admin/audit-log?group=categories" className={adminLinkButton}>
            {t('admin.categories.history')}
          </Link>
          <AdminWrite>
            <Button variant="primary" className={adminButton.primary} onClick={() => setCreating(true)}>
              {t('admin.categories.new')}
            </Button>
          </AdminWrite>
        </>
      }
    >
      {list.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : list.isError ? (
        <AdminCard>
          <ErrorState error={list.error} onRetry={() => void list.refetch()} />
        </AdminCard>
      ) : rows.length === 0 ? (
        <AdminCard>
          <EmptyState title={t('admin.categories.empty')} />
        </AdminCard>
      ) : (
        <div className="grid items-start gap-6 lg:grid-cols-[1fr_1.9fr]">
          <Tree rows={rows} selectedId={current} onSelect={setSelectedId} />
          {current && <CategoryPanel key={current} id={current} rows={rows} onDeleted={() => setSelectedId(undefined)} />}
        </div>
      )}
      {creating && (
        <CreateCategoryModal
          rows={rows}
          defaultParent={rows.find((r) => r.id === current && r.depth < MAX_DEPTH)?.id}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            setSelectedId(id);
          }}
        />
      )}
    </AdminPage>
  );
}

function Tree({ rows, selectedId, onSelect }: { rows: AdminCategory[]; selectedId?: string; onSelect: (id: string) => void }) {
  const { t, i18n } = useTranslation();
  const english = i18n.resolvedLanguage === 'en';
  const roots = rows.filter((r) => r.depth === 0).length;
  const totals = useMemo(() => rollUp(rows), [rows]);
  return (
    <AdminCard title={t('admin.categories.tree')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.categories.roots', { count: roots })}</span>}>
      <ul className="space-y-1.5">
        {rows.map((r) => (
          <li key={r.id}>
            <button
              type="button"
              onClick={() => onSelect(r.id)}
              aria-current={r.id === selectedId ? 'true' : undefined}
              className={cn(
                'flex w-full items-center gap-3 rounded-[10px] px-3 py-3 text-left text-[13px] transition-colors',
                r.depth === 0 ? 'bg-copper-100 font-semibold text-ink-950' : 'text-ink-700 hover:bg-ink-50',
                r.id === selectedId && 'ring-2 ring-copper-500',
              )}
              style={{ paddingLeft: 12 + r.depth * 16 }}
            >
              <span className={cn('min-w-0 flex-1 truncate', r.status === 'HIDDEN' && 'text-ink-500 line-through')}>{english && r.nameEn ? r.nameEn : r.name}</span>
              <span className="whitespace-nowrap text-xs font-normal text-ink-500">{t('admin.categories.roomTypeCount', { count: r.roomTypes.length })}</span>
              {r.status === 'HIDDEN' && <StatusChip tone="neutral">{t('admin.categories.status.HIDDEN')}</StatusChip>}
              <span className="whitespace-nowrap text-xs font-normal text-ink-500">{t('admin.categories.productCount', { count: totals.get(r.id)?.products ?? 0 })}</span>
            </button>
          </li>
        ))}
      </ul>
    </AdminCard>
  );
}

function CategoryPanel({ id, rows, onDeleted }: { id: string; rows: AdminCategory[]; onDeleted: () => void }) {
  const { t } = useTranslation();
  const detail = useAdminCategory(id);
  const row = rows.find((r) => r.id === id);
  if (detail.isPending || !row) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (detail.isError) {
    return (
      <AdminCard>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminCard>
    );
  }
  return (
    <div className="space-y-6">
      <InfoCard key={[detail.data.name, detail.data.nameEn, detail.data.slug, detail.data.parentId, detail.data.status, ...detail.data.roomTypes].join('|')} category={detail.data} row={row} rows={rows} onDeleted={onDeleted} />
      <FieldsCard category={detail.data} />
    </div>
  );
}

/** The ids of a category and everything under it (it cannot move into these). */
const subtreeOf = (rows: AdminCategory[], id: string): Set<string> => {
  const ids = new Set([id]);
  for (const r of rows) if (r.parentId && ids.has(r.parentId)) ids.add(r.id);
  return ids;
};

function InfoCard({ category, row, rows, onDeleted }: { category: CategoryDetail; row: AdminCategory; rows: AdminCategory[]; onDeleted: () => void }) {
  const { t } = useTranslation();
  const update = useUpdateCategory();
  const reorder = useReorderCategories();
  const remove = useDeleteCategory();
  const [name, setName] = useState(category.name);
  const [nameEn, setNameEn] = useState(category.nameEn ?? '');
  const [slug, setSlug] = useState(category.slug);
  const [parentId, setParentId] = useState(category.parentId ?? '');
  const [status, setStatus] = useState<CategoryStatus>(category.status);
  const [roomTypes, setRoomTypes] = useState<RoomType[]>(category.roomTypes);
  const roomTypesChanged = roomTypes.length !== category.roomTypes.length || roomTypes.some((value) => !category.roomTypes.includes(value));
  const [confirmDelete, setConfirmDelete] = useState(false);

  const subtree = subtreeOf(rows, category.id);
  const height = Math.max(...rows.filter((r) => subtree.has(r.id)).map((r) => r.depth)) - category.depth;
  const parents = rows.filter((r) => !subtree.has(r.id) && r.depth + 1 + height <= MAX_DEPTH);
  const siblings = rows.filter((r) => r.parentId === category.parentId);
  const index = siblings.findIndex((r) => r.id === category.id);
  const move = (delta: number) => {
    const ids = siblings.map((r) => r.id);
    [ids[index], ids[index + delta]] = [ids[index + delta]!, ids[index]!];
    reorder.mutate(ids);
  };
  const slugOk = /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);
  const nameEnChanged = (nameEn.trim() || null) !== category.nameEn;
  const dirty = roomTypesChanged || name.trim() !== category.name || nameEnChanged || slug !== category.slug || (parentId || null) !== category.parentId || status !== category.status;
  const valid = name.trim().length >= 2 && (nameEn.trim() === '' || nameEn.trim().length >= 2) && slugOk;
  const save = () =>
    update.mutate({
      id: category.id,
      ...(name.trim() !== category.name ? { name: name.trim() } : {}),
      ...(nameEnChanged ? { nameEn: nameEn.trim() || null } : {}),
      ...(slug !== category.slug ? { slug } : {}),
      ...((parentId || null) !== category.parentId ? { parentId: parentId || null } : {}),
      ...(status !== category.status ? { status } : {}),
      ...(roomTypesChanged ? { roomTypes } : {}),
    });
  const deletable = row.products === 0 && row.children === 0;
  const total = rollUp(rows).get(category.id) ?? { products: 0, live: 0 };
  const message = apiErrorMessage(t, update.error ?? reorder.error);

  return (
    <AdminCard
      title={t('admin.categories.info')}
      actions={
        <AdminWrite>
          <button type="button" className={linkAction} disabled={!dirty || !valid || update.isPending} onClick={save}>
            {update.isPending ? t('common.loading') : t('common.save')}
          </button>
        </AdminWrite>
      }
    >
      <dl className="divide-y divide-ink-100 text-[13px]">
        <FormRow label={t('admin.categories.name')} htmlFor="cat-name">
          <input id="cat-name" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={adminControl} />
        </FormRow>
        <FormRow label={t('admin.categories.nameEn')} htmlFor="cat-name-en">
          <input id="cat-name-en" value={nameEn} maxLength={60} placeholder={t('admin.categories.nameEnHint')} onChange={(e) => setNameEn(e.target.value)} className={adminControl} />
        </FormRow>
        <FormRow label={t('admin.categories.slug')} htmlFor="cat-slug">
          <input
            id="cat-slug"
            value={slug}
            maxLength={80}
            onChange={(e) => setSlug(e.target.value.toLowerCase())}
            aria-invalid={!slugOk || undefined}
            className={cn(adminControl, 'font-mono', !slugOk && 'border-danger-600')}
          />
          {!slugOk && <p className="mt-1 text-xs text-danger-600">{t('admin.categories.slugHint')}</p>}
        </FormRow>
        <FormRow label={t('admin.categories.parent')} htmlFor="cat-parent">
          <select id="cat-parent" value={parentId} onChange={(e) => setParentId(e.target.value)} className={adminControl}>
            <option value="">{t('admin.categories.root')}</option>
            {parents.map((p) => (
              <option key={p.id} value={p.id}>
                {'— '.repeat(p.depth)}
                {p.name}
              </option>
            ))}
          </select>
        </FormRow>
        <FormRow label={t('admin.categories.roomTypes')}>
          <AdminWrite><RoomTypeChips value={roomTypes} onChange={setRoomTypes} /></AdminWrite>
        </FormRow>
        <FormRow label={t('admin.categories.statusLabel')} htmlFor="cat-status">
          <select id="cat-status" value={status} onChange={(e) => setStatus(e.target.value as CategoryStatus)} className={adminControl}>
            {(['ACTIVE', 'HIDDEN'] as const).map((s) => (
              <option key={s} value={s}>
                {t(`admin.categories.status.${s}`)}
              </option>
            ))}
          </select>
          {status === 'HIDDEN' && <p className="mt-1 text-xs text-ink-500">{t('admin.categories.hiddenHint')}</p>}
        </FormRow>
        <FormRow label={t('admin.categories.counts')}>
          <p className="py-2 text-ink-950">{t('admin.categories.countsValue', { products: total.products, live: total.live, children: row.children })}</p>
        </FormRow>
      </dl>
      {message && (
        <p role="alert" className="mt-3 text-sm text-danger-600">
          {message}
        </p>
      )}
      {update.isSuccess && !dirty && (
        <p role="status" className="mt-3 text-sm text-[#1a8552]">
          {t('admin.categories.saved')}
        </p>
      )}
      <div className="mt-4 flex flex-wrap items-center gap-2.5 border-t border-ink-100 pt-4">
        <AdminWrite>
          <Button variant="secondary" size="sm" className="rounded-[10px]" disabled={index <= 0 || reorder.isPending} onClick={() => move(-1)} aria-label={t('admin.categories.moveUp')}>
            <ArrowUp className="size-4" aria-hidden />
          </Button>
        </AdminWrite>
        <AdminWrite>
          <Button
            variant="secondary"
            size="sm"
            className="rounded-[10px]"
            disabled={index === siblings.length - 1 || reorder.isPending}
            onClick={() => move(1)}
            aria-label={t('admin.categories.moveDown')}
          >
            <ArrowDown className="size-4" aria-hidden />
          </Button>
        </AdminWrite>
        <span className="text-xs text-ink-500">{t('admin.categories.orderHint')}</span>
        <span className="flex-1" />
        <AdminWrite>
          <Button variant="secondary" className={adminButton.secondary} disabled={!deletable} onClick={() => setConfirmDelete(true)}>
            {t('admin.categories.delete')}
          </Button>
        </AdminWrite>
      </div>
      {!deletable && <p className="mt-2 text-xs text-ink-500">{t('admin.categories.deleteBlocked')}</p>}
      {confirmDelete && (
        <ConfirmModal
          title={t('admin.categories.deleteTitle', { name: category.name })}
          description={t('admin.categories.deleteBody')}
          confirmLabel={t('admin.categories.delete')}
          tone="danger"
          pending={remove.isPending}
          error={remove.error}
          onClose={() => setConfirmDelete(false)}
          onConfirm={() =>
            remove.mutate(category.id, {
              onSuccess: () => {
                setConfirmDelete(false);
                onDeleted();
              },
            })
          }
        />
      )}
    </AdminCard>
  );
}

function FormRow({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="grid items-center gap-2 py-2.5 sm:grid-cols-[180px_1fr]">
      <dt className="font-semibold text-ink-950">{htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function FieldsCard({ category }: { category: CategoryDetail }) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState<CategoryField | 'new' | null>(null);
  const remove = useDeleteField();
  return (
    <AdminCard
      title={t('admin.categories.fields')}
      subtitle={t('admin.categories.fieldsHint')}
      actions={
        <AdminWrite>
          <button type="button" className={linkAction} onClick={() => setEditing('new')}>
            {t('admin.categories.addField')}
          </button>
        </AdminWrite>
      }
    >
      {category.fields.length === 0 && editing !== 'new' ? (
        <EmptyState title={t('admin.categories.noFields')} />
      ) : (
        <ul className="divide-y divide-ink-100 text-[13px]">
          {category.fields.map((f) =>
            editing !== 'new' && editing?.id === f.id ? (
              <li key={f.id} className="py-3">
                <FieldForm categoryId={category.id} field={f} onDone={() => setEditing(null)} />
              </li>
            ) : (
              <li key={f.id} className="grid items-center gap-2 py-3 sm:grid-cols-[1.3fr_1fr_1fr_auto]">
                <div className="min-w-0">
                  <p className="font-semibold text-ink-950">{f.label}</p>
                  <p className="truncate font-mono text-xs text-ink-500">
                    {f.key}
                    {f.options.length > 0 && ` · ${f.options.join(', ')}`}
                  </p>
                </div>
                <span className="text-ink-700">{t(`admin.categories.fieldTypes.${f.type}`)}</span>
                <span>
                  <StatusChip tone={f.required ? 'info' : 'neutral'}>{f.required ? t('admin.categories.required') : t('admin.categories.optional')}</StatusChip>
                </span>
                <span className="flex gap-3">
                  <AdminWrite>
                    <button type="button" className={linkAction} onClick={() => setEditing(f)}>
                      {t('admin.categories.edit')}
                    </button>
                  </AdminWrite>
                  <AdminWrite>
                    <button
                      type="button"
                      className="text-xs font-semibold text-danger-600 hover:underline"
                      disabled={remove.isPending}
                      onClick={() => remove.mutate({ categoryId: category.id, fieldId: f.id })}
                      aria-label={t('admin.categories.removeField', { name: f.label })}
                    >
                      {t('admin.categories.remove')}
                    </button>
                  </AdminWrite>
                </span>
              </li>
            ),
          )}
          {editing === 'new' && (
            <li className="py-3">
              <FieldForm categoryId={category.id} onDone={() => setEditing(null)} />
            </li>
          )}
        </ul>
      )}
      {remove.isError && (
        <p role="alert" className="mt-3 text-sm text-danger-600">
          {apiErrorMessage(t, remove.error)}
        </p>
      )}
    </AdminCard>
  );
}

const keyFrom = (label: string) =>
  label
    .toLocaleLowerCase('tr')
    .replace(/[çğıöşü]/g, (c) => ({ ç: 'c', ğ: 'g', ı: 'i', ö: 'o', ş: 's', ü: 'u' })[c] ?? c)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^[^a-z]+/, '')
    .slice(0, 40);

function FieldForm({ categoryId, field, onDone }: { categoryId: string; field?: CategoryField; onDone: () => void }) {
  const { t } = useTranslation();
  const save = useSaveField();
  const [label, setLabel] = useState(field?.label ?? '');
  const [key, setKey] = useState(field?.key ?? '');
  const [keyTouched, setKeyTouched] = useState(Boolean(field));
  const [type, setType] = useState<FieldType>(field?.type ?? 'SELECT');
  const [required, setRequired] = useState(field?.required ?? true);
  const [options, setOptions] = useState((field?.options ?? []).join(', '));
  const effectiveKey = keyTouched ? key : keyFrom(label);
  const choice = type === 'SELECT' || type === 'MULTI_SELECT';
  const optionList = options
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  const valid = label.trim().length > 0 && /^[a-z][a-z0-9_]{1,39}$/.test(effectiveKey) && (!choice || optionList.length > 0);
  const submit = () => {
    const body: FieldInput = { key: effectiveKey, label: label.trim(), type, required, options: choice ? optionList : [] };
    save.mutate({ categoryId, fieldId: field?.id, ...body }, { onSuccess: onDone });
  };
  const id = field?.id ?? 'new';
  return (
    <div className="space-y-3 rounded-[10px] bg-ink-50 p-3.5">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-[7px]">
          <label htmlFor={`f-label-${id}`} className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.fieldLabel')}
          </label>
          <input id={`f-label-${id}`} value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor={`f-key-${id}`} className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.fieldKey')}
          </label>
          <input
            id={`f-key-${id}`}
            value={effectiveKey}
            maxLength={40}
            onChange={(e) => {
              setKeyTouched(true);
              setKey(e.target.value.toLowerCase());
            }}
            className={cn(adminControl, 'font-mono')}
          />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor={`f-type-${id}`} className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.fieldType')}
          </label>
          <select id={`f-type-${id}`} value={type} onChange={(e) => setType(e.target.value as FieldType)} className={adminControl}>
            {FIELD_TYPES.map((ft) => (
              <option key={ft} value={ft}>
                {t(`admin.categories.fieldTypes.${ft}`)}
              </option>
            ))}
          </select>
        </div>
        <label className="flex items-center gap-2 self-end pb-2.5 text-sm text-ink-950">
          <input type="checkbox" checked={required} onChange={(e) => setRequired(e.target.checked)} className="size-4 accent-copper-500" />
          {t('admin.categories.required')}
        </label>
      </div>
      {choice && (
        <div className="space-y-[7px]">
          <label htmlFor={`f-opts-${id}`} className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.fieldOptions')}
          </label>
          <input id={`f-opts-${id}`} value={options} onChange={(e) => setOptions(e.target.value)} placeholder={t('admin.categories.fieldOptionsPlaceholder')} className={adminControl} />
        </div>
      )}
      {save.isError && (
        <p role="alert" className="text-sm text-danger-600">
          {apiErrorMessage(t, save.error)}
        </p>
      )}
      <div className="flex justify-end gap-2.5">
        <Button variant="secondary" className={adminButton.secondary} onClick={onDone} disabled={save.isPending}>
          {t('common.cancel')}
        </Button>
        <AdminWrite>
          <Button variant="primary" className={adminButton.primary} disabled={!valid} loading={save.isPending} onClick={submit}>
            {t('common.save')}
          </Button>
        </AdminWrite>
      </div>
    </div>
  );
}

function CreateCategoryModal({
  rows,
  defaultParent,
  onClose,
  onCreated,
}: {
  rows: AdminCategory[];
  defaultParent?: string;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const { t } = useTranslation();
  const create = useCreateCategory();
  const [name, setName] = useState('');
  const [nameEn, setNameEn] = useState('');
  const [parentId, setParentId] = useState(defaultParent ?? '');
  const [roomTypes, setRoomTypes] = useState<RoomType[]>([]);
  const valid = name.trim().length >= 2 && (nameEn.trim() === '' || nameEn.trim().length >= 2);
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="new-cat-title"
        className="w-full max-w-[480px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) create.mutate({ name: name.trim(), nameEn: nameEn.trim() || null, roomTypes, parentId: parentId || null }, { onSuccess: (c) => onCreated(c.id) });
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !create.isPending) onClose();
        }}
      >
        <h2 id="new-cat-title" className="text-[17px] font-semibold text-ink-950">
          {t('admin.categories.new')}
        </h2>
        <div className="space-y-[7px]">
          <label htmlFor="new-cat-name" className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.name')}
          </label>
          <input id="new-cat-name" autoFocus value={name} maxLength={60} onChange={(e) => setName(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="new-cat-name-en" className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.nameEn')}
          </label>
          <input id="new-cat-name-en" value={nameEn} maxLength={60} placeholder={t('admin.categories.nameEnHint')} onChange={(e) => setNameEn(e.target.value)} className={adminControl} />
        </div>
        <div className="space-y-[7px]">
          <label htmlFor="new-cat-parent" className="block text-xs font-semibold text-ink-700">
            {t('admin.categories.parent')}
          </label>
          <select id="new-cat-parent" value={parentId} onChange={(e) => setParentId(e.target.value)} className={adminControl}>
            <option value="">{t('admin.categories.root')}</option>
            {rows
              .filter((r) => r.depth < MAX_DEPTH)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {'— '.repeat(r.depth)}
                  {r.name}
                </option>
              ))}
          </select>
        </div>
        <RoomTypeChips value={roomTypes} onChange={setRoomTypes} />
        <p className="text-xs text-ink-500">{t('admin.categories.newHint')}</p>
        {create.isError && (
          <p role="alert" className="text-sm text-danger-600">
            {apiErrorMessage(t, create.error)}
          </p>
        )}
        <div className="flex justify-end gap-2.5">
          <Button type="button" variant="secondary" className={adminButton.secondary} onClick={onClose} disabled={create.isPending}>
            {t('common.cancel')}
          </Button>
          <AdminWrite>
            <Button type="submit" variant="primary" className={adminButton.primary} disabled={!valid} loading={create.isPending}>
              {t('admin.categories.create')}
            </Button>
          </AdminWrite>
        </div>
      </form>
    </div>
  );
}
