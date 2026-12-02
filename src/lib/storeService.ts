import {
  db,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  collection,
  handleFirestoreError,
  OperationType
} from './firebase';
import {
  INITIAL_PRODUCTS,
  INITIAL_CATEGORIES,
  INITIAL_SETTINGS,
  INITIAL_COUPONS,
  INITIAL_FREEBIES,
  INITIAL_BLOG_POSTS,
  DEFAULT_CATEGORY_FILTERS,
  DEFAULT_FRAGRANCE_OPTIONS,
  DEFAULT_PACKAGING_PRESETS
} from './initialData';
import {
  Product,
  Category,
  Coupon,
  Freebie,
  GeneralSettings,
  CategoryFilterConfig,
  OrderEnquiry,
  BulkEnquiry,
  AnalyticsEvent,
  BlogPost
} from '../types';
import {
  resolveAssetUrl,
  getImageAssetUrl,
  normalizeAssetPath,
  normalizeBrandLogoPath
} from './imageAsset';

export { resolveAssetUrl, getImageAssetUrl, normalizeAssetPath, normalizeBrandLogoPath };

const SETTINGS_DOC_PATH = 'settings/general';
const LOCAL_PRODUCTS_KEY = 'wiz_stored_products';
const LOCAL_DELETED_PRODUCTS_KEY = 'wiz_deleted_products';
const LOCAL_CATEGORIES_KEY = 'wiz_stored_categories';
const LOCAL_DELETED_CATEGORIES_KEY = 'wiz_deleted_categories';
const LOCAL_COUPONS_KEY = 'wiz_stored_coupons';
const LOCAL_DELETED_COUPONS_KEY = 'wiz_deleted_coupons';
const LOCAL_FREEBIES_KEY = 'wiz_stored_freebies';
const LOCAL_DELETED_FREEBIES_KEY = 'wiz_deleted_freebies';
const LOCAL_SETTINGS_KEY = 'wiz_stored_settings';
const LOCAL_BLOGS_KEY = 'wiz_blog_posts_v3';
const LOCAL_LEGACY_BLOGS_KEY = 'wiz_blog_posts_v2';
const LOCAL_DELETED_BLOGS_KEY = 'wiz_deleted_blogs';

/**
 * Recursively cleans any object to eliminate `undefined` fields.
 * Firestore setDoc / updateDoc rejects undefined values with
 * "Unsupported field value: undefined".
 */
export function cleanFirestoreData<T>(obj: T): T {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) {
    return obj
      .filter((item) => item !== undefined)
      .map((item) => cleanFirestoreData(item)) as unknown as T;
  }
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const cleaned: Record<string, any> = {};
    for (const [key, val] of Object.entries(obj)) {
      if (val !== undefined) {
        cleaned[key] = cleanFirestoreData(val);
      }
    }
    return cleaned as T;
  }
  return obj;
}

export function resolveCategorySlug(categoryOrSlug?: string): string {
  const raw = (categoryOrSlug || '').toLowerCase().trim();
  if (!raw) return '';
  if (raw === 'dish cleaner' || raw === 'dish wash' || raw === 'dishwash' || raw === 'dish-cleaner' || raw === 'dish-wash') {
    return 'dishwash';
  }
  if (raw === 'hand wash' || raw === 'handwash') return 'handwash';
  if (raw === 'hand sanitizer' || raw === 'hand-sanitizer') return 'hand-sanitizer';
  if (raw === 'wet wipes' || raw === 'wet-wipes') return 'wet-wipes';
  if (raw === 'body wash' || raw === 'bodywash') return 'bodywash';
  if (raw === 'floor cleaner' || raw === 'floor-cleaner') return 'floor-cleaner';
  if (raw === 'glass cleaner' || raw === 'glass-cleaner') return 'glass-cleaner';
  if (raw === 'toilet cleaner' || raw === 'toilet-cleaner') return 'toilet-cleaner';
  if (raw === 'laundry detergent' || raw === 'laundry-detergent') return 'laundry-detergent';
  if (raw === 'paper products' || raw === 'paper-products') return 'paper-products';
  return raw.replace(/\s+/g, '-');
}

export function mergeCategoryFilters(
  savedFilters?: Record<string, CategoryFilterConfig>
): Record<string, CategoryFilterConfig> {
  const result: Record<string, CategoryFilterConfig> = {};

  Object.entries(DEFAULT_CATEGORY_FILTERS).forEach(([slug, defCfg]) => {
    const saved = savedFilters?.[slug];
    result[slug] = {
      slug,
      categoryName: saved?.categoryName || defCfg.categoryName,
      packagingSizes:
        saved && Array.isArray(saved.packagingSizes) && saved.packagingSizes.length > 0
          ? saved.packagingSizes
              .map((sz) => normalizePackagingSize(sz, slug) || sz)
              .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
          : [...defCfg.packagingSizes],
      fragrances:
        saved && Array.isArray(saved.fragrances)
          ? saved.fragrances
              .map((f) => f.replace(/\s+/g, ' ').trim())
              .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
          : [...defCfg.fragrances]
    };
  });

  if (savedFilters) {
    Object.entries(savedFilters).forEach(([rawKey, cfg]) => {
      const slug = resolveCategorySlug(cfg?.slug || rawKey);
      if (slug && !result[slug] && cfg) {
        result[slug] = {
          slug,
          categoryName: cfg.categoryName || rawKey,
          packagingSizes: Array.isArray(cfg.packagingSizes)
            ? cfg.packagingSizes
                .map((sz) => normalizePackagingSize(sz, slug) || sz)
                .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
            : [],
          fragrances: Array.isArray(cfg.fragrances)
            ? cfg.fragrances
                .map((f) => f.replace(/\s+/g, ' ').trim())
                .filter((v, i, a) => Boolean(v) && a.indexOf(v) === i)
            : []
        };
      }
    });
  }

  return result;
}

export function getCategoryFilterConfig(
  settings: GeneralSettings | null | undefined,
  categoryOrSlug?: string
): CategoryFilterConfig {
  const slug = resolveCategorySlug(categoryOrSlug);
  const all = mergeCategoryFilters(settings?.categoryFilters);
  if (slug && all[slug]) {
    return all[slug];
  }
  return {
    slug,
    categoryName: categoryOrSlug || slug,
    packagingSizes: settings?.packagingPresets || [...DEFAULT_PACKAGING_PRESETS],
    fragrances: settings?.fragrancePresets || [...DEFAULT_FRAGRANCE_OPTIONS]
  };
}

/**
 * Loads General Settings from Firestore or returns default settings
 */
