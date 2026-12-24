import { Check, SwatchBook } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Select } from '../components/ui/Field';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import { useProjects } from './projects.api';
import {
  addToSampleList,
  rememberSampleProject,
  SAMPLE_LIST_MAX,
  sampleLineKey,
  useRememberedSampleProject,
  useSampleList,
} from './sampleList.store';

interface Props {
  product: { id: string; name: string };
  /** The option chosen on the page; null = the standard version. */
  variant: { id: string; name: string } | null;
  disabled: boolean;
}

const link = 'text-sm font-semibold text-emerald-700 hover:underline';

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 5): "Numune iste" on a product page puts the product on the sample
 * list of one of the designer's projects. The request itself is sent from the project page. Shown only with Pro tools.
 */
export function SampleButton(props: Props) {
  const userId = useAuthStore((s) => s.principal?.id);
  const me = useMe();
  if (!userId || me.data?.entitlements.proTools !== true) return null;
  return <ForProject userId={userId} {...props} />;
}

function ForProject({ userId, product, variant, disabled }: Props & { userId: string }) {
  const { t } = useTranslation();
  const projects = useProjects();
  const remembered = useRememberedSampleProject(userId);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState('');
  const [notice, setNotice] = useState<'full' | 'noProject' | null>(null);
  const askButton = useRef<HTMLButtonElement>(null);

  const all = projects.data ?? [];
  const target = all.length === 1 ? all[0] : all.find((p) => p.id === remembered);
  const list = useSampleList(userId, target?.id ?? '');
  const onList = list.some(
    (i) =>
      sampleLineKey(i) === sampleLineKey({ productId: product.id, variantId: variant?.id ?? null }),
  );

  const add = (project: { id: string; name: string }) => {
    const { full } = addToSampleList(userId, project.id, [
      {
        productId: product.id,
        variantId: variant?.id ?? null,
        productName: product.name,
        variantName: variant?.name ?? null,
      },
    ]);
    setNotice(full ? 'full' : null);
    if (!full) showToast(t('projects.samples.button.added', { project: project.name }));
  };
  const openPicker = () => {
    setNotice(null);
    setPicked(target?.id ?? all[0]?.id ?? '');
    setPicking(true);
  };
  const closePicker = () => {
    setPicking(false);
    askButton.current?.focus();
  };
  const ask = () => {
    if (onList) return;
    if (all.length === 0) setNotice('noProject');
    else if (target) add(target);
    else openPicker();
  };

  if (projects.isError)
    return (
      <Alert tone="danger">
        {toErrorText(t, projects.error)}
        <Button
          size="sm"
          variant="secondary"
          className="ml-2"
          onClick={() => void projects.refetch()}
        >
          {t('common.retry')}
        </Button>
      </Alert>
    );

  return (
    <div className="space-y-2" data-testid="product-sample">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button
          ref={askButton}
          size="sm"
          variant="secondary"
          className="h-10 rounded-lg aria-disabled:text-ink-500"
          disabled={disabled || projects.isPending}
          aria-disabled={onList || undefined}
          aria-expanded={picking || undefined}
          data-testid="sample-ask"
          onClick={ask}
        >
          {onList ? (
            <Check className="size-4" aria-hidden />
          ) : (
            <SwatchBook className="size-4" aria-hidden />
          )}
          {t(onList ? 'projects.samples.button.onList' : 'projects.samples.button.ask')}
        </Button>
        {target && (onList || notice === 'full') && (
          <Link to={`/projects/${target.id}#numune`} className={link}>
            {t('projects.samples.button.openList')}
          </Link>
        )}
        {target && all.length > 1 && !picking && (
          <span className="text-xs text-ink-500">
            {t('projects.samples.button.target', { project: target.name })}{' '}
            <button
              type="button"
              className="font-semibold text-emerald-700 hover:underline"
              onClick={openPicker}
            >
              {t('projects.samples.button.change')}
            </button>
          </span>
        )}
      </div>
      {picking && (
        <form
          className="space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-3"
          onKeyDown={(e) => e.key === 'Escape' && closePicker()}
          onSubmit={(e) => {
            e.preventDefault();
            const project = all.find((p) => p.id === picked);
            if (!project) return;
            rememberSampleProject(userId, project.id);
            add(project);
            closePicker();
          }}
        >
          <Select
            autoFocus
            label={t('projects.samples.button.pick')}
            value={picked}
            onChange={(e) => setPicked(e.target.value)}
          >
            {all.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <div className="flex gap-2">
            <Button type="submit" size="sm">
              {t('projects.samples.button.add')}
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={closePicker}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      )}
      {notice === 'noProject' && all.length === 0 && (
        <Alert>
          {t('projects.samples.button.noProject')}{' '}
          <Link to="/projects" className="font-semibold underline">
            {t('projects.myProjects')}
          </Link>
        </Alert>
      )}
      {notice === 'full' && target && !onList && (
        <Alert tone="warning">
          {t('projects.samples.button.full', { project: target.name, max: SAMPLE_LIST_MAX })}
        </Alert>
      )}
    </div>
  );
}
