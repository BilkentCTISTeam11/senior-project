import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Checkbox } from '../../components/ui/Checkbox';
import { Field, Select } from '../../components/ui/Field';
import { DEFAULT_LIP, FRAME_SECTIONS, LIP_MIN_DROP_CM, MAX_STEPS, frameFromSection, lipBlock, type DoubleTexts, type FrameSection, type LipTexts, type SalonTexts, type StepText } from './frameProfileDraft';
import type { FrameRow } from './areaListDraft';

const P = 'editor.ceilingFrame.profile';
const num = { type: 'number', inputMode: 'decimal', step: '1', min: '0' } as const;

/**
 * LV-8d (8d-1c): the "Kesit" select and the fields of the chosen option inside the frame row of the ceiling list. The "Düz çerçeve"
 * option shows nothing here (the row keeps its own width, drop and "Geçiş" fields, exactly as before). `onRow` patches the frame row;
 * `coalesce` keys keep typing in one field one undo step. LV-8d-3: "Gizli ışık dudağı" (a cove lip: width and thickness fields) under the
 * three section options, and a "Kalınlık" column on the last step of Özel.
 */
export function FrameProfileFields({ row, onSection, onRow }: { row: FrameRow; onSection: (section: FrameSection) => void; onRow: (patch: Partial<FrameRow>, coalesce: string | null) => void }) {
  const { t } = useTranslation();
  const section = row.section ?? 'PLAIN';
  const salon = row.salon;
  const double = row.double;
  const steps = row.steps ?? [];
  const setSalon = (i: number, value: string) => onRow({ salon: (salon ?? ['40', '30', '20']).map((v, k) => (k === i ? value : v)) as SalonTexts }, `frame:salon${i}`);
  const setDouble = (i: number, value: string) => onRow({ double: (double ?? ['30', '25', '30', '12']).map((v, k) => (k === i ? value : v)) as DoubleTexts }, `frame:double${i}`);
  const setStep = (i: number, key: keyof StepText, value: string) => onRow({ steps: steps.map((s, k) => (k === i ? { ...s, [key]: value } : s)) }, `frame:step${i}${key}`);
  return (
    <div className="space-y-3" data-testid="frame-profile">
      <Select label={t(`${P}.section`)} value={section} data-testid="frame-section" onChange={(e) => onSection(e.target.value as FrameSection)}>
        {FRAME_SECTIONS.map((s) => (
          <option key={s} value={s}>{t(`${P}.sections.${s}`)}</option>
        ))}
      </Select>
      {section === 'SALON' && salon && (
        <div className="grid min-w-0 grid-cols-2 gap-3" data-testid="frame-salon">
          <Field className="min-w-0" label={t(`${P}.salonRun`)} {...num} value={salon[0]} data-testid="frame-salon-run" onChange={(e) => setSalon(0, e.target.value)} />
          <Field className="min-w-0" label={t(`${P}.salonLedge`)} {...num} value={salon[1]} data-testid="frame-salon-ledge" onChange={(e) => setSalon(1, e.target.value)} />
          <Field className="min-w-0" label={t(`${P}.drop`)} {...num} value={salon[2]} data-testid="frame-salon-drop" onChange={(e) => setSalon(2, e.target.value)} />
        </div>
      )}
      {section === 'DOUBLE' && double && (
        <div className="grid min-w-0 grid-cols-2 gap-3" data-testid="frame-double">
          <Field className="min-w-0" label={t(`${P}.width1`)} {...num} value={double[0]} data-testid="frame-double-w1" onChange={(e) => setDouble(0, e.target.value)} />
          <Field className="min-w-0" label={t(`${P}.drop1`)} {...num} value={double[1]} data-testid="frame-double-d1" onChange={(e) => setDouble(1, e.target.value)} />
          <Field className="min-w-0" label={t(`${P}.width2`)} {...num} value={double[2]} data-testid="frame-double-w2" onChange={(e) => setDouble(2, e.target.value)} />
          <Field className="min-w-0" label={t(`${P}.drop2`)} {...num} value={double[3]} data-testid="frame-double-d2" onChange={(e) => setDouble(3, e.target.value)} />
        </div>
      )}
      {section === 'CUSTOM' && (
        <div className="space-y-2" data-testid="frame-custom">
          <p className="text-xs text-ink-500">{t(`${P}.customHint`)}</p>
          {steps.map((s, i) => (
            <div key={i} className="space-y-1 rounded-lg border border-ink-200 p-2" data-testid={`frame-step-${i}`}>
              <p className="text-xs font-medium text-ink-700">{t(`${P}.stepN`, { n: i + 1 })}</p>
              <div className="grid min-w-0 grid-cols-2 gap-3">
                <Field className="min-w-0" label={t(`${P}.stepRun`)} {...num} value={s.run} data-testid={`frame-step-${i}-run`} onChange={(e) => setStep(i, 'run', e.target.value)} />
                <Field className="min-w-0" label={t(`${P}.stepDrop`)} {...num} value={s.drop} data-testid={`frame-step-${i}-drop`} onChange={(e) => setStep(i, 'drop', e.target.value)} />
                {(i === steps.length - 1 || (s.thickness ?? '').trim() !== '') && (
                  <Field className="min-w-0" label={t(`${P}.stepThickness`)} {...num} min="0" value={s.thickness ?? ''} placeholder={t(`${P}.stepThicknessNone`)} data-testid={`frame-step-${i}-thickness`} onChange={(e) => setStep(i, 'thickness', e.target.value)} />
                )}
              </div>
              <Button type="button" size="sm" variant="secondary" data-testid={`frame-step-${i}-remove`} onClick={() => onRow({ steps: steps.filter((_, k) => k !== i) }, null)}>
                {t(`${P}.removeStep`)}
              </Button>
            </div>
          ))}
          <Button type="button" size="sm" variant="secondary" disabled={steps.length >= MAX_STEPS} data-testid="frame-step-add" onClick={() => onRow({ steps: [...steps, { run: '30', drop: steps[steps.length - 1]?.drop ?? '15' }] }, null)}>
            {t(`${P}.addStep`)}
          </Button>
          {steps.length >= MAX_STEPS && <p className="text-xs text-ink-500">{t(`${P}.maxSteps`, { count: MAX_STEPS })}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * LV-8d-3: "Gizli ışık dudağı" under the section fields (and, for Düz çerçeve, under its own width, drop and "Geçiş" fields, so those keep their
 * place): the checkbox, the lip width and thickness, why it is disabled, and the 15 cm drop note. Özel has no checkbox (a "Kalınlık" column on
 * its last step instead).
 */
export function FrameLipFields({ row, onRow }: { row: FrameRow; onRow: (patch: Partial<FrameRow>, coalesce: string | null) => void }) {
  const { t } = useTranslation();
  const section = row.section ?? 'PLAIN';
  if (section === 'CUSTOM') return null;
  const setLip = (patch: Partial<LipTexts>, coalesce: string | null) => onRow({ section, lip: { ...(row.lip ?? DEFAULT_LIP), ...patch } }, coalesce);
  const block = lipBlock(row);
  // The same rule the save applies (a stored lip left as it is passes).
  const lipTooShallow = Boolean(row.lip?.on) && frameFromSection(row) === 'lipDrop';
  return (
        <div className="space-y-2" data-testid="frame-lip">
          <Checkbox checked={Boolean(row.lip?.on)} disabled={block !== null && !row.lip?.on} data-testid="frame-lip-toggle" onChange={(e) => setLip({ on: e.target.checked }, null)}>
            {t(`${P}.lip.label`)}
          </Checkbox>
          {block !== null && <p className="text-xs text-ink-500" data-testid="frame-lip-block">{t(`${P}.lip.block.${block}`)}</p>}
          {row.lip?.on && (
            <div className="grid min-w-0 grid-cols-2 gap-3" data-testid="frame-lip-fields">
              <Field className="min-w-0" label={t(`${P}.lip.run`)} {...num} value={row.lip.run} data-testid="frame-lip-run" onChange={(e) => setLip({ run: e.target.value }, 'frame:lipRun')} />
              <Field className="min-w-0" label={t(`${P}.lip.thickness`)} {...num} value={row.lip.thickness} data-testid="frame-lip-thickness" onChange={(e) => setLip({ thickness: e.target.value }, 'frame:lipThickness')} />
            </div>
          )}
          {lipTooShallow && <p role="alert" className="text-xs text-danger-600" data-testid="frame-lip-drop">{t(`${P}.lip.needsDrop`, { min: LIP_MIN_DROP_CM })}</p>}
        </div>
  );
}
