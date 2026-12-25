import { SurfaceSpecFields, surfaceWasteProblems } from '../../vendor/SurfaceSpecFields';
import { CurtainTypeField } from '../../vendor/CurtainTypeField';
import { LightProfileFields, type LightProfileFormValue } from '../../vendor/LightProfileFields';
import { OpeningSpecFields, openingSpecBody, openingSpecProblems } from '../../vendor/OpeningSpecFields';
import { defaultSurface, type CurtainType, type SurfaceSpec, type OpeningSpec } from '../../vendor/products.api';
import { VendorListingAssistant, type ListingDraft } from '../../vendor/components/VendorListingAssistant';
import { VendorFamilyCard } from '../../vendor/components/FamilyContext';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Box,
  Eye,
  FileText,
  ImagePlus,
  Layers,
  type LucideIcon,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
} from 'lucide-react';
import { type ChangeEvent, type DragEvent, createContext, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '../../api/client';
import { type CategoryNode, useCategoryTree } from '../../catalog/categories.api';
import { categoryLevels, categoryTreeForKind, nodeAtPath } from './categorySelection';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Checkbox } from '../../components/ui/Checkbox';
import { ChipsInput } from '../../components/ui/ChipsInput';
import { NoticeBanner } from '../../components/ui/NoticeBanner';
import { Field, Select, SteppedNumberField, TextArea } from '../../components/ui/Field';
import { formatPrice, priceFormat } from '../../catalog/catalog.api';
import { cn } from '../../lib/cn';
import { VendorModelLine } from './photoModel/VendorModelStatus';
import { useVendorAccess } from '../../vendor/access';
import { toErrorText } from '../../lib/errorText';
import { assetReasonText } from '../../lib/assetReason';
import {
  type AnchorType,
  type BundleMemberInput,
  type FixtureType,
  type ProductImage,
  type ProductInput,
  type ProductVariantInput,
  type VariantType,
  type VendorAsset,
  useActivateProduct,
  useCreateProduct,
  useDeleteImage,
  useMakeAssetCurrent,
  useReorderImages,
  useUpdateProduct,
  useUploadAsset,
  useUploadProductImage,
  useVendorAssets,
  useVendorProduct,
  useVendorProducts,
} from '../../vendor/products.api';
// OC-11 slice 2b: a refined child that changed nothing is not listed as a rejected version.
import { vendorVisibleAssets } from '../../vendor/refinement';
import { setOfferPreview } from '../../vendor/setOfferPreview';

/** A bundle member's offsets/rotation as raw form text (cm / degrees), like widthCm etc. above —
 * converted to metres/radians only in `inputFromForm`. */
interface BundleMemberFormInput {
  productId: string;
  offsetXCm: string;
  offsetYCm: string;
  offsetZCm: string;
  rotationDeltaDeg: string;
}

interface ProductFormState {
  kind: 'OBJECT' | 'SURFACE';
  surface: SurfaceSpec;
  opening?: OpeningSpec;
  /** CV2-21: '' = not set. Sent (and required to publish) only while the leaf category is perde. */
  curtainType: CurtainType | '';
  name: string;
  description: string;
  categoryId: string;
  categoryPath: string[];
  price: string;
  widthCm: string;
  depthCm: string;
  heightCm: string;
  anchorType: AnchorType;
  fixtureType: FixtureType;
  lightProfile: LightProfileFormValue;
  materials: string[];
  colours: string[];
  styleTags: string[];
  externalUrl: string;
  brand: string;
  sku: string;
  variants: ProductVariantInput[];
  isBundle: boolean;
  bundleMembers: BundleMemberFormInput[];
  /** PRO-V1-25: sent only while the checkbox is on the form. */
  offersSamples: boolean;
}

type EditorTab = 'basic' | 'media' | 'variants' | 'ai' | 'preview';
const TABS: EditorTab[] = ['basic', 'media', 'variants', 'ai', 'preview'];
const TAB_ICONS: Record<EditorTab, LucideIcon> = { basic: FileText, media: ImagePlus, variants: Layers, ai: Sparkles, preview: Eye };
/** Which tab holds each field, to bring the user to the first tab with a validation error. */
const FIELD_TAB: Partial<Record<keyof ProductFormState | 'form', EditorTab>> = {
  variants: 'variants',
  isBundle: 'variants',
  bundleMembers: 'variants',
};
const TabContext = createContext<EditorTab>('basic');

type FormErrors = Partial<Record<keyof ProductFormState | 'form' | `variant-${number}` | `variant-price-${number}`, string>>;
type UploadState = 'uploading' | 'done' | 'error';

const ANCHORS: AnchorType[] = ['FLOOR', 'WALL', 'CEILING', 'SURFACE'];
const FIXTURES: FixtureType[] = [
  'NONE',
  'CHANDELIER',
  'PENDANT',
  'SPOT',
  'LED_STRIP',
  'FLOOR_LAMP',
  'TABLE_LAMP',
  'SCONCE',
  'PANEL',
  'LINEAR',
];
const VARIANT_TYPES: VariantType[] = ['MATERIAL', 'COLOUR', 'FINISH'];
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const ASSET_EXTENSIONS = ['.glb', '.gltf', '.obj', '.fbx'];
const MAX_ASSET_BYTES = 60 * 1024 * 1024;

/** The outer size the vendor typed, in metres; null while it is empty or not a positive number. */
function positiveMetres(cmText: string): number | null {
  const value = Number(cmText);
  return cmText && Number.isFinite(value) && value > 0 ? value / 100 : null;
}

