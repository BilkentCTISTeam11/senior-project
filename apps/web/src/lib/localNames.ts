import { type TFunction } from 'i18next';

/**
 * Names of platform-defined records in the interface language. Plans and room templates are fixed by the platform
 * (seeded, keyed by code), so their names live in the resource files; a code without an entry shows the stored name.
 */
export const planName = (t: TFunction, plan: { code: string; name: string }): string =>
  t(`planNames.${plan.code}`, { defaultValue: plan.name });

export const roomTemplateName = (t: TFunction, room: { templateKey?: string | null; name: string }): string =>
  room.templateKey ? t(`roomTemplateNames.${room.templateKey}`, { defaultValue: room.name }) : room.name;