export async function getGeneralSettings(): Promise<GeneralSettings> {
  let localSettings: Partial<GeneralSettings> | null = null;
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_SETTINGS_KEY) : null;
    if (raw) localSettings = JSON.parse(raw);
  } catch {}

  let merged: GeneralSettings = { ...INITIAL_SETTINGS, ...localSettings };

  try {
    const settingsDoc = await getDoc(doc(db, 'settings', 'general'));
    if (settingsDoc.exists()) {
      const fsData = settingsDoc.data() as GeneralSettings;
      merged = { ...INITIAL_SETTINGS, ...localSettings, ...fsData };
    }
  } catch (error) {
    console.warn('Could not read settings/general from Firestore, using initial settings:', error);
  }

  const categoryFilters = mergeCategoryFilters(merged.categoryFilters);

  const normalizedPresets = Array.from(
    new Set([
      ...(Array.isArray(merged.packagingPresets) && merged.packagingPresets.length > 0
        ? merged.packagingPresets.map((sz) => normalizePackagingSize(sz) || sz)
        : DEFAULT_PACKAGING_PRESETS),
      ...Object.values(categoryFilters).flatMap((cfg) => cfg.packagingSizes)
    ])
  ).filter(Boolean);

  const normalizedFragrancePresets = Array.from(
    new Set([
      ...(Array.isArray(merged.fragrancePresets) && merged.fragrancePresets.length > 0
        ? merged.fragrancePresets.map((f) => f.replace(/\s+/g, ' ').trim())
        : DEFAULT_FRAGRANCE_OPTIONS),
      ...Object.values(categoryFilters).flatMap((cfg) => cfg.fragrances)
    ])
  ).filter(Boolean);

  return {
    ...merged,
    packagingPresets: normalizedPresets,
    fragrancePresets: normalizedFragrancePresets,
    categoryFilters,
    headerLogo: resolveAssetUrl(normalizeBrandLogoPath(merged.headerLogo)),
    footerLogo: resolveAssetUrl(normalizeBrandLogoPath(merged.footerLogo)),
    footerImage: resolveAssetUrl(merged.footerImage),
    favicon: resolveAssetUrl(merged.favicon),
    headerBanners: Array.isArray(merged.headerBanners)
      ? merged.headerBanners.map((b) => ({
          ...b,
          imageUrl: resolveAssetUrl(b.imageUrl),
          thumbnailUrl: resolveAssetUrl(b.thumbnailUrl)
        }))
      : merged.headerBanners,
    megaMenuHighlights:
      typeof merged.megaMenuHighlights === 'object' && merged.megaMenuHighlights !== null
        ? Object.fromEntries(
            Object.entries(merged.megaMenuHighlights).map(([k, v]) => [
              k,
              v && typeof v === 'object' && 'imageUrl' in v
                ? { ...v, imageUrl: resolveAssetUrl((v as { imageUrl?: string }).imageUrl) }
                : v
            ])
          )
        : merged.megaMenuHighlights,
    megaMenuLeftImages:
      typeof merged.megaMenuLeftImages === 'object' && merged.megaMenuLeftImages !== null
        ? Object.fromEntries(
            Object.entries(merged.megaMenuLeftImages).map(([k, v]) => [
              k,
              v && typeof v === 'object' && 'imageUrl' in v
                ? { ...v, imageUrl: resolveAssetUrl((v as { imageUrl?: string }).imageUrl) }
                : v
            ])
          )
        : merged.megaMenuLeftImages
  };
}

/**
 * Saves General Settings to Firestore `settings/general`
 * Fixed security rule and authorization pattern for authenticated admins
 */
