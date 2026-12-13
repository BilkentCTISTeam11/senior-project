import { Injectable, NotFoundException } from '@nestjs/common';
import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import {
  compositionBounds,
  compositionFromChain,
  layoutComposition,
  modularMappingKey,
  presetToComposition,
  validateModularRevPayload,
  selfOverlaps,
} from '@keyif/scene-engine';
import { encodeComposeDraft, ModularSystemRevPayloadSchema } from '@keyif/scene-schema';
import { z } from 'zod';
import { publicContactPrefs } from '../../catalog/contact-prefs';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly } from '../../catalog/display-only';
import { PUBLIC_PRODUCT_INPUT } from '../../catalog/public-where';
import { ModularSystemsService } from '../../modular-systems/modular-systems.service';
import { PrismaService } from '../../prisma/prisma.service';
import { providerSchema } from '../provider-schema';
import type { ChatToolResult } from './tools';
import { untrustedData } from './tool-data';

const key = z.string().regex(/^[a-z0-9_-]{1,40}$/);
const inquiryInput = z
  .object({ productId: z.string().uuid(), body: z.string().trim().min(1).max(2000) })
  .strict();
const modularInput = z
  .object({
    productId: z.string().uuid(),
    finishKey: key.optional(),
    modules: z
      .array(z.object({ moduleKey: key, finishKey: key.optional() }).strict())
      .min(1)
      .max(8)
      .optional(),
  })
  .strict();
export interface InquiryDraft {
  productId: string;
  productSlug: string;
  productName: string;
  vendorName: string;
  body: string;
}
export interface ModularConfiguration {
  systemId: string;
  systemSlug: string;
  systemName: string;
  url: string;
  summary: string;
}
export type CommerceToolResult = ChatToolResult & {
  inquiry?: InquiryDraft;
  modular?: ModularConfiguration;
};
const error = (code: string): CommerceToolResult => ({
  content: untrustedData({ error: code }),
  is_error: true,
});
/** Not an error: the catalogue simply has no configurable modular system; the model falls back to ready-made products. */
const noModularSystem = (): CommerceToolResult => ({
  content: untrustedData({ available: false, reason: 'NO_MODULAR_SYSTEM' }),
});
const brief = (value: string) => value.slice(0, 160);

/** Commerce tools prepare editable drafts and configurator links, never orders, messages or saved compositions. */
@Injectable()
export class ChatCommerceTools {
  readonly definitions: Tool[] = [
    {
      name: 'draft_inquiry',
      description:
        'Prepare an editable product question or quote-request draft for an accepting public vendor. A display product (displayOnly) is not for sale and returns PRODUCT_DISPLAY_ONLY: say so instead of drafting. This only shows a pending draft card; the user must open it, edit and submit the normal message form. Never claim a message was sent.',
      input_schema: providerSchema(inquiryInput).schema as Tool['input_schema'],
      strict: true,
    },
    {
      name: 'configure_modular',
      description:
        'Read the active public modular system of a product. With no modules, returns available module/finish keys and a configurator link. With 1..8 modules and optional finishes, returns a validated configuration link for user review. Does not save or place anything. If it returns {"available":false,"reason":"NO_MODULAR_SYSTEM"} there is no configurable modular system for this request (not an error): do not retry it for other products; say so in one short Turkish sentence and offer up to 3 ready-made similar products (for example corner or sectional sofas) found with search_products as normal product links.',
      input_schema: providerSchema(modularInput).schema as Tool['input_schema'],
      strict: true,
    },
  ];
  constructor(
    private readonly prisma: PrismaService,
    private readonly systems: ModularSystemsService,
  ) {}

