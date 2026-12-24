import { ExternalLink } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  isHttpUrl,
  isUnmodified,
  useProductCredits,
  textureLineParts,
  textureSourceCredits,
  type ImageCredit,
  type ModelCredit,
  type TextureCredit,
} from '../../catalog/credits.api';

/**
 * CV2-05g: external credit links open in the SAME tab (so browser Back always works, also in app/embedded browsers) and never leak the referrer. Only http(s) URLs become links (the
 * API filters too); anything else renders as plain text. `context` makes repeated link texts ("Kaynak") distinct.
 */
export function CreditLink({
  href,
  children,
  context,
}: {
  href: string | null;
  children: string;
  context?: string;
}) {
  if (!isHttpUrl(href)) return <>{children}</>;
  const label = `${children}${context ? ` (${context})` : ''}`;
  return (
    <a
      href={href}
      rel="noopener noreferrer nofollow"
      aria-label={label}
      className="text-emerald-600 underline-offset-2 hover:underline"
    >
      {children}
    </a>
  );
}

export function ChangeNote({ changes }: { changes: string }) {
  const { t } = useTranslation();
  if (isUnmodified(changes)) return <span>{t('credits.unmodified')}</span>;
  return (
    <span>
      {t('credits.changed')}
      {changes ? ` (${changes})` : ''}
    </span>
  );
}

/** Photos of one product that share author, licence and change note are credited together. */
function groupImages(
  images: ImageCredit[],
): { key: string; first: ImageCredit; items: ImageCredit[] }[] {
  const groups = new Map<string, { key: string; first: ImageCredit; items: ImageCredit[] }>();
  for (const image of images) {
    const key = [image.licenceId, image.author, image.changes, image.licenceUrl].join('|');
    const group = groups.get(key);
    if (group) group.items.push(image);
    else groups.set(key, { key, first: image, items: [image] });
  }
  return [...groups.values()];
}

export function ModelCreditView({ credit }: { credit: ModelCredit }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-2 text-sm text-ink-700">
      <p>
        <span className="font-medium text-ink-950">{t('credits.model')}</span>
        {': '}
        {credit.author}
        {credit.source === 'abo' && ` · ${t('credits.sources.abo')}`}
        {' · '}
        <CreditLink href={credit.licenceUrl} context={t('credits.model')}>
          {credit.licenceName}
        </CreditLink>
        {' · '}
        <ChangeNote changes={credit.changes} />
        {isHttpUrl(credit.sourceUrl) && (
          <>
            {' · '}
            <CreditLink href={credit.sourceUrl} context={t('credits.model')}>
              {t('credits.source')}
            </CreditLink>
          </>
        )}
      </p>
      {credit.generator && (
        <p>
          {t('credits.generatedWith', { name: credit.generator.name })}
          {isHttpUrl(credit.generator.termsUrl) && (
            <>
              {' · '}
              <CreditLink href={credit.generator.termsUrl}>
                {t('credits.generatorTerms')}
              </CreditLink>
            </>
          )}
        </p>
      )}
      {credit.photo && (
        <p>
          <span className="font-medium text-ink-950">{t('credits.sourcePhoto')}</span>
          {': '}
          {credit.photo.author}
          {' · '}
          <CreditLink href={credit.photo.licenceUrl} context={t('credits.sourcePhoto')}>
            {credit.photo.licenceName}
          </CreditLink>
          {' · '}
          <ChangeNote changes={credit.photo.changes} />
          {isHttpUrl(credit.photo.sourceUrl) && (
            <>
              {' · '}
              <CreditLink href={credit.photo.sourceUrl} context={t('credits.sourcePhoto')}>
                {t('credits.source')}
              </CreditLink>
            </>
          )}
        </p>
      )}
      {groupImages(credit.images).map((group) => (
        <p key={group.key}>
          <span className="font-medium text-ink-950">{t('credits.photos')}</span>
          {': '}
          {group.first.author}
          {' · '}
          <CreditLink href={group.first.licenceUrl} context={t('credits.photos')}>
            {group.first.licenceName}
          </CreditLink>
          {' · '}
          <ChangeNote changes={group.first.changes} />
          {group.items.map((image, index) =>
            isHttpUrl(image.sourceUrl) ? (
              <span key={index}>
                {' · '}
                <CreditLink
                  href={image.sourceUrl}
                  context={`${t('credits.photos')}${group.items.length > 1 ? ` ${index + 1}` : ''}`}
                >
                  {`${t('credits.source')}${group.items.length > 1 ? ` ${index + 1}` : ''}`}
                </CreditLink>
              </span>
            ) : null,
          )}
        </p>
      ))}
    </div>
  );
}