export async function saveGeneralSettings(settings: GeneralSettings): Promise<void> {
  const path = SETTINGS_DOC_PATH;
  const categoryFilters = mergeCategoryFilters(settings.categoryFilters);

  const normalizedPresets = Array.from(
    new Set([
      ...(Array.isArray(settings.packagingPresets)
        ? settings.packagingPresets.map((sz) => normalizePackagingSize(sz) || sz)
        : DEFAULT_PACKAGING_PRESETS),
      ...Object.values(categoryFilters).flatMap((cfg) => cfg.packagingSizes)
    ])
  ).filter(Boolean);

  const normalizedFragrancePresets = Array.from(
    new Set([
      ...(Array.isArray(settings.fragrancePresets)
        ? settings.fragrancePresets.map((f) => f.replace(/\s+/g, ' ').trim())
        : DEFAULT_FRAGRANCE_OPTIONS),
      ...Object.values(categoryFilters).flatMap((cfg) => cfg.fragrances)
    ])
  ).filter(Boolean);

  const cleanData = cleanFirestoreData({
    ...settings,
    packagingPresets: normalizedPresets,
    fragrancePresets: normalizedFragrancePresets,
    categoryFilters,
    headerLogo: settings.headerLogo ? normalizeBrandLogoPath(settings.headerLogo) : settings.headerLogo,
    footerLogo: settings.footerLogo ? normalizeBrandLogoPath(settings.footerLogo) : settings.footerLogo,
    footerImage: settings.footerImage ? normalizeAssetPath(settings.footerImage) : settings.footerImage,
    favicon: settings.favicon ? normalizeAssetPath(settings.favicon) : settings.favicon,
    headerBanners: Array.isArray(settings.headerBanners)
      ? settings.headerBanners.map((b) => ({
          ...b,
          imageUrl: normalizeAssetPath(b.imageUrl),
          thumbnailUrl: b.thumbnailUrl ? normalizeAssetPath(b.thumbnailUrl) : b.thumbnailUrl
        }))
      : settings.headerBanners,
    megaMenuHighlights:
      typeof settings.megaMenuHighlights === 'object' && settings.megaMenuHighlights !== null
        ? Object.fromEntries(
            Object.entries(settings.megaMenuHighlights).map(([k, v]) => [
              k,
              v && typeof v === 'object' && 'imageUrl' in v
                ? { ...v, imageUrl: normalizeAssetPath((v as { imageUrl?: string }).imageUrl) }
                : v
            ])
          )
        : settings.megaMenuHighlights,
    megaMenuLeftImages:
      typeof settings.megaMenuLeftImages === 'object' && settings.megaMenuLeftImages !== null
        ? Object.fromEntries(
            Object.entries(settings.megaMenuLeftImages).map(([k, v]) => [
              k,
              v && typeof v === 'object' && 'imageUrl' in v
                ? { ...v, imageUrl: normalizeAssetPath((v as { imageUrl?: string }).imageUrl) }
                : v
            ])
          )
        : settings.megaMenuLeftImages,
    updatedAt: new Date().toISOString()
  });

  try {
    if (typeof window !== 'undefined') {
      localStorage.setItem(LOCAL_SETTINGS_KEY, JSON.stringify(cleanData));
    }
  } catch (err) {
    console.warn('LocalStorage save failed:', err);
  }

  try {
    await setDoc(doc(db, 'settings', 'general'), cleanData, { merge: true });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export const DEFAULT_FRAGRANCE_PRESETS: string[] = DEFAULT_FRAGRANCE_OPTIONS;

/**
 * Normalizes raw/shortened packaging size strings to canonical category packaging sizes
 * configured in the backend admin panel.
 */
export function normalizePackagingSize(rawSize: string, category?: string): string {
  if (!rawSize) return '';
  const trimmed = rawSize.replace(/\s+/g, ' ').trim();
  const lower = trimmed.toLowerCase();
  const catSlug = resolveCategorySlug(category);

  // Laundry Top Load / Front Load format -> canonical pouch/can size
  if (lower.includes('top load') || lower.includes('front load')) {
    if (lower.includes('5')) return '5 Litre Can';
    if (lower.includes('2')) return '2 Litre Pouch';
    if (lower.includes('1')) return '1 Litre Pouch';
  }

  // Sanitizer 2ml Pouch
  if (lower.includes('2ml') || lower.includes('2 ml') || lower.includes('pack of 500')) {
    return '2ml Pouch';
  }

  // 500ml Bottle vs 500 ml Bottle (Hand Sanitizer uses 500ml Bottle; Handwash uses 500 ml Bottle)
  if (
    lower === '500 ml bottle' ||
    lower === '500ml bottle' ||
    lower === '500 ml pump bottle' ||
    lower === '500 ml' ||
    lower === '500ml' ||
    lower === '500 ml pump' ||
    lower === '500 ml dispenser' ||
    lower === '500 ml spray' ||
    lower === '500 ml trigger spray'
  ) {
    return catSlug === 'hand-sanitizer' ? '500ml Bottle' : '500 ml Bottle';
  }

  // 750ml Bottle
  if (lower === '750 ml bottle' || lower === '750ml bottle' || lower === '750 ml' || lower === '750ml') {
    return '750ml Bottle';
  }

  // 1 Litre formats
  if (
    lower === '1 litre bottle' ||
    lower === '1 liter bottle' ||
    lower === '1l bottle' ||
    lower === '1 litre angled bottle' ||
    lower === '1 litre pump bottle'
  ) {
    return '1 Litre Bottle';
  }
  if (
    lower === '1 litre pouch' ||
    lower === '1 liter pouch' ||
    lower === '1l pouch' ||
    lower === '1 litre refill pouch' ||
    lower === '1 litre' ||
    lower === '1 liter' ||
    lower === '1l'
  ) {
    return '1 Litre Pouch';
  }

  // 2 Litre formats -> 2 Litre Pouch
  if (
    lower === '2 litre can' ||
    lower === '2 liter can' ||
    lower === '2l can' ||
    lower === '2 litre pouch' ||
    lower === '2 liter pouch' ||
    lower === '2l pouch' ||
    lower === '2 litre refill pouch' ||
    lower === '2 litre bottle' ||
    lower === '2 litre' ||
    lower === '2 liter' ||
    lower === '2l'
  ) {
    return '2 Litre Pouch';
  }

  // 5 Litre Can formats
  if (
    lower === '5 litre can' ||
    lower === '5 liter can' ||
    lower === '5l can' ||
    lower === '5 litre heavy duty can' ||
    lower === '5 litre commercial can' ||
    lower === '5 litre bulk can' ||
    lower === '5 litre heavy can' ||
    lower === '5 litre' ||
    lower === '5 liter' ||
    lower === '5l'
  ) {
    return '5 Litre Can';
  }

  if (lower === '250 ml bottle' || lower === '250ml bottle' || lower === '250 ml' || lower === '250ml') {
    return '250 ml Bottle';
  }

  // Wet Wipes pulls & single wipe
  if (lower === '25 pulls' || lower === '25 pull' || lower === '25 pulls pack') return '25 Pulls';
  if (lower === 'single wipe' || lower === 'single wipe sachet') return 'Single Wipe';

  // Paper Products pulls & Pack of 4
  if (lower === '60 pulls' || lower === '60 pull' || lower === '60 pulls box') return '60 Pulls';
  if (lower === '100 pulls' || lower === '100 pull' || lower === '100 pulls box') return '100 Pulls';
  if (lower === '200 pulls' || lower === '200 pull' || lower === '200 pulls box') return '200 Pulls';
  if (lower === '300 pulls' || lower === '300 pull' || lower === '300 pulls jumbo box' || lower === '300 pulls box') {
    return '300 Pulls';
  }
  if (lower === 'pack of 4' || lower === 'pack of 4 boxes' || lower.startsWith('pack of 4 boxes')) {
    return 'Pack of 4';
  }

  return trimmed;
}

export function canonicalSizeKey(val: string): string {
  return val
    .toLowerCase()
    .replace(/liter/g, 'litre')
    .replace(/&/g, 'and')
    .replace(/(\d)\s+(ml|l|litre)\b/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function doesPackagingSizeMatch(candidateRaw: string, selectedRaw: string, category?: string): boolean {
  const normCandidate = canonicalSizeKey(normalizePackagingSize(candidateRaw, category) || candidateRaw);
  const normSelected = canonicalSizeKey(normalizePackagingSize(selectedRaw, category) || selectedRaw);
  const rawCandidate = canonicalSizeKey(candidateRaw);
  const rawSelected = canonicalSizeKey(selectedRaw);

  if (!normCandidate || !normSelected) return false;
  if (
    normCandidate === normSelected ||
    rawCandidate === rawSelected ||
    normCandidate === rawSelected ||
    rawCandidate === normSelected
  ) {
    return true;
  }

  // Bulk equivalence across Laundry Top/Front Load variants
  if (normSelected === '1litre pouch' && normCandidate === '1litre top load and front load pouch') return true;
  if (normSelected === '2litre pouch' && (normCandidate === '2litre top load pouch' || normCandidate === '2litre front load pouch')) return true;
  if (normSelected === '5litre can' && (normCandidate === '5litre can top load' || normCandidate === '5litre can front load')) return true;

  // Paper Products Pulls & Boxes equivalence
  if (normSelected === 'pack of 4' && rawCandidate.includes('pack of 4')) return true;
  if (normSelected === '25 pulls' && rawCandidate.includes('25 pulls')) return true;
  if (normSelected === 'single wipe' && rawCandidate.includes('single wipe')) return true;
  if (normSelected === '2ml pouch' && rawCandidate.includes('2ml pouch')) return true;

  return false;
}

export function extractProductFragrances(product: Product): string[] {
  const catSlug = resolveCategorySlug(product.category);
  if (catSlug === 'paper-products' && (!product.filterSchemaVersion || product.filterSchemaVersion < 2)) {
    return [];
  }

  const rawItems: string[] = [];
  if (product.fragrance && typeof product.fragrance === 'string') {
    product.fragrance.split(',').forEach((s) => rawItems.push(s));
  }
  if (Array.isArray(product.fragrances)) {
    product.fragrances.forEach((f) => {
      if (f && typeof f === 'string') {
        f.split(',').forEach((s) => rawItems.push(s));
      }
    });
  }

  const seen = new Map<string, string>();
  rawItems.forEach((item) => {
    const cleaned = item.replace(/\s+/g, ' ').trim();
    const lower = cleaned.toLowerCase();
    if (!cleaned || lower === 'n/a' || lower === 'none' || lower === 'unscented pure' || lower === 'unscented natural') {
      return;
    }
    if (!seen.has(lower)) {
      const presetMatch = DEFAULT_FRAGRANCE_OPTIONS.find((p) => p.toLowerCase() === lower);
      seen.set(lower, presetMatch || cleaned);
    }
  });

  return Array.from(seen.values());
}

const isDiscontinuedProductOrVariant = (
  categoryOrName: string,
  sizeOrName: string
): boolean => {
  const cat = categoryOrName.toLowerCase();
  const sz = sizeOrName.toLowerCase();
  if (cat.includes('sanitizer')) {
    return /\b(50|200)\s*ml\b/.test(sz);
  }
  if (cat.includes('toilet')) {
    return /\b750\s*ml\b/.test(sz);
  }
  return false;
};

/**
 * Loads Products from Firestore or falls back to INITIAL_PRODUCTS,
 * overlaying any locally saved/edited products while reconciling new catalog variants
 * and removing discontinued SKUs.
 */
export async function getProducts(
  options: boolean | { includeDrafts?: boolean } = false
): Promise<Product[]> {
  const includeDrafts =
    typeof options === 'boolean' ? options : Boolean(options?.includeDrafts);
  const firestoreProducts: Product[] = [];
  try {
    const snapshot = await getDocs(collection(db, 'products'));
    if (!snapshot.empty) {
      snapshot.forEach(docSnap => {
        firestoreProducts.push({ id: docSnap.id, ...docSnap.data() } as Product);
      });
    }
  } catch (error) {
    console.warn('Using initial product dataset:', error);
  }

  // Load locally saved custom/edited products
  let localProducts: Product[] = [];
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_PRODUCTS_KEY) : null;
    if (raw) localProducts = JSON.parse(raw);
  } catch (e) {
    console.warn('Error reading local products:', e);
  }

  // Load deleted product IDs
  const deletedIds = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_DELETED_PRODUCTS_KEY) : null;
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      arr.forEach((id) => deletedIds.add(id));
    }
  } catch {}

  const initialById = new Map<string, Product>(INITIAL_PRODUCTS.map((p) => [p.id, p]));

  // Merge map: INITIAL_PRODUCTS -> Firestore -> Local overrides
  const map = new Map<string, Product>();
  INITIAL_PRODUCTS.forEach((p) => map.set(p.id, p));
  firestoreProducts.forEach((p) => map.set(p.id, p));
  localProducts.forEach((p) => map.set(p.id, p));

  const finalProducts = Array.from(map.values())
    .filter((p) => {
      if (deletedIds.has(p.id)) return false;
      // Exclude Draft products (published !== true) from frontend storefront listings
      if (!includeDrafts && p.published !== true) return false;
      // Remove any standalone discontinued SKU products (Sanitizer 50ml/200ml, Toilet Cleaner 750ml)
      if (isDiscontinuedProductOrVariant(p.category || p.name || '', `${p.name} ${p.slug} ${p.packagingSize || ''}`)) {
        return false;
      }
      return true;
    })
    .map((p) => {
      const initialMatch = initialById.get(p.id);
      const isLegacySchema = !p.filterSchemaVersion || p.filterSchemaVersion < 2;
      const rawVariants = Array.isArray(p.variants) ? [...p.variants] : [];
      const supersededIds = new Set([
        'var-lm-2l',
        'var-lm-5l',
        'var-gc-500',
        'var-ww-single',
        'var-ww-pack2',
        'var-ww-pack4',
        'var-ww-single-free',
        'var-bw-250',
        'var-bw-500',
        'var-ft-p8'
      ]);

      // Filter out discontinued variants and superseded seeds
      let cleanedVariants = rawVariants
        .filter((v) => !isDiscontinuedProductOrVariant(p.category || p.name || '', `${v.name || ''} ${v.packagingSize || ''} ${v.sku || ''}`))
        .filter((v) => !(initialMatch && isLegacySchema && supersededIds.has(v.id)));

      if (initialMatch && isLegacySchema && Array.isArray(initialMatch.variants)) {
        const initVarById = new Map(initialMatch.variants.map((iv) => [iv.id, iv]));
        cleanedVariants = cleanedVariants.map((v) => {
          const matchVar = initVarById.get(v.id);
          if (matchVar) {
            return {
              ...v,
              name: matchVar.name,
              packagingSize: matchVar.packagingSize
            };
          }
          return v;
        });
        initialMatch.variants.forEach((initVar) => {
          if (!cleanedVariants.some((cv) => cv.id === initVar.id)) {
            cleanedVariants.push(initVar);
          }
        });
      }

      const normalizedVariants = cleanedVariants.map((v) => ({
        ...v,
        image: v.image ? resolveAssetUrl(v.image) : v.image,
        packagingSize: v.packagingSize
          ? normalizePackagingSize(v.packagingSize, p.category)
          : normalizePackagingSize(v.name, p.category)
      }));

      const rawBasePack =
        initialMatch && isLegacySchema ? initialMatch.packagingSize || '' : p.packagingSize;
      const basePack = rawBasePack ? normalizePackagingSize(rawBasePack, p.category) : rawBasePack;
      const isPersonalCareCategory = p.category === 'Handwash' || p.category === 'Hand Sanitizer';

      const upgradedFragrance =
        initialMatch && isLegacySchema ? initialMatch.fragrance ?? '' : p.fragrance;
      const upgradedFragrances =
        initialMatch && isLegacySchema ? initialMatch.fragrances ?? [] : p.fragrances;

      return {
        ...p,
        subcategory: isPersonalCareCategory && p.subcategory === 'Household Cleaners' ? 'Personal Care' : p.subcategory,
        images: Array.isArray(p.images) ? p.images.map((img) => resolveAssetUrl(img)) : [],
        packagingSize: basePack,
        fragrance: upgradedFragrance,
        fragrances: upgradedFragrances,
        variants: normalizedVariants
      };
    });
  return finalProducts;
}