function formatFileSize(bytes: number | null): string {
  if (!bytes) return '';
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

const emptyForm = (): ProductFormState => ({
  kind: 'OBJECT',
  surface: defaultSurface(),
  curtainType: '',
  name: '',
  description: '',
  categoryId: '',
  categoryPath: [],
  price: '',
  widthCm: '',
  depthCm: '',
  heightCm: '',
  anchorType: 'FLOOR',
  fixtureType: 'NONE',
  lightProfile: { lightType: '', profileId: '', lumens: '', cct: '' },
  materials: [],
  colours: [],
  styleTags: [],
  externalUrl: '',
  brand: '',
  sku: '',
  variants: [],
  isBundle: false,
  bundleMembers: [],
  offersSamples: false,
});

function findCategoryPath(
  tree: CategoryNode[],
  targetId: string,
  path: string[] = [],
): string[] | null {
  for (const node of tree) {
    const next = [...path, node.id];
    if (node.id === targetId) return next;
    const found = findCategoryPath(node.children, targetId, next);
    if (found) return found;
  }
  return null;
}

function inputFromForm(form: ProductFormState, isCurtain: boolean, samples: boolean): ProductInput {
  return {
    kind: form.kind,
    surface:
      form.kind === 'SURFACE'
        ? {
            targets: form.surface.targets,
            priceUnit: form.surface.priceUnit,
            repeatWidth: form.surface.repeatWidth,
            repeatHeight: form.surface.repeatHeight,
            ...(form.surface.priceUnit === 'LITRE'
              ? {
                  paintHex: form.surface.paintHex,
                  paintCode: form.surface.paintCode,
                  coverageM2PerLitre: form.surface.coverageM2PerLitre,
                  coats: form.surface.coats,
                }
              : {
                  // CV2-18: empty input clears the override (null), it is never sent as 0.
                  wastePct: form.surface.wastePct ?? null,
                  packM2: form.surface.packM2 ?? null,
                }),
          }
        : undefined,
    // CV2-16g1b-1a-i: only the vendor-writable fields (never `productId` or the importer-only `slideMode` the row was hydrated with).
    opening: form.kind === 'OBJECT' ? (form.opening ? openingSpecBody(form.opening) : null) : undefined,
    // CV2-21: only a perde OBJECT sends the type field (an unset choice removes it). Elsewhere it is left out, so a row kept from an
    // earlier perde category is never touched (R8 option a).
    curtain: form.kind === 'OBJECT' && isCurtain ? (form.curtainType ? { curtainType: form.curtainType } : null) : undefined,
    // S7-02 (Işık-2): only lighting OBJECT products send lightSpec; omitted when fixtureType is NONE.
    lightSpec:
      form.kind === 'OBJECT' && form.fixtureType !== 'NONE'
        ? (() => {
            const lp = form.lightProfile;
            const lightType = lp.lightType || null;
            const profileId = lp.profileId || null;
            const lumens = lp.lumens.trim() ? Number(lp.lumens) : null;
            const cct = lp.cct.trim() ? Number(lp.cct) : null;
            return lightType === null && profileId === null && lumens === null && cct === null
              ? null
              : { lightType, profileId, lumens, cct };
          })()
        : undefined,
    name: form.name.trim(),
    description: form.description.trim() || undefined,
    categoryId: form.categoryId,
    price: Number(form.price),
    width: Number(form.widthCm) / 100,
    depth: Number(form.depthCm) / 100,
    height: Number(form.heightCm) / 100,
    anchorType: form.anchorType,
    fixtureType: form.fixtureType,
    materials: form.materials,
    colours: form.colours,
    styleTags: form.styleTags,
    externalUrl: form.externalUrl.trim() || undefined,
    brand: form.brand.trim() || undefined,
    sku: form.sku.trim() || undefined,
    variants: form.variants.map((variant) => ({
      id: variant.id,
      name: variant.name.trim(),
      type: variant.type,
      value: variant.value.trim(),
      priceDelta: Number(variant.priceDelta ?? 0),
      available: variant.available ?? true,
      sku: variant.sku?.trim() || undefined,
      stock: variant.stock ?? undefined,
      minStock: variant.minStock ?? undefined,
      leadTimeDays: variant.leadTimeDays ?? undefined,
    })),
    isBundle: form.isBundle,
    bundleMembers: form.isBundle ? bundleMembersFromForm(form.bundleMembers) : [],
    ...(samples ? { offersSamples: form.offersSamples } : {}),
  };
}

/** The API's limit of pieces in a set (OC-42). */
const MAX_BUNDLE_MEMBERS = 40;

/** One entry per placed piece (a product may repeat, OC-42); empty rows are dropped. */
function bundleMembersFromForm(members: BundleMemberFormInput[]): BundleMemberInput[] {
  const result: BundleMemberInput[] = [];
  for (const member of members) {
    if (!member.productId) continue;
    result.push({
      productId: member.productId,
      offsetX: Number(member.offsetXCm || 0) / 100,
      offsetY: Number(member.offsetYCm || 0) / 100,
      offsetZ: Number(member.offsetZCm || 0) / 100,
      rotationDelta: (Number(member.rotationDeltaDeg || 0) * Math.PI) / 180,
    });
  }
  return result;
}

export function VendorProductEditPage() {
  const { id } = useParams<{ id: string }>();
  const editing = Boolean(id);
  const { t } = useTranslation();
  const navigate = useNavigate();
  // CV2-16a: the sparse tree, so a vendor can pick a new category before it holds the 2 cards that make it public.
  const categories = useCategoryTree({ sparse: true });
  const product = useVendorProduct(id);
  const create = useCreateProduct();
  const update = useUpdateProduct();
  const { canWrite, canPublish } = useVendorAccess();
  const activate = useActivateProduct();
  const upload = useUploadProductImage();
  const reorder = useReorderImages();
  const deleteImage = useDeleteImage();
  const assets = useVendorAssets(id);
  const uploadAsset = useUploadAsset();
  const makeAssetCurrent = useMakeAssetCurrent();
  const [form, setForm] = useState<ProductFormState>(emptyForm);
  const [errors, setErrors] = useState<FormErrors>({});
  const [serverError, setServerError] = useState<unknown>();
  const [saveStatus, setSaveStatus] = useState('');
  const [tab, setTab] = useState<EditorTab>('basic');
  const [listingDraft, setListingDraft] = useState<{ productId: string | undefined; draft: ListingDraft } | null>(null);
  const [uploadStates, setUploadStates] = useState<Record<string, UploadState>>({});
  const [assetUploadState, setAssetUploadState] = useState<UploadState | null>(null);
  const [assetError, setAssetError] = useState<unknown>();
  const hydratedId = useRef<string | null>(null);

  useEffect(() => {
    if (!id || !product.data || !categories.data || hydratedId.current === id) return;
    const value = product.data;
    setForm({
      kind: value.kind ?? 'OBJECT',
      surface: value.surface ?? defaultSurface(),
      opening: value.opening ?? undefined,
      curtainType: value.curtain?.curtainType ?? '',
      name: value.name,
      description: value.description ?? '',
      categoryId: value.categoryId,
      categoryPath: findCategoryPath(categories.data, value.categoryId) ?? [],
      price: String(value.price),
      widthCm: String(Math.round(value.width * 10000) / 100),
      depthCm: String(Math.round(value.depth * 10000) / 100),
      heightCm: String(Math.round(value.height * 10000) / 100),
      anchorType: value.anchorType,
      fixtureType: value.fixtureType ?? 'NONE',
      lightProfile: {
        lightType: value.lightSpec?.lightType ?? '',
        profileId: value.lightSpec?.profileId ?? '',
        lumens: value.lightSpec?.lumens != null ? String(value.lightSpec.lumens) : '',
        cct: value.lightSpec?.cct != null ? String(value.lightSpec.cct) : '',
      },
      materials: value.materials ?? [],
      colours: value.colours ?? [],
      styleTags: value.styleTags ?? [],
      externalUrl: value.externalUrl ?? '',
      brand: value.brand ?? '',
      sku: value.sku ?? '',
      variants: value.variants.map((variant) => ({ ...variant })),
      isBundle: value.isBundle,
      bundleMembers: value.bundleMembers.map((member) => ({
        productId: member.product.id,
        offsetXCm: String(Math.round(member.offsetX * 10000) / 100),
        offsetYCm: String(Math.round(member.offsetY * 10000) / 100),
        offsetZCm: String(Math.round(member.offsetZ * 10000) / 100),
        rotationDeltaDeg: String(Math.round(((member.rotationDelta * 180) / Math.PI) * 100) / 100),
      })),
      offersSamples: value.offersSamples ?? false,
    });
    hydratedId.current = id;
  }, [categories.data, id, product.data]);

  // The vendor's own other products, for the bundle member picker — bundles and this product
  // itself are excluded (no nested bundles, no self-reference).
  const ownProducts = useVendorProducts({ pageSize: 100 });
  const bundleCandidates = (ownProducts.data?.items ?? []).filter(
    (p) => !p.isBundle && p.id !== id,
  );

  // OC-43: the saving customers will see, for the prices and pieces on the screen (saved or not).
  const offerPreview = form.isBundle
    ? setOfferPreview({
        price: form.price,
        hasVariants: form.variants.length > 0,
        memberIds: form.bundleMembers.flatMap((m) => (m.productId ? [m.productId] : [])),
        piecePrice: (productId) => {
          // The list holds the newest 100 products; the detail knows the saved pieces beyond them. Null is an answer, undefined is not.
          const listed = ownProducts.data?.items.find((p) => p.id === productId)?.setPiecePrice;
          return listed === undefined ? product.data?.setPiecePrices?.[productId] : listed;
        },
        storeApproved: canPublish,
        published: product.data?.status === 'ACTIVE' && !product.data.takenDownAt,
      })
    : null;

  // PRO-V1-25: a bundle has no samples of its own.
  const showSamples = ownProducts.data?.features?.sampleRequests === true && !form.isBundle;

  const rootCategory = categories.data
    ? nodeAtPath(categories.data, form.categoryPath, 0)
    : undefined;
  const leafCategory =
    categories.data && form.categoryPath.length
      ? nodeAtPath(categories.data, form.categoryPath, form.categoryPath.length - 1)
      : undefined;
  // CV2-21: the type field belongs to the perde leaf only (stor and jaluzi have their own categories).
  const isCurtain = form.kind === 'OBJECT' && leafCategory?.slug === 'perde';
  const showFixture =
    rootCategory?.slug === 'aydinlatma' ||
    form.anchorType === 'CEILING' ||
    form.anchorType === 'WALL';
  // A surface finish is picked from the Yüzey Malzemeleri subtree only (kind-aware picker).
  const categoryTree = categoryTreeForKind(categories.data ?? [], form.kind);
  const visibleCategoryLevels = categoryLevels(categoryTree, form.categoryPath);
  const busy = create.isPending || update.isPending || activate.isPending;

  const validate = (publish = false): boolean => {
    const next: FormErrors = {};
    const nameLength = form.name.trim().length;
    if (nameLength < 2 || nameLength > 140) next.name = t('vendorProducts.validation.name');
    if (form.description.length > 4000)
      next.description = t('vendorProducts.validation.description');
    if (!form.categoryId) next.categoryId = t('vendorProducts.validation.category');
    const price = Number(form.price);
    if (!form.price || !Number.isFinite(price) || price < 0 || price > 10_000_000)
      next.price = t('vendorProducts.validation.price');
    (['widthCm', 'depthCm', 'heightCm'] as const).forEach((field) => {
      const value = Number(form[field]);
      if (!form[field] || !Number.isFinite(value) || value < 1 || value > 2000)
        next[field] = t('vendorProducts.validation.dimension');
    });
    if (form.externalUrl) {
      try {
        const parsed = new URL(form.externalUrl);
        if (!['http:', 'https:'].includes(parsed.protocol))
          next.externalUrl = t('vendorProducts.validation.url');
      } catch {
        next.externalUrl = t('vendorProducts.validation.url');
      }
    }
    if (
      form.kind === 'OBJECT' &&
      form.opening &&
      Object.keys(
        openingSpecProblems(form.opening, { width: positiveMetres(form.widthCm), height: positiveMetres(form.heightCm) }),
      ).length
    )
      next.opening = t('surfaceProducts.openingInvalid');
    // CV2-21 (R8): a type is required to publish a curtain; a draft may stay untyped, and an ACTIVE untyped listing stays editable
    // (the API returns early for an already ACTIVE listing, so its re-publish is not gated here either).
    if (publish && isCurtain && !form.curtainType && product.data?.status !== 'ACTIVE') next.curtainType = t('vendorProducts.validation.curtainType');
    if (form.kind === 'SURFACE' && Object.keys(surfaceWasteProblems(form.surface)).length)
      next.surface = t('surfaceProducts.wasteRange');
    if (form.materials.length > 12) next.materials = t('vendorProducts.validation.chips');
    if (form.colours.length > 12) next.colours = t('vendorProducts.validation.chips');
    if (form.styleTags.length > 12) next.styleTags = t('vendorProducts.validation.chips');
    if (form.variants.length > 24) next.variants = t('vendorProducts.validation.variantsLimit');
    if (form.isBundle && bundleMembersFromForm(form.bundleMembers).length === 0) {
      next.bundleMembers = t('vendorProducts.validation.bundleMembersRequired');
    }
    if (form.isBundle && form.bundleMembers.length > MAX_BUNDLE_MEMBERS) next.bundleMembers = t('vendorProducts.validation.bundleMembersLimit');
    form.variants.forEach((variant, index) => {
      if (
        !variant.name.trim() ||
        variant.name.trim().length > 80 ||
        !variant.value.trim() ||
        variant.value.trim().length > 120 ||
        !Number.isFinite(Number(variant.priceDelta ?? 0))
      ) {
        next[`variant-${index}`] = t('vendorProducts.validation.variant');
      } else if (!next.price && Number(variant.priceDelta ?? 0) < -price) {
        // The variant is sold at the product price plus this difference; the server refuses less than zero as well.
        next[`variant-price-${index}`] = t('vendorProducts.validation.variantPrice', { amount: priceFormat('TRY', price)(-price) });
      }
    });
    setErrors(next);
    const firstError = Object.keys(next)[0];
    if (firstError) {
      const key = firstError.startsWith('variant-') ? 'variants' : (firstError as keyof ProductFormState);
      setTab(FIELD_TAB[key] ?? 'basic');
    }
    return Object.keys(next).length === 0;
  };

  const mapServerErrors = (error: unknown) => {
    // CV2-21: the API refuses to activate a perde without a type (it checks the stored row), shown next to the field.
    if (isApiError(error) && error.code === 'CURTAIN_TYPE_REQUIRED') {
      setErrors((current) => ({ ...current, curtainType: t('vendorProducts.validation.curtainType') }));
      return;
    }
    if (!isApiError(error) || error.code !== 'VALIDATION_FAILED' || !Array.isArray(error.details))
      return;
    const fields: (keyof ProductFormState)[] = [
      'name',
      'description',
      'categoryId',
      'price',
      'widthCm',
      'depthCm',
      'heightCm',
      'anchorType',
      'fixtureType',
      'materials',
      'colours',
      'styleTags',
      'externalUrl',
      'brand',
      'sku',
      'variants',
    ];
    const aliases: Partial<Record<keyof ProductFormState, string>> = {
      widthCm: 'width',
      depthCm: 'depth',
      heightCm: 'height',
    };
    const mapped: FormErrors = {};
    for (const field of fields) {
      const apiField = aliases[field] ?? field;
      const detail = error.details.find(
        (item) => typeof item === 'string' && item.toLowerCase().includes(apiField.toLowerCase()),
      );
      if (typeof detail === 'string') mapped[field] = detail;
    }
    setErrors((current) => ({ ...current, ...mapped }));
  };

  const save = async (publish: boolean) => {
    setServerError(undefined);
    setSaveStatus('');
    if (!validate(publish)) return;
    try {
      const input = inputFromForm(
        {
          ...form,
          fixtureType: showFixture ? form.fixtureType : 'NONE',
        },
        isCurtain,
        showSamples,
      );
      const saved = id ? await update.mutateAsync({ id, input }) : await create.mutateAsync(input);
      if (id) {
        setForm((current) => ({
          ...current,
          variants: saved.variants.map((variant) => ({ ...variant })),
        }));
      }
      if (publish) {
        if (saved.images.length === 0) {
          setErrors((current) => ({
            ...current,
            form: t('vendorProducts.validation.photoRequired'),
          }));
          if (!id) navigate(`/vendor/products/${saved.id}`, { replace: true });
          return;
        }
        await activate.mutateAsync(saved.id);
        navigate('/vendor/products');
        return;
      }
      setSaveStatus(t('vendorProducts.form.saved'));
      if (!id) navigate(`/vendor/products/${saved.id}`, { replace: true });
    } catch (error) {
      setServerError(error);
      mapServerErrors(error);
    }
  };

  const setField = <K extends keyof ProductFormState>(field: K, value: ProductFormState[K]) => {
    setForm((current) => ({ ...current, [field]: value }));
    // The opening spec's "net ölçü ≤ dış ölçü" error depends on the outer size, so retyping it clears that error too.
    const stale = field === 'widthCm' || field === 'heightCm' ? { opening: undefined } : {};
    // A variant's price error depends on the product price and on the list the variants are in.
    const judgedVariants = field === 'price' || field === 'variants';
    setErrors((current) => ({
      ...(judgedVariants ? Object.fromEntries(Object.entries(current).filter(([key]) => !key.startsWith('variant-price-'))) : current),
      ...stale,
      [field]: undefined,
      form: undefined,
    }));
    setSaveStatus('');
  };

  const selectCategory = (level: number, categoryId: string) => {
    const nextPath = [...form.categoryPath.slice(0, level), categoryId].filter(Boolean);
    const selected =
      categoryId && categoryTree.length > 0 ? nodeAtPath(categoryTree, nextPath, level) : undefined;
    setForm((current) => ({
      ...current,
      categoryPath: nextPath,
      categoryId: selected && selected.children.length === 0 ? selected.id : '',
      opening:
        selected?.slug === 'kapi' || selected?.slug === 'pencere'
          ? { openingType: selected.slug === 'kapi' ? 'DOOR' : 'WINDOW', operation: 'SINGLE_LEAF' }
          : undefined,
      anchorType:
        selected?.slug === 'kapi' || selected?.slug === 'pencere' ? 'WALL' : current.anchorType,
    }));
    setErrors((current) => ({ ...current, categoryId: undefined }));
  };

  const addVariant = () => {
    if (form.variants.length >= 24) return;
    setField('variants', [
      ...form.variants,
      { name: '', type: 'MATERIAL', value: '', priceDelta: 0, available: true },
    ]);
  };

  const updateVariant = (index: number, patch: Partial<ProductVariantInput>) => {
    setField(
      'variants',
      form.variants.map((variant, itemIndex) =>
        itemIndex === index ? { ...variant, ...patch } : variant,
      ),
    );
    setErrors((current) => ({ ...current, [`variant-${index}`]: undefined }));
  };

  const moveVariant = (index: number, offset: -1 | 1) => {
    const target = index + offset;
    if (target < 0 || target >= form.variants.length) return;
    const next = [...form.variants];
    [next[index], next[target]] = [next[target]!, next[index]!];
    setField('variants', next);
  };

  const addBundleMember = () => {
    if (form.bundleMembers.length >= MAX_BUNDLE_MEMBERS) return;
    setField('bundleMembers', [
      ...form.bundleMembers,
      { productId: '', offsetXCm: '0', offsetYCm: '0', offsetZCm: '0', rotationDeltaDeg: '0' },
    ]);
  };

  const updateBundleMember = (index: number, patch: Partial<BundleMemberFormInput>) => {
    setField(
      'bundleMembers',
      form.bundleMembers.map((member, itemIndex) =>
        itemIndex === index ? { ...member, ...patch } : member,
      ),
    );
    setErrors((current) => ({ ...current, bundleMembers: undefined }));
  };

  const removeBundleMember = (index: number) => {
    setField(
      'bundleMembers',
      form.bundleMembers.filter((_, itemIndex) => itemIndex !== index),
    );
  };

  const processFiles = async (files: File[]) => {
    if (!id) return;
    setServerError(undefined);
    for (const file of files) {
      const key = `${file.name}-${file.lastModified}`;
      if (!IMAGE_TYPES.includes(file.type) || file.size > MAX_IMAGE_BYTES) {
        setUploadStates((current) => ({ ...current, [key]: 'error' }));
        continue;
      }
      setUploadStates((current) => ({ ...current, [key]: 'uploading' }));
      try {
        await upload.mutateAsync({ id, file });
        setUploadStates((current) => ({ ...current, [key]: 'done' }));
      } catch (error) {
        setUploadStates((current) => ({ ...current, [key]: 'error' }));
        setServerError(error);
      }
    }
    await product.refetch();
  };

  const onFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    void processFiles(files);
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    void processFiles(Array.from(event.dataTransfer.files));
  };

  const moveImage = async (images: ProductImage[], index: number, offset: -1 | 1) => {
    if (!id) return;
    const target = index + offset;
    if (target < 0 || target >= images.length) return;
    const next = [...images];
    [next[index], next[target]] = [next[target]!, next[index]!];
    try {
      await reorder.mutateAsync({ id, imageIds: next.map((image) => image.id) });
      await product.refetch();
    } catch (error) {
      setServerError(error);
    }
  };

  const removeImage = async (imageId: string) => {
    if (!id) return;
    try {
      await deleteImage.mutateAsync({ id, imageId });
      await product.refetch();
    } catch (error) {
      setServerError(error);
    }
  };

  const processAssetFile = async (file: File) => {
    if (!id) return;
    setAssetError(undefined);
    const ext = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
    if (!ASSET_EXTENSIONS.includes(ext) || file.size > MAX_ASSET_BYTES) {
      setAssetUploadState('error');
      return;
    }
    setAssetUploadState('uploading');
    try {
      await uploadAsset.mutateAsync({ id, file });
      setAssetUploadState('done');
    } catch (error) {
      setAssetUploadState('error');
      setAssetError(error);
    }
  };

  const onAssetFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (file) void processAssetFile(file);
  };

  const onAssetDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const file = event.dataTransfer.files?.[0];
    if (file) void processAssetFile(file);
  };

  if (editing && (product.isPending || categories.isPending))
    return <p className="text-ink-500">{t('common.loading')}</p>;
  if (editing && product.isError)
    return (
      <Alert tone="danger">
        {toErrorText(t, product.error)}
      </Alert>
    );

  return (
    <section className="pb-4">
      {product.data?.takenDownAt && (
        <NoticeBanner tone="danger" className="mb-5">
          {t('vendorProducts.takenDown.banner')}
          {product.data.takedownReason && (
            <span className="mt-0.5 block font-normal">
              {t('vendor.reason')}: {product.data.takedownReason}
            </span>
          )}
        </NoticeBanner>
      )}
      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <Link
            to="/vendor/products"
            className="mb-1 inline-flex items-center gap-1 text-sm text-ink-500 hover:text-ink-950"
          >
            <ArrowLeft className="size-4" aria-hidden />
            {t('common.back')}
          </Link>
          <h1 className="text-2xl font-bold tracking-tight text-ink-950">
            {editing ? t('vendorProducts.form.editTitle') : t('vendorProducts.form.newTitle')}
          </h1>
          <p className="text-sm text-ink-500">{t(`vendorProducts.tabs.${tab}Hint`)}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={!canWrite}
            loading={busy && !activate.isPending}
            onClick={() => void save(false)}
          >
            {t('vendorProducts.form.saveDraft')}
          </Button>
          <Button
            type="button"
            size="sm"
            loading={busy && activate.isPending}
            disabled={!canPublish}
            title={canPublish ? undefined : t('vendorPortal.blocked.PENDING')}
            onClick={() => void save(true)}
          >
            {t('vendorProducts.form.publish')}
          </Button>
        </div>
      </div>

      {product.data?.family && <VendorFamilyCard family={product.data.family} bundleNoteId="vendor-family-bundle-note" />}

      <div
        role="tablist"
        aria-label={t('vendorProducts.tabs.label')}
        className="mb-5 flex gap-1 overflow-x-auto rounded-2xl bg-ink-100 p-1"
      >
        {TABS.map((value) => {
          const Icon = TAB_ICONS[value];
          const active = tab === value;
          return (
            <button
              key={value}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setTab(value)}
              className={cn(
                'flex min-h-11 min-w-[8rem] flex-1 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-xl px-4 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40',
                active
                  ? 'bg-white text-ink-950 shadow-sm ring-1 ring-ink-200'
                  : 'text-ink-600 hover:bg-white/60 hover:text-ink-900',
              )}
            >
              <Icon className={cn('size-4 shrink-0', active ? 'text-emerald-600' : 'text-ink-500')} aria-hidden />
              {t(`vendorProducts.tabs.${value}`)}
            </button>
          );
        })}
      </div>
      <p className="mb-3 min-h-5 text-sm text-ink-500" role="status">
        {saveStatus}
      </p>

      <TabContext.Provider value={tab}>

      <form
        className={cn(
          'space-y-6',
          tab !== 'variants' && 'lg:columns-2 lg:gap-6 lg:space-y-0',
          !canWrite && 'opacity-60',
        )}
        inert={!canWrite}
        onSubmit={(event) => event.preventDefault()}
      >
        {(Boolean(serverError) || errors.form) && (
          <Alert tone="danger" className="mb-6 lg:[column-span:all]">
            <p>
              {errors.form ??
                (isApiError(serverError)
                  ? serverError.code === 'ASSET_IN_REVIEW'
                    ? t('vendorProducts.errors.assetInReview')
                    : toErrorText(t, serverError, 'vendorProducts')
                  : t('common.error'))}
            </p>
            {isApiError(serverError) &&
              serverError.code === 'VALIDATION_FAILED' &&
              Array.isArray(serverError.details) && (
                <ul className="mt-2 list-disc pl-5">
                  {serverError.details.map((detail, index) => (
                    <li key={index}>{String(detail)}</li>
                  ))}
                </ul>
              )}
            {isApiError(serverError) && serverError.code === 'QUOTA_EXCEEDED' && (
              <Link to="/vendor" className="mt-2 inline-block font-semibold underline">
                {t('vendorProducts.errors.upgrade')}
              </Link>
            )}
          </Alert>
        )}

        <FormSection tab="basic" title={t('surfaceProducts.kind')}>
          <fieldset className="flex flex-wrap gap-x-6 gap-y-2">
            {/* The section title already shows the label; the legend stays for screen readers. */}
            <legend className="sr-only">{t('surfaceProducts.kind')}</legend>
            {(['OBJECT', 'SURFACE'] as const).map((kind) => (
              <label key={kind} className="inline-flex min-h-11 items-center gap-2">
                <input
                  type="radio"
                  name="productKind"
                  checked={form.kind === kind}
                  // The kind is fixed at creation (D6, products_kind_immutable): only a new product may choose it.
                  disabled={Boolean(id)}
                  title={id ? t('surfaceProducts.kindLocked') : undefined}
                  onChange={() =>
                    setForm((current) =>
                      current.kind === kind
                        ? current
                        : {
                            ...current,
                            kind,
                            isBundle: false,
                            // The two kinds pick from different category subtrees, so the choice starts over.
                            categoryId: '',
                            categoryPath: [],
                            opening: undefined,
                          },
                    )
                  }
                />
                {t(`surfaceProducts.${kind}`)}
              </label>
            ))}
          </fieldset>
          {form.kind === 'SURFACE' && (
            <SurfaceSpecFields
              value={form.surface}
              onChange={(v) => setField('surface', v)}
              productId={id}
              textures={product.data?.surface}
              categorySlug={leafCategory?.slug}
            />
          )}
          {isCurtain && (
            <CurtainTypeField
              value={form.curtainType}
              onChange={(v) => setField('curtainType', v)}
              error={errors.curtainType}
            />
          )}
          {form.kind === 'OBJECT' && form.opening && (
            <>
              <OpeningSpecFields
                value={form.opening}
                onChange={(v) => setField('opening', v)}
                outer={{ width: positiveMetres(form.widthCm), height: positiveMetres(form.heightCm) }}
              />
              {errors.opening && <p className="text-sm text-danger-600">{errors.opening}</p>}
            </>
          )}
        </FormSection>
        <FormSection tab="basic" title={t('vendorProducts.form.sections.basics')}>
          <div className="grid gap-4 md:grid-cols-2">
            <Field
              className="md:col-span-2"
              label={t('vendorProducts.fields.name')}
              value={form.name}
              maxLength={140}
              error={errors.name}
              onChange={(event) => setField('name', event.target.value)}
            />
            <TextArea
              className="md:col-span-2"
              label={t('vendorProducts.fields.description')}
              value={form.description}
              maxLength={4000}
              error={errors.description}
              onChange={(event) => setField('description', event.target.value)}
            />
            <SteppedNumberField
              label={
                form.kind === 'SURFACE'
                  ? t('surfaceProducts.unitPrice', {
                      unit: form.surface.priceUnit === 'M2' ? 'm²' : t('surfaceProducts.litre'),
                    })
                  : t('vendorProducts.fields.price')
              }
              min={0}
              max={10000000}
              baseStep={100}
              fastStep={1000}
              value={form.price}
              error={errors.price}
              onValueChange={(value) => setField('price', value)}
            />
            <Field
              label={t('vendorProducts.fields.sku')}
              value={form.sku}
              maxLength={64}
              error={errors.sku}
              onChange={(event) => setField('sku', event.target.value)}
            />
            <Field
              label={t('vendorProducts.fields.brand')}
              value={form.brand}
              maxLength={120}
              error={errors.brand}
              onChange={(event) => setField('brand', event.target.value)}
            />
            <Field
              label={t('vendorProducts.fields.externalUrl')}
              type="url"
              value={form.externalUrl}
              maxLength={500}
              placeholder={t('vendorProducts.placeholders.url')}
              error={errors.externalUrl}
              onChange={(event) => setField('externalUrl', event.target.value)}
            />
          </div>
        </FormSection>

        <FormSection tab="basic" title={t('vendorProducts.form.sections.category')}>
          <div className="grid gap-4 md:grid-cols-3">
            {visibleCategoryLevels.map((options, level) => {
              return (
                <Select
                  key={level}
                  label={t(`vendorProducts.fields.categoryLevel${level + 1}`)}
                  value={form.categoryPath[level] ?? ''}
                  error={level === visibleCategoryLevels.length - 1 ? errors.categoryId : undefined}
                  disabled={level > 0 && options.length === 0}
                  onChange={(event) => selectCategory(level, event.target.value)}
                >
                  <option value="">{t('vendorProducts.placeholders.category')}</option>
                  {options.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </Select>
              );
            })}
          </div>
        </FormSection>

        <FormSection
          tab="basic"
          title={t('vendorProducts.form.sections.dimensions')}
          description={t('vendorProducts.form.dimensionsShared')}
        >
          <div className="grid gap-4 md:grid-cols-3">
            <DimensionField
              field="widthCm"
              label={t('vendorProducts.fields.width')}
              value={form.widthCm}
              error={errors.widthCm}
              onChange={setField}
            />
            <DimensionField
              field="depthCm"
              label={t('vendorProducts.fields.depth')}
              value={form.depthCm}
              error={errors.depthCm}
              onChange={setField}
            />
            <DimensionField
              field="heightCm"
              label={t('vendorProducts.fields.height')}
              value={form.heightCm}
              error={errors.heightCm}
              onChange={setField}
            />
          </div>
        </FormSection>

        <FormSection tab="basic" title={t('vendorProducts.form.sections.placement')}>
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-ink-700">
              {t('vendorProducts.fields.anchorType')}
            </legend>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {ANCHORS.map((anchor) => (
                <label
                  key={anchor}
                  className={cn(
                    'cursor-pointer rounded-xl border p-3',
                    form.anchorType === anchor
                      ? 'border-ink-950 bg-ink-50'
                      : 'border-ink-200 bg-white',
                  )}
                >
                  <span className="flex items-center gap-2 font-medium">
                    <input
                      type="radio"
                      name="anchorType"
                      value={anchor}
                      checked={form.anchorType === anchor}
                      onChange={() => setField('anchorType', anchor)}
                    />
                    {t(`vendorProducts.anchors.${anchor}.label`)}
                  </span>
                  <span className="mt-1 block pl-6 text-xs text-ink-500">
                    {t(`vendorProducts.anchors.${anchor}.hint`)}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {showFixture && (
            <>
              <Select
                className="mt-4 max-w-md"
                label={t('vendorProducts.fields.fixtureType')}
                value={form.fixtureType}
                error={errors.fixtureType}
                onChange={(event) => {
                  const nextFixture = event.target.value as FixtureType;
                  setForm((prev) => ({
                    ...prev,
                    fixtureType: nextFixture,
                    lightProfile:
                      nextFixture === prev.fixtureType
                        ? prev.lightProfile
                        : { ...prev.lightProfile, lightType: '', profileId: '' },
                  }));
                }}
              >
                {FIXTURES.map((fixture) => (
                  <option key={fixture} value={fixture}>
                    {t(`vendorProducts.fixtures.${fixture}`)}
                  </option>
                ))}
              </Select>
              {form.fixtureType !== 'NONE' && (
                <LightProfileFields
                  productId={id}
                  fixtureType={form.fixtureType}
                  categorySlug={leafCategory?.slug}
                  value={form.lightProfile}
                  customIes={product.data?.lightSpec?.customIes ?? null}
                  onChange={(lightProfile) => setField('lightProfile', lightProfile)}
                />
              )}
            </>
          )}
        </FormSection>

        <FormSection tab="basic" title={t('vendorProducts.form.sections.attributes')}>
          <div className="grid gap-4 lg:grid-cols-3">
            <ChipsInput
              label={t('vendorProducts.fields.materials')}
              hint={t('vendorProducts.form.chipHint')}
              placeholder={t('vendorProducts.placeholders.chip')}
              removeLabel={(value) => t('vendorProducts.actions.removeChip', { value })}
              values={form.materials}
              onChange={(values) => setField('materials', values)}
              error={errors.materials}
            />
            <ChipsInput
              label={t('vendorProducts.fields.colours')}
              hint={t('vendorProducts.form.chipHint')}
              placeholder={t('vendorProducts.placeholders.chip')}
              removeLabel={(value) => t('vendorProducts.actions.removeChip', { value })}
              values={form.colours}
              onChange={(values) => setField('colours', values)}
              error={errors.colours}
            />
            <ChipsInput
              label={t('vendorProducts.fields.styleTags')}
              hint={t('vendorProducts.form.chipHint')}
              placeholder={t('vendorProducts.placeholders.chip')}
              removeLabel={(value) => t('vendorProducts.actions.removeChip', { value })}
              values={form.styleTags}
              onChange={(values) => setField('styleTags', values)}
              error={errors.styleTags}
            />
          </div>
        </FormSection>

        {showSamples && (
          <FormSection tab="basic" title={t('vendorProducts.samples.title')}>
            <Checkbox
              checked={form.offersSamples}
              aria-describedby="vendor-samples-hint"
              onChange={(event) => setField('offersSamples', event.target.checked)}
            >
              {t('vendorProducts.samples.offers')}
            </Checkbox>
            <p id="vendor-samples-hint" className="mt-1 pl-7 text-sm text-ink-500">
              {t('vendorProducts.samples.hint')}
            </p>
          </FormSection>
        )}

        <VariantSummary form={form} />

        <FormSection
          tab="variants"
          title={t('vendorProducts.form.sections.bundle')}
          description={t('vendorProducts.bundle.hint')}
        >
          <label className="inline-flex items-center gap-2 text-sm font-medium text-ink-700">
            <input
              type="checkbox"
              checked={form.isBundle}
              disabled={Boolean(product.data?.family) && !form.isBundle}
              aria-describedby={product.data?.family ? 'vendor-family-bundle-note' : undefined}
              onChange={(event) => setField('isBundle', event.target.checked)}
            />
            {t('vendorProducts.bundle.isBundle')}
          </label>
          {form.isBundle && (
            <div className="mt-4 space-y-3">
              {form.bundleMembers.length === 0 ? (
                <p className="text-sm text-ink-500">{t('vendorProducts.bundle.empty')}</p>
              ) : (
                form.bundleMembers.map((member, index) => (
                  <Card key={index} className="p-3">
                    <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-[1.6fr_1fr_1fr_1fr_1fr_auto] lg:items-end">
                      <Select
                        label={t('vendorProducts.bundle.member')}
                        value={member.productId}
                        onChange={(event) =>
                          updateBundleMember(index, { productId: event.target.value })
                        }
                      >
                        <option value="">{t('vendorProducts.placeholders.category')}</option>
                        {bundleCandidates.map((candidate) => (
                          <option key={candidate.id} value={candidate.id}>
                            {candidate.name}
                          </option>
                        ))}
                      </Select>
                      <Field
                        label={t('vendorProducts.bundle.offsetX')}
                        type="number"
                        step="1"
                        value={member.offsetXCm}
                        onChange={(event) =>
                          updateBundleMember(index, { offsetXCm: event.target.value })
                        }
                      />
                      <Field
                        label={t('vendorProducts.bundle.offsetY')}
                        type="number"
                        step="1"
                        value={member.offsetYCm}
                        onChange={(event) =>
                          updateBundleMember(index, { offsetYCm: event.target.value })
                        }
                      />
                      <Field
                        label={t('vendorProducts.bundle.offsetZ')}
                        type="number"
                        step="1"
                        value={member.offsetZCm}
                        onChange={(event) =>
                          updateBundleMember(index, { offsetZCm: event.target.value })
                        }
                      />
                      <Field
                        label={t('vendorProducts.bundle.rotation')}
                        type="number"
                        step="1"
                        value={member.rotationDeltaDeg}
                        onChange={(event) =>
                          updateBundleMember(index, { rotationDeltaDeg: event.target.value })
                        }
                      />
                      <button
                        type="button"
                        aria-label={t('vendorProducts.actions.removeBundleMember')}
                        onClick={() => removeBundleMember(index)}
                        className="flex size-9 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10 lg:mb-1.5"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                  </Card>
                ))
              )}
              <Button type="button" size="sm" variant="secondary" disabled={form.bundleMembers.length >= MAX_BUNDLE_MEMBERS} onClick={addBundleMember}>
                <Plus className="size-4" aria-hidden />
                {t('vendorProducts.bundle.add')}
              </Button>
              {errors.bundleMembers && (
                <p className="text-sm text-danger-600">{errors.bundleMembers}</p>
              )}
              {offerPreview && (
                <p className="text-sm text-ink-700" data-testid="set-offer-preview">
                  {t(
                    `vendorProducts.bundle.${offerPreview.kind}`,
                    'amount' in offerPreview
                      ? { amount: priceFormat('TRY', Number(form.price), offerPreview.partsTotal)(offerPreview.amount) }
                      : {},
                  )}
                </p>
              )}
            </div>
          )}
        </FormSection>

        <FormSection
          tab="variants"
          title={t('vendorProducts.form.sections.variants')}
          description={t('vendorProducts.form.dimensionsShared')}
          action={
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={form.variants.length >= 24}
              onClick={addVariant}
            >
              <Plus className="size-4" aria-hidden />
              {t('vendorProducts.variants.add')}
            </Button>
          }
        >
          {form.variants.length === 0 ? (
            <p className="text-sm text-ink-500">{t('vendorProducts.variants.empty')}</p>
          ) : (
            <div className="space-y-3">
              {form.variants.map((variant, index) => (
                <Card key={variant.id ?? index} className="p-3">
                  <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-[1.4fr_1fr_1.2fr_1fr_auto] lg:items-end">
                    <Field
                      label={t('vendorProducts.variants.name')}
                      value={variant.name}
                      maxLength={80}
                      onChange={(event) => updateVariant(index, { name: event.target.value })}
                    />
                    <Select
                      label={t('vendorProducts.variants.type')}
                      value={variant.type}
                      onChange={(event) => {
                        const type = event.target.value as VariantType;
                        updateVariant(index, {
                          type,
                          value:
                            type === 'COLOUR' && !variant.value.startsWith('#')
                              ? '#000000'
                              : variant.value,
                        });
                      }}
                    >
                      {VARIANT_TYPES.map((type) => (
                        <option key={type} value={type}>
                          {t(`vendorProducts.variantTypes.${type}`)}
                        </option>
                      ))}
                    </Select>
                    {variant.type === 'COLOUR' ? (
                      <Field
                        label={t('vendorProducts.variants.value')}
                        type="color"
                        value={variant.value.startsWith('#') ? variant.value : '#000000'}
                        onChange={(event) => updateVariant(index, { value: event.target.value })}
                      />
                    ) : (
                      <Field
                        label={t('vendorProducts.variants.value')}
                        value={variant.value}
                        maxLength={120}
                        onChange={(event) => updateVariant(index, { value: event.target.value })}
                      />
                    )}
                    <Field
                      label={t('vendorProducts.variants.priceDelta')}
                      type="number"
                      inputMode="decimal"
                      step="1"
                      value={variant.priceDelta ?? 0}
                      error={errors[`variant-price-${index}`]}
                      onChange={(event) =>
                        updateVariant(index, {
                          priceDelta: event.target.value === '' ? 0 : Number(event.target.value),
                        })
                      }
                    />
                    <div className="flex items-center justify-between gap-1 lg:pb-1.5">
                      <label className="mr-2 inline-flex items-center gap-2 text-sm text-ink-700">
                        <input
                          type="checkbox"
                          checked={variant.available ?? true}
                          onChange={(event) =>
                            updateVariant(index, { available: event.target.checked })
                          }
                        />
                        {t('vendorProducts.variants.available')}
                      </label>
                      <button
                        type="button"
                        disabled={index === 0}
                        aria-label={t('vendorProducts.actions.moveUp')}
                        onClick={() => moveVariant(index, -1)}
                        className="flex size-9 items-center justify-center rounded-lg hover:bg-ink-100 disabled:opacity-30"
                      >
                        <ArrowUp className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        disabled={index === form.variants.length - 1}
                        aria-label={t('vendorProducts.actions.moveDown')}
                        onClick={() => moveVariant(index, 1)}
                        className="flex size-9 items-center justify-center rounded-lg hover:bg-ink-100 disabled:opacity-30"
                      >
                        <ArrowDown className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={t('vendorProducts.actions.removeVariant')}
                        onClick={() =>
                          setField(
                            'variants',
                            form.variants.filter((_, itemIndex) => itemIndex !== index),
                          )
                        }
                        className="flex size-9 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10"
                      >
                        <Trash2 className="size-4" aria-hidden />
                      </button>
                    </div>
                  </div>
                  <div className="mt-3 grid gap-3 md:grid-cols-3">
                    <Field
                      label={t('vendorProducts.variants.sku')}
                      value={variant.sku ?? ''}
                      maxLength={64}
                      onChange={(event) => updateVariant(index, { sku: event.target.value })}
                    />
                    <Field
                      label={t('vendorProducts.variants.stock')}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={1}
                      value={variant.stock ?? ''}
                      onChange={(event) =>
                        updateVariant(index, {
                          stock: event.target.value === '' ? null : Math.max(0, Math.trunc(Number(event.target.value))),
                        })
                      }
                    />
                    <Field
                      label={t('vendorProducts.variants.leadTime')}
                      type="number"
                      inputMode="numeric"
                      min={0}
                      max={365}
                      step={1}
                      value={variant.leadTimeDays ?? ''}
                      onChange={(event) =>
                        updateVariant(index, {
                          leadTimeDays: event.target.value === '' ? null : Math.max(0, Math.trunc(Number(event.target.value))),
                        })
                      }
                    />
                  </div>
                  {errors[`variant-${index}`] && (
                    <p className="mt-2 text-sm text-danger-600">{errors[`variant-${index}`]}</p>
                  )}
                </Card>
              ))}
            </div>
          )}
          {errors.variants && <p className="mt-2 text-sm text-danger-600">{errors.variants}</p>}
        </FormSection>

        <FormSection
          tab="media"
          title={t('vendorProducts.form.sections.photos')}
          description={
            editing ? t('vendorProducts.photos.publishHint') : t('vendorProducts.photos.saveFirst')
          }
        >
          {editing && (
            <>
              <div
                onDragOver={(event) => event.preventDefault()}
                onDrop={onDrop}
                className="rounded-xl border-2 border-dashed border-ink-300 bg-ink-50 p-6 text-center"
              >
                <ImagePlus className="mx-auto size-7 text-ink-500" aria-hidden />
                <p className="mt-2 text-sm text-ink-700">{t('vendorProducts.photos.drop')}</p>
                <label
                  htmlFor="product-photo-upload"
                  className="mt-3 inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-ink-300 bg-white px-3 text-sm font-semibold hover:bg-ink-100"
                >
                  <Upload className="size-4" aria-hidden />
                  {t('vendorProducts.photos.choose')}
                </label>
                <input
                  id="product-photo-upload"
                  className="sr-only"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  onChange={onFiles}
                />
              </div>
              {Object.keys(uploadStates).length > 0 && (
                <div className="mt-3 space-y-1" aria-live="polite">
                  {Object.entries(uploadStates).map(([name, state]) => (
                    <p
                      key={name}
                      className={cn(
                        'text-sm',
                        state === 'error' ? 'text-danger-600' : 'text-ink-500',
                      )}
                    >
                      {t('vendorProducts.photos.fileState', {
                        name: name.split('-').slice(0, -1).join('-'),
                        state: t(`vendorProducts.photos.states.${state}`),
                      })}
                    </p>
                  ))}
                </div>
              )}
              <PhotoGrid
                images={product.data?.images ?? []}
                busy={reorder.isPending || deleteImage.isPending}
                onMove={(index, offset) =>
                  void moveImage(product.data?.images ?? [], index, offset)
                }
                onDelete={(imageId) => void removeImage(imageId)}
              />
            </>
          )}
        </FormSection>

        {form.kind === 'OBJECT' && (
        <FormSection
          tab="media"
          title={t('vendorProducts.form.sections.asset')}
          description={editing ? t('vendorProducts.asset.hint') : t('vendorProducts.asset.saveFirst')}
          action={
            editing ? (
              <Link
                to={`/vendor/products/${id}/model`}
                className="text-sm font-semibold text-emerald-600 hover:underline"
              >
                {t('vendorProducts.asset.lifecycle')}
              </Link>
            ) : undefined
          }
        >
          {editing ? (
            <>
              <VendorModelLine productId={id} />
              <div
                onDragOver={(event) => event.preventDefault()}
                onDrop={onAssetDrop}
                className="rounded-xl border-2 border-dashed border-ink-300 bg-ink-50 p-6 text-center"
              >
                <Box className="mx-auto size-7 text-ink-500" aria-hidden />
                <p className="mt-2 text-sm text-ink-700">{t('vendorProducts.asset.drop')}</p>
                <label
                  htmlFor="product-asset-upload"
                  className="mt-3 inline-flex h-10 cursor-pointer items-center gap-2 rounded-xl border border-ink-300 bg-white px-3 text-sm font-semibold hover:bg-ink-100"
                >
                  <Upload className="size-4" aria-hidden />
                  {t('vendorProducts.asset.choose')}
                </label>
                <input
                  id="product-asset-upload"
                  className="sr-only"
                  type="file"
                  accept=".glb,.gltf,.obj,.fbx"
                  onChange={onAssetFile}
                />
                <p className="mt-2 text-xs text-ink-500">{t('vendorProducts.asset.formats')}</p>
              </div>
              {assetUploadState && (
                <p
                  className={cn(
                    'mt-3 text-sm',
                    assetUploadState === 'error' ? 'text-danger-600' : 'text-ink-500',
                  )}
                  aria-live="polite"
                >
                  {assetUploadState === 'error'
                    ? isApiError(assetError)
                      ? toErrorText(t, assetError, 'vendorProducts')
                      : t('vendorProducts.asset.invalidFile')
                    : t(`vendorProducts.photos.states.${assetUploadState}`)}
                </p>
              )}
              <AssetList
                assets={vendorVisibleAssets(assets.data?.assets ?? [])}
                busy={makeAssetCurrent.isPending}
                onMakeCurrent={(assetId) =>
                  id && void makeAssetCurrent.mutateAsync({ id, assetId })
                }
              />
            </>
          ) : (
            <Card className="border-dashed bg-ink-50 p-5 text-sm text-ink-500">
              {t('vendorProducts.asset.saveFirst')}
            </Card>
          )}
        </FormSection>
        )}

        {tab === 'ai' && (
          <VendorListingAssistant
            key={id ?? 'new'}
            productId={id}
            draft={listingDraft && listingDraft.productId === id ? listingDraft.draft : null}
            onDraft={(draft) => setListingDraft({ productId: id, draft })}
            onApplyDescription={(description) => setField('description', description)}
            onApplyTags={(tags) => {
              setField('materials', tags.materials);
              setField('colours', tags.colours);
              setField('styleTags', tags.styleTags);
            }}
          />
        )}
        {tab === 'preview' && (
          <ProductPreview
            form={form}
            imageUrl={product.data?.images[0]?.url}
            categoryNames={
              categories.data
                ? form.categoryPath.map(
                    (_, level) => nodeAtPath(categories.data!, form.categoryPath, level)?.name ?? '',
                  )
                : []
            }
          />
        )}
      </form>
      </TabContext.Provider>
    </section>
  );
}

function FormSection({
  tab,
  title,
  description,
  action,
  children,
}: {
  tab: EditorTab;
  title: string;
  description?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  const active = useContext(TabContext);
  if (active !== tab) return null;
  return (
    <section className="mb-6 break-inside-avoid">
      {/* The title sits in the card's own header so each section reads as one block, not a caption above a box. */}
      <Card className="overflow-hidden p-0">
        <div className="flex items-start justify-between gap-3 border-b border-ink-200 bg-ink-50 px-4 py-3">
          <div>
            <h2 className="text-base font-semibold text-ink-950">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-ink-500">{description}</p>}
          </div>
          {action}
        </div>
        <div className="p-4">{children}</div>
      </Card>
    </section>
  );
}

function DimensionField({
  field,
  label,
  value,
  error,
  onChange,
}: {
  field: 'widthCm' | 'depthCm' | 'heightCm';
  label: string;
  value: string;
  error?: string;
  onChange: <K extends keyof ProductFormState>(field: K, value: ProductFormState[K]) => void;
}) {
  const { t } = useTranslation();
  const preview =
    value && Number.isFinite(Number(value))
      ? t('vendorProducts.form.metresPreview', { value: (Number(value) / 100).toFixed(2) })
      : undefined;
  return (
    <Field
      label={label}
      type="number"
      inputMode="decimal"
      min="1"
      max="2000"
      step="0.1"
      value={value}
      hint={preview}
      error={error}
      onChange={(event) => onChange(field, event.target.value)}
    />
  );
}

function PhotoGrid({
  images,
  busy,
  onMove,
  onDelete,
}: {
  images: ProductImage[];
  busy: boolean;
  onMove: (index: number, offset: -1 | 1) => void;
  onDelete: (imageId: string) => void;
}) {
  const { t } = useTranslation();
  if (images.length === 0)
    return <p className="mt-4 text-sm text-ink-500">{t('vendorProducts.photos.empty')}</p>;
  return (
    <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {images.map((image, index) => (
        <div key={image.id} className="overflow-hidden rounded-xl border border-ink-200 bg-white">
          <img
            src={image.url}
            alt={t('vendorProducts.photos.imageAlt', { number: index + 1 })}
            className="aspect-square w-full object-cover"
          />
          <div className="flex justify-center gap-1 p-1">
            <button
              type="button"
              disabled={busy || index === 0}
              aria-label={t('vendorProducts.actions.moveLeft')}
              onClick={() => onMove(index, -1)}
              className="flex size-9 items-center justify-center rounded-lg hover:bg-ink-100 disabled:opacity-30"
            >
              <ArrowLeft className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              disabled={busy || index === images.length - 1}
              aria-label={t('vendorProducts.actions.moveRight')}
              onClick={() => onMove(index, 1)}
              className="flex size-9 items-center justify-center rounded-lg hover:bg-ink-100 disabled:opacity-30"
            >
              <ArrowRight className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              disabled={busy}
              aria-label={t('vendorProducts.actions.deletePhoto')}
              onClick={() => onDelete(image.id)}
              className="flex size-9 items-center justify-center rounded-lg text-danger-600 hover:bg-danger-600/10 disabled:opacity-30"
            >
              <Trash2 className="size-4" aria-hidden />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

function AssetList({
  assets,
  busy,
  onMakeCurrent,
}: {
  assets: VendorAsset[];
  busy: boolean;
  onMakeCurrent: (assetId: string) => void;
}) {
  const { t } = useTranslation();
  if (assets.length === 0)
    return <p className="mt-4 text-sm text-ink-500">{t('vendorProducts.asset.empty')}</p>;
  return (
    <div className="mt-4 space-y-2">
      {assets.map((asset) => (
        <Card key={asset.id} className="flex flex-wrap items-center gap-3 p-3">
          <Box className="size-8 shrink-0 text-ink-400" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-ink-900">
              {t('vendorProducts.asset.version', { version: asset.version })}
              {asset.isCurrent && (
                <span className="ml-2 rounded-full bg-emerald-600/10 px-2 py-0.5 text-xs font-semibold text-emerald-600">
                  {t('vendorProducts.asset.current')}
                </span>
              )}
            </p>
            <p className="text-xs text-ink-500">
              {asset.sourceFormat} · {formatFileSize(asset.fileSize)} ·{' '}
              {t(`vendorProducts.asset.${asset.status}`)}
            </p>
            {asset.status === 'REJECTED' && asset.rejectionReason && (
              <p className="mt-1 text-xs text-danger-600">{assetReasonText(t, asset.rejectionReason)}</p>
            )}
          </div>
          {asset.status === 'VALIDATED' && !asset.isCurrent && (
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => onMakeCurrent(asset.id)}
            >
              <RotateCcw className="size-4" aria-hidden />
              {t('vendorProducts.asset.makeCurrent')}
            </Button>
          )}
        </Card>
      ))}
    </div>
  );
}

/** V07 header strip: how many options and active SKUs the product has. */
function VariantSummary({ form }: { form: ProductFormState }) {
  const { t } = useTranslation();
  const active = useContext(TabContext);
  if (active !== 'variants') return null;
  const enabled = form.variants.filter((variant) => variant.available ?? true).length;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-ink-200 bg-white p-3">
      <span className="rounded-[9px] bg-emerald-100 px-4 py-2 text-[13px] font-semibold text-emerald-600">
        {form.variants.length > 0
          ? t('vendorProducts.variants.hasVariants')
          : t('vendorProducts.variants.noVariants')}
      </span>
      <span className="text-[13px] font-medium text-ink-700">
        {t('vendorProducts.variants.summary', { count: form.variants.length, active: enabled })}
      </span>
    </div>
  );
}

/** Önizleme tab: the listing as customers will see it, from the unsaved form values. */
function ProductPreview({
  form,
  imageUrl,
  categoryNames,
}: {
  form: ProductFormState;
  imageUrl?: string;
  categoryNames: string[];
}) {
  const { t } = useTranslation();
  const price = Number(form.price);
  return (
    <Card className="grid gap-6 p-5 md:grid-cols-[minmax(0,320px)_1fr] lg:[column-span:all]">
      <div className="flex aspect-[4/3] items-center justify-center overflow-hidden rounded-xl bg-ink-100">
        {imageUrl ? (
          <img src={imageUrl} alt="" className="size-full object-cover" />
        ) : (
          <Box className="size-8 text-ink-300" aria-hidden />
        )}
      </div>
      <div className="min-w-0 space-y-3">
        <p className="text-xs text-ink-500">{categoryNames.filter(Boolean).join(' / ')}</p>
        <h2 className="text-xl font-semibold">{form.name || t('vendorProducts.preview.untitled')}</h2>
        {form.brand && <p className="text-sm text-ink-500">{form.brand}</p>}
        <p className="text-lg font-semibold">
          {Number.isFinite(price) && form.price ? formatPrice(price, 'TRY') : '—'}
        </p>
        {form.description && (
          <p className="whitespace-pre-line text-sm text-ink-700">{form.description}</p>
        )}
        <p className="text-xs text-ink-500">
          {t('vendorProducts.preview.size', {
            w: form.widthCm || '–',
            d: form.depthCm || '–',
            h: form.heightCm || '–',
          })}
          {form.sku ? ` · ${form.sku}` : ''}
        </p>
        {form.variants.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {form.variants.map((variant, index) => (
              <li
                key={variant.id ?? index}
                className="rounded-full border border-ink-200 px-3 py-1 text-xs text-ink-700"
              >
                {variant.name || '—'}
                {variant.priceDelta
                  ? ` (${variant.priceDelta > 0 ? '+' : ''}${variant.priceDelta})`
                  : ''}
              </li>
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}
