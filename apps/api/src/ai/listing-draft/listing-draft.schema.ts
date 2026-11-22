import { z } from 'zod';
import { providerSchema } from '../provider-schema';
import { COLOUR_VOCABULARY, DEFAULT_STYLE_VOCABULARY, PLAIN_STYLE_TAG } from '../propose/vocabulary';

export const ListingDraftSchema = z.object({
  description: z.string().min(200).max(1200),
  colours: z.array(z.string()),
  styleTags: z.array(z.string()),
  materials: z.array(z.string()),
  categoryNote: z.string().max(240).optional(),
}).strict();
export type ListingDraft = z.infer<typeof ListingDraftSchema>;
export const listingDraftProvider = providerSchema(ListingDraftSchema);

export function normalizeListingDraft(json: unknown): ListingDraft {
  const draft = ListingDraftSchema.parse(json);
  const plain = (value: string) => value.normalize('NFKC').replace(/<[^>]*>/g, '').replace(/\r\n?/g, '\n').trim();
  const description = plain(draft.description);
  if (description.length < 200 || description.length > 1200) throw new Error('Invalid description length');
  const tags = (values: string[], limit: number, vocabulary?: readonly string[]) => [...new Set(values
    .map((v) => plain(v).toLocaleLowerCase('tr'))
    .filter((v) => vocabulary ? vocabulary.includes(v) : PLAIN_STYLE_TAG.test(v)))].slice(0, limit);
  const categoryNote = draft.categoryNote ? plain(draft.categoryNote) : '';
  return {
    description, colours: tags(draft.colours, 3, COLOUR_VOCABULARY),
    styleTags: tags(draft.styleTags, 3, DEFAULT_STYLE_VOCABULARY), materials: tags(draft.materials, 5),
    ...(categoryNote ? { categoryNote } : {}),
  };
}