/**
 * Saves or updates a product in Firestore and local persistence.
 * Sanitizes all undefined fields to prevent Firebase setDoc errors.
 */
export async function saveProduct(product: Product): Promise<Product> {
  const productId = product.id || `prod-${Date.now()}`;
  const normalizedVariants = Array.isArray(product.variants)
    ? product.variants.map((v) => ({
        ...v,
        image: v.image ? normalizeAssetPath(v.image) : v.image,
        packagingSize: v.packagingSize
          ? normalizePackagingSize(v.packagingSize, product.category)
          : normalizePackagingSize(v.name, product.category)
      }))
    : product.variants;

  const cleanProduct = cleanFirestoreData({
    ...product,
    id: productId,
    images: Array.isArray(product.images) ? product.images.map(normalizeAssetPath) : [],
    packagingSize: product.packagingSize
      ? normalizePackagingSize(product.packagingSize, product.category)
      : '',
    variants: normalizedVariants,
    filterSchemaVersion: 2,
    updatedAt: new Date().toISOString()
  });

  // 1. Immediately persist to localStorage for instant UI availability
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_PRODUCTS_KEY);
      const list: Product[] = raw ? JSON.parse(raw) : [];
      const idx = list.findIndex((p) => p.id === cleanProduct.id);
      if (idx >= 0) {
        list[idx] = cleanProduct;
      } else {
        list.unshift(cleanProduct);
      }
      localStorage.setItem(LOCAL_PRODUCTS_KEY, JSON.stringify(list));

      // Remove from deleted list if previously marked deleted
      const delRaw = localStorage.getItem(LOCAL_DELETED_PRODUCTS_KEY);
      if (delRaw) {
        const delList: string[] = JSON.parse(delRaw);
        const filtered = delList.filter((id) => id !== cleanProduct.id);
        localStorage.setItem(LOCAL_DELETED_PRODUCTS_KEY, JSON.stringify(filtered));
      }
    }
  } catch (err) {
    console.warn('LocalStorage saveProduct warning:', err);
  }

  // 2. Persist to Firestore
  const path = `products/${cleanProduct.id}`;
  try {
    await setDoc(doc(db, 'products', cleanProduct.id), cleanProduct);
  } catch (error) {
    console.warn('Firestore setDoc failed, product preserved in local store:', error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch (e) {
      console.warn('Firestore write warning:', e);
    }
  }

  return cleanProduct;
}

