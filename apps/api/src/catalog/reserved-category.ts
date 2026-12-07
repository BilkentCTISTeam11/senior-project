import { ConflictException } from '@nestjs/common';
import { isConfigModuleCategorySlug } from '@keyif/scene-schema';

/**
 * CV3-01b review C1/S1: the configurable-module leaf is identified by its slug everywhere (DB consistency trigger,
 * vendor/CSV/importer refusals, template authoring), so its slug, parent, status, children and placement rule are fixed
 * by the system. Both reserved leaves are covered (`mutfak-modulu`, `dolap-modulu`, CV3-09f). The DB trigger `config_module_category_guard` refuses the same changes (23514
 * `config_module_category_reserved`); these 409s answer before it.
 */
export const isReservedCategorySlug = (slug: string | null | undefined): boolean => isConfigModuleCategorySlug(slug);

export const categoryReserved = () =>
  new ConflictException({
    code: 'CATEGORY_RESERVED',
    message: 'This category is reserved for configurable modules and is managed by the system.',
  });
