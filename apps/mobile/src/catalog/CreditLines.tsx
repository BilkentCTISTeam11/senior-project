import type { ModelCredit, TextureCredit } from '@keyif/api-client';
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { Pressable, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { colors, spacing, typography } from '../theme';
import { groupImageCredits, isHttpUrl, isUnmodified, textureSourceCredits, useProductCredits } from './credits';

/** Swipe-down dismissable sheet with a visible close button labelled by the OS ("Kapat"); the app stays underneath. */
export const BROWSER_OPTIONS = (): WebBrowser.WebBrowserOpenOptions => ({ presentationStyle: WebBrowser.WebBrowserPresentationStyle.AUTOMATIC, dismissButtonStyle: 'close' });

const link = { color: colors.emerald[600], textDecorationLine: 'underline' as const, lineHeight: 24 };

/** Only http(s) URLs become links (the API filters too); `context` makes repeated link texts distinct for screen readers. */
export function CreditLink({ href, children, context, testID }: { href: string | null | undefined; children: string; context?: string; testID?: string }) {
  const { t } = useTranslation();
  if (!isHttpUrl(href)) return <Text>{children}</Text>;
  return <Text testID={testID} accessibilityRole="link" accessibilityLabel={context ? `${children} (${context})` : children} accessibilityHint={t('credits.opensBrowser')} pressRetentionOffset={{ top: 12, bottom: 12, left: 12, right: 12 }} onPress={() => { void WebBrowser.openBrowserAsync(href, BROWSER_OPTIONS()); }} style={link}>{children}</Text>;
}

export function ChangeNote({ changes }: { changes: string }) {
  const { t } = useTranslation();
  return <Text>{isUnmodified(changes) ? t('credits.unmodified') : `${t('credits.changed')}${changes ? ` (${changes})` : ''}`}</Text>;
}

const line = { color: colors.ink[700], fontSize: typography.sizes[14] };
const label = { color: colors.ink[950], fontWeight: typography.weights.semibold };

export function ModelCreditView({ credit }: { credit: ModelCredit }) {
  const { t } = useTranslation();
  return <View style={{ gap: spacing[2] }}>
    <Text style={line}><Text style={label}>{t('credits.model')}</Text>: {credit.author}{credit.source === 'abo' ? ` · ${t('credits.sources.abo')}` : ''} · <CreditLink href={credit.licenceUrl} context={t('credits.model')}>{credit.licenceName}</CreditLink> · <ChangeNote changes={credit.changes} />{isHttpUrl(credit.sourceUrl) && <> · <CreditLink href={credit.sourceUrl} context={t('credits.model')}>{t('credits.source')}</CreditLink></>}</Text>
    {!!credit.generator && <Text style={line}>{t('credits.generatedWith', { name: credit.generator.name })}{isHttpUrl(credit.generator.termsUrl) && <> · <CreditLink href={credit.generator.termsUrl}>{t('credits.generatorTerms')}</CreditLink></>}</Text>}
    {!!credit.photo && <Text style={line}><Text style={label}>{t('credits.sourcePhoto')}</Text>: {credit.photo.author} · <CreditLink href={credit.photo.licenceUrl} context={t('credits.sourcePhoto')}>{credit.photo.licenceName}</CreditLink> · <ChangeNote changes={credit.photo.changes} />{isHttpUrl(credit.photo.sourceUrl) && <> · <CreditLink href={credit.photo.sourceUrl} context={t('credits.sourcePhoto')}>{t('credits.source')}</CreditLink></>}</Text>}
    {groupImageCredits(credit.images).map((group) => <Text key={group.key} style={line}><Text style={label}>{t('credits.photos')}</Text>: {group.first.author} · <CreditLink href={group.first.licenceUrl} context={t('credits.photos')}>{group.first.licenceName}</CreditLink> · <ChangeNote changes={group.first.changes} />{group.items.map((image, index) => isHttpUrl(image.sourceUrl) ? <Text key={index}> · <CreditLink href={image.sourceUrl} context={`${t('credits.photos')}${group.items.length > 1 ? ` ${index + 1}` : ''}`}>{`${t('credits.source')}${group.items.length > 1 ? ` ${index + 1}` : ''}`}</CreditLink></Text> : null)}</Text>)}
  </View>;
}

/** CV2-16b1b §4: the stored author (a Poly Haven artist) is named unless the fixed site attribution already starts with it (ambientCG). */
export const showsTextureAuthor = (credit: Pick<TextureCredit, 'author' | 'attribution'>) => {
  // Same rule as the web (review item 6): trimmed, case-insensitive.
  const author = credit.author.trim();
  return author.length > 0 && !credit.attribution.toLowerCase().startsWith(author.toLowerCase());
};

/** CV2-16b1a: a texture source line (e.g. the ambientCG plaster relief of a paint). */
export function TextureCreditView({ credit }: { credit: TextureCredit }) {
  const { t } = useTranslation();
  return <Text testID="texture-credit" style={line}><Text style={label}>{t('credits.texture')}</Text>: {showsTextureAuthor(credit) && `${credit.author.trim()} · `}{credit.attribution} · <CreditLink href={credit.licenceUrl} context={t('credits.texture')}>{credit.licenceName}</CreditLink> · <ChangeNote changes={credit.changes} />{isHttpUrl(credit.sourceUrl) && <> · <CreditLink href={credit.sourceUrl} context={t('credits.texture')}>{t('credits.source')}</CreditLink></>}</Text>;
}

/** Native product-detail credits. Nothing renders for a product without import provenance. */
export function ProductCreditsSection({ slug }: { slug: string }) {
  const { t } = useTranslation();
  const credits = useProductCredits(slug);
  const textures = textureSourceCredits(credits.data?.textures);
  if (!credits.data || (credits.data.models.length === 0 && textures.length === 0)) return null;
  return <View testID="product-credits" style={{ gap: spacing[3], borderWidth: 1, borderColor: colors.ink[200], borderRadius: 12, padding: spacing[3] }}>
    <Text accessibilityRole="header" style={{ color: colors.ink[500], fontWeight: typography.weights.semibold }}>{t('credits.productTitle')}</Text>
    {credits.data.models.map((model, index) => <ModelCreditView key={index} credit={model} />)}
    {textures.map((texture, index) => <TextureCreditView key={`texture-${index}`} credit={texture} />)}
    <Pressable testID="all-credits" accessibilityRole="button" onPress={() => router.push('/credits')} style={{ minHeight: 44, justifyContent: 'center' }}><Text style={link}>{t('credits.allCredits')}</Text></Pressable>
  </View>;
}