/**
 * Deletes a product from Firestore and local persistence
 */
export async function deleteProduct(productId: string): Promise<void> {
  // 1. Update localStorage
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_PRODUCTS_KEY);
      if (raw) {
        const list: Product[] = JSON.parse(raw);
        const filtered = list.filter((p) => p.id !== productId);
        localStorage.setItem(LOCAL_PRODUCTS_KEY, JSON.stringify(filtered));
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_PRODUCTS_KEY);
      const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
      if (!delList.includes(productId)) {
        delList.push(productId);
        localStorage.setItem(LOCAL_DELETED_PRODUCTS_KEY, JSON.stringify(delList));
      }
    }
  } catch (err) {
    console.warn('LocalStorage deleteProduct warning:', err);
  }

  // 2. Remove from Firestore
  const path = `products/${productId}`;
  try {
    await deleteDoc(doc(db, 'products', productId));
  } catch (error) {
    console.warn('Firestore deleteDoc failed, deleted locally:', error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch (e) {
      console.warn('Firestore delete warning:', e);
    }
  }
}

/**
 * Loads Categories from Firestore or falls back to INITIAL_CATEGORIES,
 * overlaying any locally saved/edited categories.
 */
export async function getCategories(): Promise<Category[]> {
  const firestoreCategories: Category[] = [];
  try {
    const snapshot = await getDocs(collection(db, 'categories'));
    if (!snapshot.empty) {
      snapshot.forEach(docSnap => {
        firestoreCategories.push({ id: docSnap.id, ...docSnap.data() } as Category);
      });
    }
  } catch (error) {
    console.warn('Using initial categories dataset:', error);
  }

  // Load locally saved custom/edited categories
  let localCategories: Category[] = [];
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_CATEGORIES_KEY) : null;
    if (raw) localCategories = JSON.parse(raw);
  } catch (e) {
    console.warn('Error reading local categories:', e);
  }

  // Load deleted category IDs
  const deletedIds = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_DELETED_CATEGORIES_KEY) : null;
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      arr.forEach((id) => deletedIds.add(id));
    }
  } catch {}

  const map = new Map<string, Category>();
  INITIAL_CATEGORIES.forEach((c) => map.set(c.id, c));
  firestoreCategories.forEach((c) => map.set(c.id, c));
  localCategories.forEach((c) => map.set(c.id, c));

  const finalCategories = Array.from(map.values())
    .filter((c) => !deletedIds.has(c.id))
    .map((c) => ({
      ...c,
      image: resolveAssetUrl(c.image)
    }))
    .sort((a, b) => (a.order || 0) - (b.order || 0));

  return finalCategories;
}

/**
 * Saves a category to Firestore and local persistence
 */
export async function saveCategory(category: Category): Promise<Category> {
  const cleanCategory = cleanFirestoreData({
    ...category,
    id: category.id || `cat-${Date.now()}`,
    image: normalizeAssetPath(category.image)
  });

  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_CATEGORIES_KEY);
      const list: Category[] = raw ? JSON.parse(raw) : [];
      const idx = list.findIndex((c) => c.id === cleanCategory.id);
      if (idx >= 0) {
        list[idx] = cleanCategory;
      } else {
        list.push(cleanCategory);
      }
      localStorage.setItem(LOCAL_CATEGORIES_KEY, JSON.stringify(list));

      const delRaw = localStorage.getItem(LOCAL_DELETED_CATEGORIES_KEY);
      if (delRaw) {
        const delList: string[] = JSON.parse(delRaw);
        localStorage.setItem(
          LOCAL_DELETED_CATEGORIES_KEY,
          JSON.stringify(delList.filter((id) => id !== cleanCategory.id))
        );
      }
    }
  } catch (err) {
    console.warn('LocalStorage saveCategory warning:', err);
  }

  const path = `categories/${cleanCategory.id}`;
  try {
    await setDoc(doc(db, 'categories', cleanCategory.id), cleanCategory);
  } catch (error) {
    console.warn('Firestore setDoc failed, category saved locally:', error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch (e) {
      console.warn('Firestore write warning:', e);
    }
  }

  return cleanCategory;
}

/**
 * Deletes a category from Firestore and local persistence
 */
export async function deleteCategory(categoryId: string): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_CATEGORIES_KEY);
      if (raw) {
        const list: Category[] = JSON.parse(raw);
        localStorage.setItem(
          LOCAL_CATEGORIES_KEY,
          JSON.stringify(list.filter((c) => c.id !== categoryId))
        );
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_CATEGORIES_KEY);
      const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
      if (!delList.includes(categoryId)) {
        delList.push(categoryId);
        localStorage.setItem(LOCAL_DELETED_CATEGORIES_KEY, JSON.stringify(delList));
      }
    }
  } catch (err) {
    console.warn('LocalStorage deleteCategory warning:', err);
  }

  const path = `categories/${categoryId}`;
  try {
    await deleteDoc(doc(db, 'categories', categoryId));
  } catch (error) {
    console.warn('Firestore deleteDoc failed, category deleted locally:', error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch (e) {
      console.warn('Firestore delete warning:', e);
    }
  }
}

/**
 * Creates an order enquiry in Firestore
 */
