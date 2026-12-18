/**
 * Server-side pricing engine for AASRA.
 * MONEY RULES: all amounts are integers (whole PKR). Never floats.
 * deposit + balance must always equal total exactly.
 * Prices are loaded server-side from products.json — never trusted from the browser.
 */

import { isNonNegativeInteger } from './validation.js';
import defaultProductsData from '../../data/products.json' with { type: 'json' };

// Load product catalog server-side (bundled at edge deploy time) so every
// route and cron isolate has it without depending on /api/checkout running first.
let PRODUCTS = defaultProductsData.default || defaultProductsData;
export function setProducts(products) {
  PRODUCTS = products;
}
export function getProducts() {
  return PRODUCTS;
}

function slugToLabel(slug) {
  return String(slug || '')
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function normCatSlug(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function mergeCatalogCategories(baseCategories, categoryRows = [], productRows = []) {
  const base = baseCategories || (defaultProductsData.default || defaultProductsData).categories || { women: [], men: [] };
  const result = {
    women: (base.women || []).map((c) => ({ ...c, subcategories: [...(c.subcategories || [])], visible: c.visible !== false })),
    men: (base.men || []).map((c) => ({ ...c, subcategories: [...(c.subcategories || [])], visible: c.visible !== false })),
  };
  if (Array.isArray(categoryRows) && categoryRows.length > 0) {
    for (const row of categoryRows) {
      if (!row || !row.gender || !row.category || !['women', 'men'].includes(row.gender)) continue;
      let subs = [];
      try { subs = JSON.parse(row.subcategories_json || '[]'); } catch {}
      if (!Array.isArray(subs)) subs = [];
      const list = result[row.gender];
      const idx = list.findIndex((c) => c.category === row.category);
      const entry = {
        category: row.category,
        label: row.label || row.category,
        href: `/${row.gender}/${row.category}`,
        subcategories: subs,
        visible: row.visible !== undefined && row.visible !== null ? Boolean(Number(row.visible)) : true,
        overridden: true,
      };
      if (idx >= 0) {
        list[idx] = { ...list[idx], ...entry, href: list[idx].href || entry.href };
      } else {
        entry.href = `/shop?gender=${row.gender}&category=${encodeURIComponent(row.category)}`;
        entry.is_custom = true;
        list.push(entry);
      }
    }
  }
  if (Array.isArray(productRows) && productRows.length > 0) {
    for (const p of productRows) {
      if (!p || !['women', 'men'].includes(p.gender)) continue;
      if (p.status === 'trash' || p.status === 'deleted') continue;
      if (p.images_json) {
        const parsed = parseImagesPayload(p.images_json);
        if (parsed.status === 'trash' || parsed.status === 'deleted') continue;
      }
      const catSlug = normCatSlug(p.category);
      if (!catSlug) continue;
      const list = result[p.gender];
      let catObj = list.find((c) => c.category === catSlug);
      if (!catObj) {
        catObj = {
          category: catSlug,
          label: slugToLabel(catSlug),
          href: `/${p.gender}/${catSlug}`,
          subcategories: [],
          visible: true,
          from_products: true,
        };
        list.push(catObj);
      }
      const subSlug = normCatSlug(p.subcategory);
      if (subSlug) {
        if (!Array.isArray(catObj.subcategories)) catObj.subcategories = [];
        if (!catObj.subcategories.some((s) => (s.key || normCatSlug(s.label)) === subSlug)) {
          catObj.subcategories.push({ key: subSlug, label: slugToLabel(subSlug) });
        }
      }
    }
  }
  return result;
}

function parseImagesPayload(imagesJson) {
  let raw = [];
  try { raw = JSON.parse(imagesJson || '[]'); } catch {}
  if (Array.isArray(raw)) {
    return { gallery: raw, details: null, compare_at_pkr: null, seo: null, status: null, trashed_at: null, fit: '', model_info: '', size_guide: null };
  }
  if (raw && typeof raw === 'object') {
    const status = ['published', 'draft', 'trash', 'deleted'].includes(raw.status) ? raw.status : null;
    const sizeGuide = raw.size_guide && typeof raw.size_guide === 'object' ? raw.size_guide : null;
    return {
      gallery: Array.isArray(raw.gallery) ? raw.gallery : [],
      details: Array.isArray(raw.details) ? raw.details : null,
      compare_at_pkr: Number(raw.compare_at_pkr) > 0 ? Number(raw.compare_at_pkr) : null,
      seo: raw.seo && typeof raw.seo === 'object' ? raw.seo : null,
      status,
      trashed_at: typeof raw.trashed_at === 'string' && raw.trashed_at ? raw.trashed_at : null,
      fit: typeof raw.fit === 'string' ? raw.fit : '',
      model_info: typeof raw.model_info === 'string' ? raw.model_info : '',
      size_guide: sizeGuide,
    };
  }
  return { gallery: [], details: null, compare_at_pkr: null, seo: null, status: null, trashed_at: null, fit: '', model_info: '', size_guide: null };
}

function hydrateColorsAndImages(row, fallbackImages = [], fallbackColors = []) {
  const payload = parseImagesPayload(row.images_json);
  const images = payload.gallery;
  let variants = [];
  try { variants = JSON.parse(row.variants_json || '[]'); } catch {}
  if (!Array.isArray(variants)) variants = [];

  const colorMap = new Map();
  for (const v of variants) {
    const cName = v && (v.color || v.colour);
    if (!cName) continue;
    const vImgs = [];
    if (Array.isArray(v.images)) {
      for (const im of v.images) if (im && !vImgs.includes(im)) vImgs.push(im);
    }
    if (v.image && !vImgs.includes(v.image)) vImgs.unshift(v.image);
    if (!colorMap.has(cName)) {
      const firstImg = vImgs[0] || images[0] || '';
      colorMap.set(cName, {
        name: cName,
        hex: v.hex || '#b8b0a4',
        image: firstImg,
        images: vImgs.length > 0 ? vImgs : (firstImg ? [firstImg] : []),
      });
    } else {
      const entry = colorMap.get(cName);
      for (const im of vImgs) if (!entry.images.includes(im)) entry.images.push(im);
    }
  }
  const colors = colorMap.size > 0
    ? [...colorMap.values()]
    : (fallbackColors && fallbackColors.length > 0 ? fallbackColors : [{ name: 'Natural', hex: '#d8d0c4', image: images[0] || '/images/look/banner-runway.jpg', images: [images[0] || '/images/look/banner-runway.jpg'] }]);

  const mergedImages = [];
  const seenImg = new Set();
  for (const c of colors) {
    const cImgs = Array.isArray(c.images) && c.images.length ? c.images : [c.image];
    for (const ci of cImgs) {
      if (ci && !seenImg.has(ci)) { seenImg.add(ci); mergedImages.push(ci); }
    }
  }
  for (const im of images) {
    if (im && !seenImg.has(im)) { seenImg.add(im); mergedImages.push(im); }
  }
  if (mergedImages.length === 0 && fallbackImages.length > 0) {
    for (const im of fallbackImages) if (im && !seenImg.has(im)) { seenImg.add(im); mergedImages.push(im); }
  }
  if (mergedImages.length === 0) mergedImages.push('/images/look/banner-runway.jpg');

  const sizes = [...new Set(variants.map((v) => v.size).filter(Boolean))];
  return {
    images: mergedImages,
    variants,
    colors,
    sizes,
    details: payload.details,
    compare_at_pkr: payload.compare_at_pkr,
    seo: payload.seo,
    status: payload.status,
    trashed_at: payload.trashed_at || null,
    fit: payload.fit || '',
    model_info: payload.model_info || '',
    size_guide: payload.size_guide || null,
  };
}

export function mergeCatalogProducts(baseCatalog, overrideRows = [], categoryRows = []) {
  const base = baseCatalog || defaultProductsData.default || defaultProductsData;
  const products = (base.products || []).map((p) => ({ ...p }));
  if (!Array.isArray(overrideRows) || overrideRows.length === 0) {
    const categories = mergeCatalogCategories(base.categories, categoryRows, products);
    return { ...base, categories, products };
  }
  const byId = new Map(products.map((p, idx) => [p.id, idx]));
  const deletedIds = new Set();
  for (const row of overrideRows) {
    if (!row || !row.id) continue;
    const payload = parseImagesPayload(row.images_json);
    if (payload.status === 'deleted') {
      deletedIds.add(row.id);
      continue;
    }
    if (byId.has(row.id)) {
      const idx = byId.get(row.id);
      const orig = products[idx];
      const h = hydrateColorsAndImages(row, orig.images, orig.colors);
      const vis = row.visible !== undefined && row.visible !== null ? Boolean(Number(row.visible)) : orig.visible;
      const status = h.status || (vis ? 'published' : 'draft');
      products[idx] = {
        ...orig,
        name: row.name || orig.name,
        gender: ['women', 'men'].includes(row.gender) ? row.gender : orig.gender,
        category: row.category || orig.category,
        subcategory: row.subcategory !== undefined && row.subcategory !== null ? row.subcategory : orig.subcategory,
        price_pkr: Number.isInteger(Number(row.price_pkr)) && Number(row.price_pkr) > 0 ? Number(row.price_pkr) : orig.price_pkr,
        compare_at_pkr: h.compare_at_pkr !== null ? h.compare_at_pkr : (orig.compare_at_pkr || null),
        description: row.description !== null && row.description !== undefined ? row.description : orig.description,
        details: h.details !== null ? h.details : (orig.details || []),
        fabric: row.fabric !== null && row.fabric !== undefined ? row.fabric : orig.fabric,
        care: row.care !== null && row.care !== undefined ? row.care : orig.care,
        badge: row.badge !== undefined ? (row.badge || null) : orig.badge,
        seo: h.seo || orig.seo || null,
        fit: h.fit || orig.fit || '',
        model_info: h.model_info || orig.model_info || '',
        size_guide: h.size_guide || orig.size_guide || null,
        status,
        trashed_at: status === 'trash' ? (h.trashed_at || row.updated_at || null) : null,
        visible: status === 'published' && vis,
        images: h.images.length > 0 ? h.images : orig.images,
        variants: h.variants.length > 0 ? h.variants : orig.variants,
        colors: h.variants.length > 0 ? h.colors : orig.colors,
        sizes: h.sizes.length > 0 ? h.sizes : orig.sizes,
      };
    } else if (row.slug && row.name && Number(row.price_pkr) > 0) {
      const h = hydrateColorsAndImages(row);
      const vis = row.visible !== undefined && row.visible !== null ? Boolean(Number(row.visible)) : true;
      const status = h.status || (vis ? 'published' : 'draft');
      products.push({
        id: row.id,
        slug: row.slug,
        name: row.name,
        gender: ['women', 'men'].includes(row.gender) ? row.gender : 'women',
        category: row.category || 'new-in',
        subcategory: row.subcategory || '',
        price_pkr: Number(row.price_pkr),
        compare_at_pkr: h.compare_at_pkr || null,
        description: row.description || '',
        details: h.details || [],
        fabric: row.fabric || '',
        care: row.care || '',
        badge: row.badge || null,
        seo: h.seo || null,
        fit: h.fit || '',
        model_info: h.model_info || '',
        size_guide: h.size_guide || null,
        status,
        trashed_at: status === 'trash' ? (h.trashed_at || row.updated_at || null) : null,
        visible: status === 'published' && vis,
        images: h.images,
        variants: h.variants,
        sizes: h.sizes,
        colors: h.colors,
      });
    }
  }
  const visibleProducts = deletedIds.size ? products.filter((p) => !deletedIds.has(p.id)) : products;
  const categories = mergeCatalogCategories(base.categories, categoryRows, visibleProducts);
  return { ...base, categories, products: visibleProducts };
}

export async function syncCatalogFromDb(db) {
  const base = defaultProductsData.default || defaultProductsData;
  if (!db) {
    setProducts(base);
    return base;
  }
  let rows = [];
  let catRows = [];
  try {
    const res = await db.prepare('SELECT * FROM catalog_products').all();
    rows = (res && Array.isArray(res.results) ? res.results : []).filter((r) => r && r.id && r.name);
  } catch {}
  try {
    const cres = await db.prepare('SELECT * FROM catalog_categories').all();
    catRows = (cres && Array.isArray(cres.results) ? cres.results : []).filter((r) => r && r.id && r.category);
  } catch {}
  if (rows.length > 0 || catRows.length > 0) {
    const merged = mergeCatalogProducts(base, rows, catRows);
    setProducts(merged);
    return merged;
  }
  setProducts(base);
  return base;
}

export function findProductBySku(sku) {
  if (!PRODUCTS || !PRODUCTS.products) return null;
  for (const p of PRODUCTS.products) {
    const v = p.variants.find((x) => x.sku === sku);
    if (v) return { product: p, variant: v };
  }
  return null;
}

export function findVariant(product, sku) {
  return product.variants.find((x) => x.sku === sku) || null;
}

/**
 * Look up shipping fee by city from shipping-rates.json.
 * Falls back to "Other" rate if city not found.
 */
export function computeShipping(city, subtotal, shippingConfig) {
  if (!shippingConfig || !shippingConfig.rates) return { fee: 0, courier: null, est: null };
  const threshold = shippingConfig.free_shipping_threshold_pkr || 0;
  let matched = shippingConfig.rates.find(
    (r) => r.city && r.city.toLowerCase() === String(city).toLowerCase()
  );
  if (!matched) matched = shippingConfig.rates.find((r) => r.city === 'Other') || null;
  let fee = matched ? matched.fee_pkr : 0;
  const courier = matched ? matched.courier : null;
  const est = matched ? matched.estimated_days : null;
  if (threshold > 0 && subtotal >= threshold) fee = 0;
  return { fee, courier, est };
}

/**
 * Apply a coupon to a subtotal.
 * - percentage: discount = floor(subtotal * value / 100), capped at subtotal
 * - fixed: discount = min(value, subtotal)
 * Returns { discount, code, applied: boolean, reason }.
 */
export function applyCoupon(coupon, subtotal, nowIso) {
  if (!coupon) return { discount: 0, code: null, applied: false, reason: null };
  const code = String(coupon.code || '').trim().toUpperCase();
  if (!code) return { discount: 0, code: null, applied: false, reason: null };

  // Expiry check
  if (coupon.expires_at && nowIso > coupon.expires_at) {
    return { discount: 0, code, applied: false, reason: 'coupon_expired' };
  }
  // Usage limit
  if (coupon.usage_limit != null && coupon.used_count >= coupon.usage_limit) {
    return { discount: 0, code, applied: false, reason: 'coupon_limit_reached' };
  }
  // Minimum order
  const minOrder = coupon.min_order || 0;
  if (subtotal < minOrder) {
    return { discount: 0, code, applied: false, reason: 'min_order_not_met' };
  }

  let discount = 0;
  if (coupon.type === 'percentage') {
    const pct = Number(coupon.value);
    if (!Number.isInteger(pct) || pct < 1 || pct > 100) {
      return { discount: 0, code, applied: false, reason: 'invalid_coupon' };
    }
    discount = Math.floor((subtotal * pct) / 100);
  } else if (coupon.type === 'fixed') {
    const fixed = Number(coupon.value);
    if (!Number.isInteger(fixed) || fixed < 1) {
      return { discount: 0, code, applied: false, reason: 'invalid_coupon' };
    }
    discount = fixed;
  } else {
    return { discount: 0, code, applied: false, reason: 'invalid_coupon' };
  }

  // Discount cannot exceed subtotal
  if (discount > subtotal) discount = subtotal;
  return { discount, code, applied: true, reason: null };
}

/**
 * Compute the full order money breakdown.
 *
 * Rules:
 * - subtotal = sum(unit_price * qty)
 * - discount applies to subtotal first (coupon logic)
 * - shipping added after discount
 * - total = subtotal - discount + shipping
 * - deposit = deposit_percentage * total / 100 (floored), only if payment_type === 'deposit' and product eligible
 * - balance = total - deposit (guarantees deposit + balance === total exactly)
 * - if payment_type === 'full': deposit = 0, balance = 0
 *
 * Returns { subtotal, discount, shipping_fee, total, deposit_amount, balance_amount, perItem: [...] }
 */
export function computeOrder({ items, products, shippingConfig, paymentType, depositPercent, couponResult, nowIso }) {
  if (!products || !products.products) throw new Error('products catalog not loaded');

  // Build item snapshot with server-side prices
  const perItem = [];
  let subtotal = 0;
  for (const it of items) {
    const found = findProductBySku(it.sku);
    if (!found) throw new Error(`unknown SKU: ${it.sku}`);
    const { product, variant } = found;
    if (!product.visible) throw new Error(`product not visible: ${it.sku}`);
    const unitPrice = product.price_pkr;
    const lineTotal = unitPrice * it.qty;
    subtotal += lineTotal;
    perItem.push({
      name: product.name,
      sku: it.sku,
      qty: it.qty,
      unit_price_pkr: unitPrice,
      line_total_pkr: lineTotal,
      category: product.category,
      deposit_eligible: !!product.deposit_eligible,
    });
  }

  // Coupon applied to subtotal
  let discount = 0;
  let couponCode = null;
  if (couponResult && couponResult.applied) {
    discount = couponResult.discount;
    couponCode = couponResult.code;
  }

  // Subtotal after discount (never negative)
  const subtotalAfterDiscount = Math.max(0, subtotal - discount);

  // Shipping
  const city = (items[0] && items[0]._city) || null;
  // NOTE: city is passed separately in practice; this is a fallback.
  const { fee: shippingFee, courier, est } = computeShipping(
    city || 'Other',
    subtotalAfterDiscount,
    shippingConfig
  );

  const total = subtotalAfterDiscount + shippingFee;

  // Deposit / balance split
  let depositAmount = 0;
  let balanceAmount = 0;
  if (paymentType === 'deposit') {
    const dp = Number(depositPercent);
    if (!Number.isInteger(dp) || dp < 1 || dp > 100) {
      throw new Error('invalid deposit percentage');
    }
    // Deposit applies to ALL items only if every item is deposit_eligible.
    // Per-product eligibility: brief says "which products are deposit-eligible".
    // We require the whole cart to be deposit-eligible for deposit option.
    const allEligible = perItem.every((x) => x.deposit_eligible);
    if (!allEligible) {
      throw new Error('deposit not eligible for this cart');
    }
    depositAmount = Math.floor((total * dp) / 100);
    if (depositAmount > total) depositAmount = total;
    balanceAmount = total - depositAmount; // guarantees deposit + balance == total
  } else if (paymentType === 'full') {
    depositAmount = 0;
    balanceAmount = 0;
  } else {
    throw new Error('invalid payment type');
  }

  return {
    subtotal,
    discount,
    shipping_fee: shippingFee,
    total,
    deposit_amount: depositAmount,
    balance_amount: balanceAmount,
    coupon_code: couponCode,
    courier,
    est,
    per_item: perItem,
  };
}

/**
 * Validate that deposit + balance === total exactly (money invariant).
 */
export function assertMoneyInvariant({ total, deposit_amount, balance_amount }) {
  if (deposit_amount + balance_amount !== total) {
    throw new Error(`money invariant violated: ${deposit_amount} + ${balance_amount} !== ${total}`);
  }
  if (deposit_amount < 0 || balance_amount < 0) {
    throw new Error('negative money amount');
  }
}