/** The stored author is shown unless the fixed attribution already starts with it (ambientCG's author is the site). */
export const showsTextureAuthor = (credit: TextureCredit): boolean => {
  const author = credit.author.trim();
  return author.length > 0 && !credit.attribution.toLowerCase().startsWith(author.toLowerCase());
};

/** CV2-16b1a: a texture source line (e.g. the ambientCG plaster relief of a paint). */
export function TextureCreditView({ credit }: { credit: TextureCredit }) {
  const { t } = useTranslation();
  return (
    <p className="text-sm text-ink-700" data-testid="texture-credit">
      <span className="font-medium text-ink-950">{t('credits.texture')}</span>
      {': '}
      {/* CV2-16b1b: a Poly Haven row names its artist ("<artist> / Poly Haven") next to the site attribution. */}
      {showsTextureAuthor(credit) && (
        <>
          {credit.author}
          {' · '}
        </>
      )}
      {credit.attribution}
      {' · '}
      <CreditLink href={credit.licenceUrl} context={t('credits.texture')}>
        {credit.licenceName}
      </CreditLink>
      {' · '}
      <ChangeNote changes={credit.changes} />
      {isHttpUrl(credit.sourceUrl) && (
        <>
          {' · '}
          <CreditLink href={credit.sourceUrl} context={t('credits.texture')}>
            {t('credits.source')}
          </CreditLink>
        </>
      )}
    </p>
  );
}

/** Product detail credits: nothing is rendered for a product without import provenance. */
export function ProductCreditsSection({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const credits = useProductCredits(slug);
  const textures = textureSourceCredits(credits.data?.textures);
  if (!credits.data || (credits.data.models.length === 0 && textures.length === 0)) return null;
  return (
    <section
      aria-labelledby="product-credits-title"
      data-testid="product-credits"
      className="space-y-3 rounded-xl border border-ink-200 bg-ink-50 p-3"
    >
      <h2 id="product-credits-title" className="text-xs font-semibold text-ink-500">
        {t('credits.productTitle')}
      </h2>
      {credits.data.models.map((model, index) => (
        <ModelCreditView key={index} credit={model} />
      ))}
      {textures.map((texture, index) => (
        <TextureCreditView key={`texture-${index}`} credit={texture} />
      ))}
      <Link
        to="/credits"
        className="inline-flex items-center gap-1 text-sm text-emerald-600 underline-offset-2 hover:underline"
      >
        <ExternalLink className="size-4" aria-hidden /> {t('credits.allCredits')}
      </Link>
    </section>
  );
}

/** CV2-16b1b: the product page's one-line texture licence ("Doku: Poly Haven, CC0"); nothing without a credited row. */
export function ProductTextureLine({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const credits = useProductCredits(slug);
  const parts = textureLineParts(credits.data?.textures);
  if (!parts) return null;
  return (
    <p className="mt-1 text-xs text-ink-500" data-testid="product-texture-line">
      {t('credits.textureLine', {
        sources: parts.sources.map((source) => t(`credits.textureSources.${source}`)).join(', '),
        licence: parts.licences.join(', '),
      })}
    </p>
  );
}