export async function createOrderEnquiry(order: OrderEnquiry): Promise<void> {
  const path = `orders/${order.id}`;
  const cleanOrder = cleanFirestoreData(order);
  try {
    await setDoc(doc(db, 'orders', order.id), cleanOrder);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Loads all orders from Firestore (for Admin)
 */
export async function getOrders(): Promise<OrderEnquiry[]> {
  try {
    const snapshot = await getDocs(collection(db, 'orders'));
    const items: OrderEnquiry[] = [];
    snapshot.forEach(docSnap => {
      items.push({ id: docSnap.id, ...docSnap.data() } as OrderEnquiry);
    });
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'orders');
  }
}

/**
 * Updates an order status or admin notes
 */
export async function updateOrderStatus(orderId: string, status: OrderEnquiry['status'], notes?: string): Promise<void> {
  const path = `orders/${orderId}`;
  try {
    const updateData: Record<string, unknown> = {
      status,
      updatedAt: new Date().toISOString()
    };
    if (notes !== undefined) updateData.notes = notes;
    await updateDoc(doc(db, 'orders', orderId), updateData);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Creates a B2B Bulk Enquiry in Firestore
 */
export async function createBulkEnquiry(enquiry: BulkEnquiry): Promise<void> {
  const path = `bulkEnquiries/${enquiry.id}`;
  try {
    await setDoc(doc(db, 'bulkEnquiries', enquiry.id), enquiry);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

/**
 * Loads Bulk Enquiries (Admin)
 */
export async function getBulkEnquiries(): Promise<BulkEnquiry[]> {
  try {
    const snapshot = await getDocs(collection(db, 'bulkEnquiries'));
    const items: BulkEnquiry[] = [];
    snapshot.forEach(docSnap => {
      items.push({ id: docSnap.id, ...docSnap.data() } as BulkEnquiry);
    });
    return items.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, 'bulkEnquiries');
  }
}

/**
 * Updates Bulk Enquiry status
 */
export async function updateBulkEnquiryStatus(enquiryId: string, status: BulkEnquiry['status'], adminNotes?: string): Promise<void> {
  const path = `bulkEnquiries/${enquiryId}`;
  try {
    const updateData: Record<string, unknown> = {
      status,
      updatedAt: new Date().toISOString()
    };
    if (adminNotes !== undefined) updateData.adminNotes = adminNotes;
    await updateDoc(doc(db, 'bulkEnquiries', enquiryId), updateData);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

/**
 * Loads active Coupons from Firestore or fallback, overlaying local storage
 */
export async function getCoupons(): Promise<Coupon[]> {
  const firestoreCoupons: Coupon[] = [];
  try {
    const snapshot = await getDocs(collection(db, 'coupons'));
    if (!snapshot.empty) {
      snapshot.forEach(docSnap => {
        firestoreCoupons.push({ id: docSnap.id, ...docSnap.data() } as Coupon);
      });
    }
  } catch (error) {
    console.warn('Using initial coupons dataset:', error);
  }

  let localCoupons: Coupon[] = [];
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_COUPONS_KEY) : null;
    if (raw) localCoupons = JSON.parse(raw);
  } catch (e) {
    console.warn('Error reading local coupons:', e);
  }

  const deletedIds = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_DELETED_COUPONS_KEY) : null;
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      arr.forEach((id) => deletedIds.add(id));
    }
  } catch {}

  const map = new Map<string, Coupon>();
  INITIAL_COUPONS.forEach((c) => map.set(c.id, c));
  firestoreCoupons.forEach((c) => map.set(c.id, c));
  localCoupons.forEach((c) => map.set(c.id, c));

  return Array.from(map.values()).filter((c) => !deletedIds.has(c.id));
}

/**
 * Saves a Coupon
 */
export async function saveCoupon(coupon: Coupon): Promise<Coupon> {
  const cleanCoupon = cleanFirestoreData({
    ...coupon,
    id: coupon.id || `coup-${Date.now()}`
  });

  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_COUPONS_KEY);
      const list: Coupon[] = raw ? JSON.parse(raw) : [];
      const idx = list.findIndex((c) => c.id === cleanCoupon.id);
      if (idx >= 0) {
        list[idx] = cleanCoupon;
      } else {
        list.push(cleanCoupon);
      }
      localStorage.setItem(LOCAL_COUPONS_KEY, JSON.stringify(list));

      const delRaw = localStorage.getItem(LOCAL_DELETED_COUPONS_KEY);
      if (delRaw) {
        const delList: string[] = JSON.parse(delRaw);
        localStorage.setItem(
          LOCAL_DELETED_COUPONS_KEY,
          JSON.stringify(delList.filter((id) => id !== cleanCoupon.id))
        );
      }
    }
  } catch (err) {
    console.warn('LocalStorage saveCoupon warning:', err);
  }

  const path = `coupons/${cleanCoupon.id}`;
  try {
    await setDoc(doc(db, 'coupons', cleanCoupon.id), cleanCoupon);
  } catch (error) {
    console.warn('Firestore setDoc failed, coupon saved locally:', error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch (e) {
      console.warn('Firestore write warning:', e);
    }
  }

  return cleanCoupon;
}

/**
 * Deletes a Coupon
 */
export async function deleteCoupon(couponId: string): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_COUPONS_KEY);
      if (raw) {
        const list: Coupon[] = JSON.parse(raw);
        localStorage.setItem(
          LOCAL_COUPONS_KEY,
          JSON.stringify(list.filter((c) => c.id !== couponId))
        );
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_COUPONS_KEY);
      const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
      if (!delList.includes(couponId)) {
        delList.push(couponId);
        localStorage.setItem(LOCAL_DELETED_COUPONS_KEY, JSON.stringify(delList));
      }
    }
  } catch (err) {
    console.warn('LocalStorage deleteCoupon warning:', err);
  }

  const path = `coupons/${couponId}`;
  try {
    await deleteDoc(doc(db, 'coupons', couponId));
  } catch (error) {
    console.warn('Firestore deleteDoc failed, coupon deleted locally:', error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch (e) {
      console.warn('Firestore delete warning:', e);
    }
  }
}

/**
 * Loads active Freebies
 */
export async function getFreebies(): Promise<Freebie[]> {
  const firestoreFreebies: Freebie[] = [];
  try {
    const snapshot = await getDocs(collection(db, 'freebies'));
    if (!snapshot.empty) {
      snapshot.forEach(docSnap => {
        firestoreFreebies.push({ id: docSnap.id, ...docSnap.data() } as Freebie);
      });
    }
  } catch (error) {
    console.warn('Using initial freebies dataset:', error);
  }

  let localFreebies: Freebie[] = [];
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_FREEBIES_KEY) : null;
    if (raw) localFreebies = JSON.parse(raw);
  } catch (e) {
    console.warn('Error reading local freebies:', e);
  }

  const deletedIds = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_DELETED_FREEBIES_KEY) : null;
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      arr.forEach((id) => deletedIds.add(id));
    }
  } catch {}

  const map = new Map<string, Freebie>();
  INITIAL_FREEBIES.forEach((f) => map.set(f.id, f));
  firestoreFreebies.forEach((f) => map.set(f.id, f));
  localFreebies.forEach((f) => map.set(f.id, f));

  return Array.from(map.values()).filter((f) => !deletedIds.has(f.id));
}

/**
 * Saves a Freebie
 */
export async function saveFreebie(freebie: Freebie): Promise<Freebie> {
  const cleanFreebie = cleanFirestoreData({
    ...freebie,
    id: freebie.id || `freeb-${Date.now()}`
  });

  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_FREEBIES_KEY);
      const list: Freebie[] = raw ? JSON.parse(raw) : [];
      const idx = list.findIndex((f) => f.id === cleanFreebie.id);
      if (idx >= 0) {
        list[idx] = cleanFreebie;
      } else {
        list.push(cleanFreebie);
      }
      localStorage.setItem(LOCAL_FREEBIES_KEY, JSON.stringify(list));

      const delRaw = localStorage.getItem(LOCAL_DELETED_FREEBIES_KEY);
      if (delRaw) {
        const delList: string[] = JSON.parse(delRaw);
        localStorage.setItem(
          LOCAL_DELETED_FREEBIES_KEY,
          JSON.stringify(delList.filter((id) => id !== cleanFreebie.id))
        );
      }
    }
  } catch (err) {
    console.warn('LocalStorage saveFreebie warning:', err);
  }

  const path = `freebies/${cleanFreebie.id}`;
  try {
    await setDoc(doc(db, 'freebies', cleanFreebie.id), cleanFreebie);
  } catch (error) {
    console.warn('Firestore setDoc failed, freebie saved locally:', error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch (e) {
      console.warn('Firestore write warning:', e);
    }
  }

  return cleanFreebie;
}

/**
 * Deletes a Freebie
 */