  async execute(name: string, input: unknown, userId?: string): Promise<CommerceToolResult> {
    if (!userId) return error('AUTH_REQUIRED');
    if (name !== 'draft_inquiry' && name !== 'configure_modular') return error('UNKNOWN_TOOL');
    try {
      if (name === 'draft_inquiry') {
        const parsed = inquiryInput.safeParse(input);
        if (!parsed.success) return error('INVALID_TOOL_INPUT');
        const product = await this.prisma.product.findFirst({
          where: { id: parsed.data.productId, ...PUBLIC_PRODUCT_INPUT },
          select: {
            id: true,
            slug: true,
            name: true,
            vendor: { select: { slug: true, companyName: true, contactPrefs: true } },
            ...DISPLAY_ONLY_PRODUCT_SELECT,
          },
        });
        if (!product) return error('PRODUCT_NOT_FOUND');
        // S5: a display product (Açık Katalog / ABO) is not for sale; a distinct code so the model can say so.
        if (isDisplayOnly(product)) return error('PRODUCT_DISPLAY_ONLY');
        if (!publicContactPrefs(product.vendor.contactPrefs).inquiry)
          return error('INQUIRY_DISABLED');
        const inquiry: InquiryDraft = {
          productId: product.id,
          productSlug: product.slug,
          productName: brief(product.name),
          vendorName: brief(product.vendor.companyName),
          body: parsed.data.body,
        };
        return { content: untrustedData({ kind: 'inquiry', pending: true, ...inquiry }), inquiry };
      }
      const parsed = modularInput.safeParse(input);
      if (!parsed.success) return error('INVALID_TOOL_INPUT');
      let view: Awaited<ReturnType<ModularSystemsService['publicByProduct']>>;
      try {
        view = await this.systems.publicByProduct(parsed.data.productId);
      } catch (cause) {
        // Flag off, product not mapped to an ACTIVE system or not public: all read the same, so no system to configure.
        if (cause instanceof NotFoundException) return noModularSystem();
        throw cause;
      }
      const revision = ModularSystemRevPayloadSchema.safeParse(view.payload);
      if (
        !revision.success ||
        !view.system.currentRev ||
        !revision.data.presets.length ||
        validateModularRevPayload(view.payload).length
      )
        return error('MODULAR_UNAVAILABLE');
      const rev = revision.data;
      const available = view.mapping.filter((row) => row.variant === null || row.variant.available);
      const mapping = new Map(
        available.map((row) => [
          modularMappingKey(row.moduleKey, row.finishKey),
          { productId: row.product.id, variantId: row.variant?.id ?? null },
        ]),
      );
      const finish = parsed.data.finishKey ?? rev.finishes[0]?.key;
      if (!finish || !rev.finishes.some((item) => item.key === finish))
        return error('INVALID_CONFIGURATION');
      if (
        !parsed.data.modules &&
        !rev.presets.some((preset) =>
          rev.finishes.some((candidate) => {
            let ids = 0;
            return presetToComposition(
              rev,
              preset.key,
              candidate.key,
              mapping,
              () => `check${++ids}`,
            ).ok;
          }),
        )
      )
        return noModularSystem();
      const baseUrl = `/configure/${encodeURIComponent(view.system.slug)}`;
      let url = baseUrl;
      let summary = 'Yapılandırıcıda modülleri ve kaplamaları seçebilirsiniz.';
      if (parsed.data.modules) {
        const modules = parsed.data.modules;
        if (
          modules.length > rev.rules.maxModules ||
          modules.some(
            (module) =>
              !rev.modules.some((item) => item.key === module.moduleKey) ||
              (module.finishKey !== undefined &&
                !rev.finishes.some((item) => item.key === module.finishKey)) ||
              !mapping.has(modularMappingKey(module.moduleKey, module.finishKey ?? finish)),
          )
        )
          return error('INVALID_CONFIGURATION');
        let count = 0;
        const built = compositionFromChain(rev, modules, finish, mapping, () => `chat${++count}`);
        if (!built.ok || built.dropped.length || built.fallbacks.length)
          return error('INVALID_CONFIGURATION');
        if (rev.rules.openEnd === 'BLOCK') {
          const connectors = built.comp.modules.reduce(
            (sum, module) =>
              sum + rev.modules.find((item) => item.key === module.moduleKey)!.connectors.length,
            0,
          );
          const connected = built.comp.modules.filter((module) => module.attach).length * 2;
          if (connectors > connected) return error('INVALID_CONFIGURATION');
        }
        const layout = layoutComposition(built.comp, rev);
        const bounds = compositionBounds(built.comp, rev);
        if (!layout.ok || !bounds || selfOverlaps(bounds).length)
          return error('INVALID_CONFIGURATION');
        // No silent finish substitution: the link must rebuild exactly the module/finish pairs the user requested.
        if (
          built.comp.modules.some(
            (module, index) =>
              (module.finishKey ?? built.comp.finishKey) !== (modules[index]!.finishKey ?? finish),
          )
        )
          return error('INVALID_CONFIGURATION');
        const compose = encodeComposeDraft({
          s: view.system.id,
          r: view.system.currentRev,
          f: finish,
          m: modules.map((module) =>
            module.finishKey ? [module.moduleKey, module.finishKey] : [module.moduleKey],
          ),
        });
        url = `${baseUrl}?compose=${compose}`;
        summary = `${modules.length} modüllü yapılandırma incelemeniz için hazır.`;
      }
      const modular: ModularConfiguration = {
        systemId: view.system.id,
        systemSlug: view.system.slug,
        systemName: brief(view.system.name),
        url,
        summary,
      };
      const modules = rev.modules
        .filter((module) => available.some((row) => row.moduleKey === module.key))
        .map((module) => ({
          moduleKey: module.key,
          label: brief(module.labelTr),
          finishes: rev.finishes
            .filter((f) => mapping.has(modularMappingKey(module.key, f.key)))
            .map((f) => ({ finishKey: f.key, label: brief(f.labelTr) })),
        }));
      if (!modules.length) return noModularSystem();
      return {
        content: untrustedData({ kind: 'modular', ...modular, defaultFinishKey: finish, modules }),
        modular,
      };
    } catch (cause) {
      return error(
        cause instanceof NotFoundException ? 'PRODUCT_NOT_FOUND' : 'COMMERCE_UNAVAILABLE',
      );
    }
  }
}