export async function deleteFreebie(freebieId: string): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_FREEBIES_KEY);
      if (raw) {
        const list: Freebie[] = JSON.parse(raw);
        localStorage.setItem(
          LOCAL_FREEBIES_KEY,
          JSON.stringify(list.filter((f) => f.id !== freebieId))
        );
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_FREEBIES_KEY);
      const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
      if (!delList.includes(freebieId)) {
        delList.push(freebieId);
        localStorage.setItem(LOCAL_DELETED_FREEBIES_KEY, JSON.stringify(delList));
      }
    }
  } catch (err) {
    console.warn('LocalStorage deleteFreebie warning:', err);
  }

  const path = `freebies/${freebieId}`;
  try {
    await deleteDoc(doc(db, 'freebies', freebieId));
  } catch (error) {
    console.warn('Firestore deleteDoc failed, freebie deleted locally:', error);
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch (e) {
      console.warn('Firestore delete warning:', e);
    }
  }
}

/**
 * Logs Outbound Marketplace Redirection or User Action
 */
export async function logAnalyticsEvent(event: AnalyticsEvent): Promise<void> {
  try {
    const eventId = `evt-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    await setDoc(doc(db, 'analyticsEvents', eventId), {
      ...event,
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    console.warn('Analytics event log error:', error);
  }
}

/**
 * Loads Analytics Events for Admin reporting
 */
export async function getAnalyticsEvents(): Promise<AnalyticsEvent[]> {
  try {
    const snapshot = await getDocs(collection(db, 'analyticsEvents'));
    const items: AnalyticsEvent[] = [];
    snapshot.forEach(docSnap => {
      items.push({ id: docSnap.id, ...docSnap.data() } as AnalyticsEvent);
    });
    return items.sort((a, b) => new Date(b.timestamp || 0).getTime() - new Date(a.timestamp || 0).getTime());
  } catch (error) {
    console.warn('Could not read analytics events:', error);
    return [];
  }
}

/**
 * Seeds initial store data to Firestore if not already seeded
 */
export async function seedInitialDataIfEmpty(): Promise<void> {
  try {
    const prodSnap = await getDocs(collection(db, 'products'));
    if (prodSnap.empty) {
      console.log('Seeding initial products into Firestore...');
      for (const prod of INITIAL_PRODUCTS) {
        await setDoc(doc(db, 'products', prod.id), prod);
      }
    }

    const catSnap = await getDocs(collection(db, 'categories'));
    if (catSnap.empty) {
      console.log('Seeding initial categories into Firestore...');
      for (const cat of INITIAL_CATEGORIES) {
        await setDoc(doc(db, 'categories', cat.id), cat);
      }
    }

    const coupSnap = await getDocs(collection(db, 'coupons'));
    if (coupSnap.empty) {
      console.log('Seeding initial coupons into Firestore...');
      for (const coup of INITIAL_COUPONS) {
        await setDoc(doc(db, 'coupons', coup.id), coup);
      }
    }

    const freeSnap = await getDocs(collection(db, 'freebies'));
    if (freeSnap.empty) {
      console.log('Seeding initial freebies into Firestore...');
      for (const free of INITIAL_FREEBIES) {
        await setDoc(doc(db, 'freebies', free.id), free);
      }
    }

    const setSnap = await getDoc(doc(db, 'settings', 'general'));
    if (!setSnap.exists()) {
      console.log('Seeding default general settings into Firestore...');
      await setDoc(doc(db, 'settings', 'general'), INITIAL_SETTINGS);
    }

    const blogSnap = await getDocs(collection(db, 'blogs'));
    const legacySeedTitles = new Set([
      'Glow Naturally With Hydrating Skin Rituals',
      'Flawless Foundation Secrets For Radiant Skin',
      'Golden Hour Makeup For Effortless Beauty',
      'Clean Beauty Rituals for Radiant Skin Everyday',
      'Gentle pH Balance Formulas That Protect Daily',
      'Nourishing Body Care Routines for All Seasons'
    ]);
    const shouldSeedUpdatedBlogs =
      blogSnap.empty ||
      blogSnap.docs.every((d) => legacySeedTitles.has(String(d.data()?.title || '')));
    if (shouldSeedUpdatedBlogs) {
      console.log('Seeding updated blog posts into Firestore...');
      for (const blog of INITIAL_BLOG_POSTS) {
        await setDoc(doc(db, 'blogs', blog.id), cleanFirestoreData(blog));
      }
    }
  } catch (error) {
    console.warn('Initial data seeding check finished:', error);
  }
}

export function slugifyBlogTitle(title: string): string {
  return title
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '') || `post-${Date.now()}`;
}

function normalizeBlogPost(raw: any, index = 0): BlogPost {
  const id = typeof raw.id === 'number' ? `blog-${raw.id}` : String(raw.id || `blog-${Date.now()}-${index}`);
  const fallbackDefault = INITIAL_BLOG_POSTS.find((b) => b.id === id);
  const title = (typeof raw.title === 'string' && raw.title.trim()) || fallbackDefault?.title || 'WiZ Hygiene Journal';
  const slug = (typeof raw.slug === 'string' && raw.slug.trim()) || fallbackDefault?.slug || slugifyBlogTitle(title);

  let rawImage: string | null = raw.image !== undefined ? raw.image : (fallbackDefault?.image ?? null);
  if (rawImage === '/assets/blog-post-1.jpg') rawImage = '/assets/Blog01.jpg';
  if (rawImage === '/assets/blog-post-2.jpg') rawImage = '/assets/Blog02.jpg';
  if (rawImage === '/assets/blog-post-3.jpg') rawImage = '/assets/Blog03.jpg';

  const resolvedImg = rawImage ? resolveAssetUrl(rawImage) : null;
  const excerpt = (typeof raw.excerpt === 'string' && raw.excerpt.trim()) || fallbackDefault?.excerpt || '';
  const content = (typeof raw.content === 'string' && raw.content.trim()) || fallbackDefault?.content || excerpt;

  return {
    id,
    slug,
    title,
    excerpt,
    content,
    author: (typeof raw.author === 'string' && raw.author.trim()) || fallbackDefault?.author || 'WiZ Editorial Team',
    date: (typeof raw.date === 'string' && raw.date.trim()) || fallbackDefault?.date || new Date().toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' }),
    readTime: (typeof raw.readTime === 'string' && raw.readTime.trim()) || fallbackDefault?.readTime || '4 min read',
    category: (typeof raw.category === 'string' && raw.category.trim()) || fallbackDefault?.category || 'Personal Care',
    tags: Array.isArray(raw.tags) ? raw.tags.map(String) : (fallbackDefault?.tags || ['Hygiene', 'WiZ Care']),
    image: resolvedImg,
    imagePosition: raw.imagePosition === 'top' || raw.imagePosition === 'bottom'
      ? raw.imagePosition
      : (fallbackDefault?.imagePosition || (index % 2 === 1 ? 'top' : 'bottom')),
    published: raw.published !== false,
    createdAt: raw.createdAt || fallbackDefault?.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || fallbackDefault?.updatedAt
  };
}

/**
 * Loads Blog Posts from Firestore, localStorage (v3 & legacy v2), and INITIAL_BLOG_POSTS
 */
export async function getBlogPosts(): Promise<BlogPost[]> {
  const firestoreBlogs: BlogPost[] = [];
  try {
    const snapshot = await getDocs(collection(db, 'blogs'));
    if (!snapshot.empty) {
      snapshot.forEach((docSnap) => {
        firestoreBlogs.push(normalizeBlogPost({ id: docSnap.id, ...docSnap.data() }));
      });
    }
  } catch (error) {
    console.warn('Using initial/local blog posts dataset:', error);
  }

  let legacyBlogs: any[] = [];
  try {
    const rawLegacy = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_LEGACY_BLOGS_KEY) : null;
    if (rawLegacy) {
      const parsed = JSON.parse(rawLegacy);
      if (Array.isArray(parsed)) legacyBlogs = parsed;
    }
  } catch {}

  let localBlogs: BlogPost[] = [];
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_BLOGS_KEY) : null;
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        localBlogs = parsed.map((b, i) => normalizeBlogPost(b, i));
      }
    }
  } catch (e) {
    console.warn('Error reading local blogs:', e);
  }

  const deletedIds = new Set<string>();
  try {
    const raw = typeof window !== 'undefined' ? localStorage.getItem(LOCAL_DELETED_BLOGS_KEY) : null;
    if (raw) {
      const arr: string[] = JSON.parse(raw);
      arr.forEach((id) => deletedIds.add(id));
    }
  } catch {}

  const legacySeedTitles = new Set([
    'Glow Naturally With Hydrating Skin Rituals',
    'Flawless Foundation Secrets For Radiant Skin',
    'Golden Hour Makeup For Effortless Beauty',
    'Clean Beauty Rituals for Radiant Skin Everyday',
    'Gentle pH Balance Formulas That Protect Daily',
    'Nourishing Body Care Routines for All Seasons'
  ]);
  const isUneditedLegacySeed = (b: { id: string; title: string }) =>
    legacySeedTitles.has(b.title);

  const map = new Map<string, BlogPost>();
  INITIAL_BLOG_POSTS.forEach((b, i) => map.set(b.id, normalizeBlogPost(b, i)));

  // Overlay any user-edited legacy v2 adjustments without overwriting updated defaults
  legacyBlogs.forEach((b, i) => {
    const norm = normalizeBlogPost(b, i);
    if (isUneditedLegacySeed(norm)) return;
    const prev = map.get(norm.id);
    map.set(norm.id, {
      ...prev,
      ...norm,
      excerpt: norm.excerpt || prev?.excerpt || '',
      content: norm.content || prev?.content || '',
      tags: norm.tags?.length ? norm.tags : (prev?.tags || ['Hygiene']),
      image: b.image === '' || b.image === null ? null : norm.image
    });
  });

  firestoreBlogs.forEach((b) => {
    if (!isUneditedLegacySeed(b)) map.set(b.id, b);
  });
  localBlogs.forEach((b) => {
    if (!isUneditedLegacySeed(b)) map.set(b.id, b);
  });

  return Array.from(map.values())
    .filter((b) => !deletedIds.has(b.id))
    .sort((a, b) => {
      const timeA = new Date(a.createdAt || a.date || 0).getTime();
      const timeB = new Date(b.createdAt || b.date || 0).getTime();
      return timeB - timeA;
    });
}

export async function getBlogPostBySlugOrId(slugOrId: string): Promise<BlogPost | undefined> {
  const posts = await getBlogPosts();
  return posts.find((p) => p.slug === slugOrId || p.id === slugOrId);
}

/**
 * Saves or creates a Blog Post in localStorage and Firestore (when authenticated)
 */
export async function saveBlogPost(post: BlogPost): Promise<BlogPost> {
  const id = post.id && /^[a-zA-Z0-9_-]+$/.test(post.id) ? post.id : `blog-${Date.now()}`;
  const slug = post.slug?.trim() || slugifyBlogTitle(post.title);
  const now = new Date().toISOString();

  const normalized = cleanFirestoreData(
    normalizeBlogPost({
      ...post,
      id,
      slug,
      image: post.image ? normalizeAssetPath(post.image) : post.image,
      createdAt: post.createdAt || now,
      updatedAt: now
    })
  );

  // 1. Immediately persist to localStorage so /blog & HomePage stay updated instantly
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_BLOGS_KEY);
      const list: BlogPost[] = raw ? JSON.parse(raw) : [];
      const idx = list.findIndex((b) => b.id === normalized.id);
      if (idx >= 0) {
        list[idx] = normalized;
      } else {
        list.unshift(normalized);
      }
      localStorage.setItem(LOCAL_BLOGS_KEY, JSON.stringify(list));

      // Keep legacy v2 thumbnail array synced if matching one of default 3
      const legacyRaw = localStorage.getItem(LOCAL_LEGACY_BLOGS_KEY);
      if (legacyRaw) {
        const legacyList: any[] = JSON.parse(legacyRaw);
        const updatedLegacy = legacyList.map((item) => {
          const itemId = typeof item.id === 'number' ? `blog-${item.id}` : String(item.id);
          return itemId === normalized.id
            ? { ...item, title: normalized.title, image: normalized.image || '', date: normalized.date }
            : item;
        });
        localStorage.setItem(LOCAL_LEGACY_BLOGS_KEY, JSON.stringify(updatedLegacy));
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_BLOGS_KEY);
      if (delRaw) {
        const delList: string[] = JSON.parse(delRaw);
        localStorage.setItem(
          LOCAL_DELETED_BLOGS_KEY,
          JSON.stringify(delList.filter((deletedId) => deletedId !== normalized.id))
        );
      }
    }
  } catch (err) {
    console.warn('LocalStorage saveBlogPost warning:', err);
  }

  // 2. Sync to Firestore cleanly
  const path = `blogs/${normalized.id}`;
  try {
    await setDoc(doc(db, 'blogs', normalized.id), normalized);
  } catch (error) {
    console.warn('Firestore blog sync skipped/warned (preserved locally):', error);
    try {
      handleFirestoreError(error, OperationType.WRITE, path);
    } catch {
      // Handled gracefully while preserving local persistence
    }
  }

  return normalized;
}

export async function deleteBlogPost(blogId: string): Promise<void> {
  try {
    if (typeof window !== 'undefined') {
      const raw = localStorage.getItem(LOCAL_BLOGS_KEY);
      if (raw) {
        const list: BlogPost[] = JSON.parse(raw);
        localStorage.setItem(
          LOCAL_BLOGS_KEY,
          JSON.stringify(list.filter((b) => b.id !== blogId))
        );
      }

      const delRaw = localStorage.getItem(LOCAL_DELETED_BLOGS_KEY);
      const delList: string[] = delRaw ? JSON.parse(delRaw) : [];
      if (!delList.includes(blogId)) {
        delList.push(blogId);
        localStorage.setItem(LOCAL_DELETED_BLOGS_KEY, JSON.stringify(delList));
      }
    }
  } catch (err) {
    console.warn('LocalStorage deleteBlogPost warning:', err);
  }

  const path = `blogs/${blogId}`;
  try {
    await deleteDoc(doc(db, 'blogs', blogId));
  } catch (error) {
    try {
      handleFirestoreError(error, OperationType.DELETE, path);
    } catch {
      // Local delete remains intact
    }
  }
}
