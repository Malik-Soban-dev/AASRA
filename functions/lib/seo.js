/**
 * Edge SEO, Dynamic Sitemap (with Image Sitemap), Google Merchant Feed,
 * llms.txt, Social Previews (OG/Twitter), JSON-LD & Analytics helpers.
 */

import { syncCatalogFromDb, mergeCatalogCategories } from './pricing.js';
import {
  cloneDefaultStorefrontConfig,
  resolveEffectiveStorefrontConfig,
  isWithinSchedule,
} from './storefront.js';
import { getProductReviewsSummary } from './reviews.js';

const BASE_URL = 'https://aasra.shop';

export function escapeHtmlAttr(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function escapeXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function canonicalPath(path) {
  const s = String(path || '/').trim();
  if (!s || s === '/') return '/';
  return s.replace(/\/+$/, '') || '/';
}

export function toAbsoluteSiteUrl(pathOrUrl, base = BASE_URL) {
  const s = String(pathOrUrl || '').trim();
  if (!s) return `${base}/images/look/banner-runway.jpg`;
  if (/^https?:\/\//i.test(s)) return s;
  if (s.startsWith('/')) return `${base}${s}`;
  return `${base}/${s}`;
}

export function pickFirstImageSrc(list = [], fallback = '/images/look/banner-runway.jpg') {
  for (const src of list) {
    if (!src || typeof src !== 'string') continue;
    if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(src)) continue;
    return src;
  }
  return fallback;
}

function collectProductImageUrls(product) {
  const allMedia = [
    ...(product?.images || []),
    ...((product?.colors || []).flatMap((c) => c?.images || (c?.image ? [c.image] : []))),
  ];
  const seen = new Set();
  const out = [];
  for (const m of allMedia) {
    if (!m || typeof m !== 'string') continue;
    if (/\.(mp4|webm|mov|m4v)(\?|$)/i.test(m)) continue;
    const abs = toAbsoluteSiteUrl(m);
    if (seen.has(abs)) continue;
    seen.add(abs);
    out.push(abs);
  }
  return out;
}

async function loadProductStockMap(db, skus = []) {
  const map = new Map();
  if (!db || !skus.length) return map;
  try {
    const res = await db.prepare('SELECT sku, quantity_available FROM product_stock').all();
    for (const row of (res?.results || [])) {
      if (row?.sku) map.set(row.sku, Number(row.quantity_available) || 0);
    }
  } catch {}
  return map;
}

function resolveProductAvailability(product, stockMap) {
  const variants = Array.isArray(product?.variants) ? product.variants : [];
  if (!variants.length || !stockMap || stockMap.size === 0) {
    return { schema: 'https://schema.org/InStock', merchant: 'in_stock' };
  }
  let matchedAny = false;
  let totalAvail = 0;
  for (const v of variants) {
    if (v?.sku && stockMap.has(v.sku)) {
      matchedAny = true;
      totalAvail += Math.max(0, stockMap.get(v.sku) || 0);
    }
  }
  if (!matchedAny) return { schema: 'https://schema.org/InStock', merchant: 'in_stock' };
  return totalAvail > 0
    ? { schema: 'https://schema.org/InStock', merchant: 'in_stock' }
    : { schema: 'https://schema.org/OutOfStock', merchant: 'out_of_stock' };
}

function buildRichProductSchema({
  product,
  canonical,
  siteName = 'AASRA',
  seoCfg = {},
  shippingCfg = {},
  availabilitySchema = 'https://schema.org/InStock',
  revSummary = null,
}) {
  const imgs = collectProductImageUrls(product);
  const firstSku = product?.variants?.[0]?.sku || product?.id || product?.slug;
  const colorNames = [...new Set((product?.colors || []).map((c) => c?.name).filter(Boolean))];
  const freeThresh = Math.max(0, Number(shippingCfg?.free_shipping_threshold_pkr ?? 20000));
  const defaultFee = Number(product?.price_pkr) >= freeThresh ? 0 : 250;
  const dispatchDays = Math.max(1, Number(shippingCfg?.dispatch_time_days ?? 2));
  const description = product?.seo?.description || product?.description || `${product?.name} — handloom clothing made slowly in Pakistan.`;

  const productLd = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    sku: firstSku,
    url: canonical,
    image: imgs.length ? imgs : [toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg')],
    description,
    category: [product.gender === 'women' ? 'Women' : 'Men', product.category, product.subcategory].filter(Boolean).join(' > '),
    material: product.fabric || undefined,
    color: colorNames.length ? colorNames.join(', ') : undefined,
    brand: { '@type': 'Brand', name: siteName },
    offers: {
      '@type': 'Offer',
      priceCurrency: 'PKR',
      price: Number(product.price_pkr) || 0,
      availability: availabilitySchema,
      itemCondition: 'https://schema.org/NewCondition',
      url: canonical,
      seller: { '@type': 'Organization', name: siteName, url: BASE_URL },
      shippingDetails: {
        '@type': 'OfferShippingDetails',
        shippingRate: {
          '@type': 'MonetaryAmount',
          value: defaultFee,
          currency: 'PKR',
        },
        shippingDestination: {
          '@type': 'DefinedRegion',
          addressCountry: 'PK',
        },
        deliveryTime: {
          '@type': 'ShippingDeliveryTime',
          handlingTime: { '@type': 'QuantitativeValue', minValue: 1, maxValue: dispatchDays, unitCode: 'DAY' },
          transitTime: { '@type': 'QuantitativeValue', minValue: 2, maxValue: 5, unitCode: 'DAY' },
        },
      },
      hasMerchantReturnPolicy: {
        '@type': 'MerchantReturnPolicy',
        applicableCountry: 'PK',
        returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow',
        merchantReturnDays: 7,
        returnMethod: 'https://schema.org/ReturnByMail',
      },
    },
  };

  if (revSummary && revSummary.stats?.count > 0) {
    productLd.aggregateRating = {
      '@type': 'AggregateRating',
      ratingValue: revSummary.stats.average,
      reviewCount: revSummary.stats.count,
    };
    const reviewItems = (revSummary.reviews || []).slice(0, 5).map((r) => ({
      '@type': 'Review',
      author: { '@type': 'Person', name: r.author_name || 'Verified Customer' },
      datePublished: r.created_at ? String(r.created_at).slice(0, 10) : undefined,
      name: r.title || undefined,
      reviewBody: r.body || undefined,
      reviewRating: {
        '@type': 'Rating',
        ratingValue: r.rating,
        bestRating: 5,
        worstRating: 1,
      },
    }));
    if (reviewItems.length) productLd.review = reviewItems;
  }

  return productLd;
}

export async function buildDynamicSitemapXml(env, baseProductsData) {
  const baseData = (baseProductsData && baseProductsData.default) || baseProductsData || { products: [], categories: { women: [], men: [] } };
  const baseSlugs = new Set((baseData.products || []).map((p) => p.slug));

  const staticPaths = [
    '/',
    '/shop',
    '/women',
    '/men',
    '/new-arrivals',
    '/gifts',
    '/about',
    '/services',
    '/shipping',
    '/return-policy',
    '/deposit-policy',
    '/faq',
    '/size-guide',
    '/contact',
    '/appointment',
    '/boutiques',
    '/responsibility',
    '/journal',
    '/journal/the-dhurrie',
    '/journal/caring-for-linen',
    '/journal/the-winter-table',
  ];

  const entries = staticPaths.map((p) => ({ loc: `${BASE_URL}${canonicalPath(p)}`, lastmod: '', images: [] }));
  const seen = new Set(entries.map((e) => e.loc));
  const addEntry = (path, lastmod = '', images = []) => {
    const loc = path.includes('?') ? `${BASE_URL}${path}` : `${BASE_URL}${canonicalPath(path)}`;
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push({
      loc,
      lastmod: lastmod ? String(lastmod).slice(0, 10) : '',
      images: Array.isArray(images) ? images.slice(0, 5) : [],
    });
  };

  // Categories (static + D1)
  let categoryRows = [];
  if (env?.DB) {
    try {
      const cres = await env.DB.prepare(
        'SELECT id, gender, category, label, subcategories_json, visible, updated_at FROM catalog_categories'
      ).all();
      categoryRows = cres?.results || [];
    } catch {}
  }
  const mergedCats = mergeCatalogCategories(baseData.categories || { women: [], men: [] }, categoryRows);
  for (const g of ['women', 'men']) {
    for (const c of (mergedCats[g] || [])) {
      if (c.visible === false) continue;
      addEntry(`/${g}/${c.category}`);
      for (const s of (c.subcategories || [])) {
        addEntry(`/${g}/${c.category}/${s.key}`);
      }
    }
  }

  // Products (static + D1 overrides + newly added products) with Image Sitemap entries
  const catalog = await syncCatalogFromDb(env?.DB);
  for (const p of (catalog.products || [])) {
    if (!p || p.visible === false || p.deleted_at) continue;
    const imgObjs = collectProductImageUrls(p).slice(0, 5).map((url) => ({
      loc: url,
      title: p.name || '',
    }));
    if (baseSlugs.has(p.slug)) {
      addEntry(`/product/${p.slug}`, p.updated_at || '', imgObjs);
    } else {
      addEntry(`/item?slug=${encodeURIComponent(p.slug)}`, p.updated_at || '', imgObjs);
    }
  }

  // Published Storefront Studio campaigns
  if (env?.DB) {
    try {
      const lres = await env.DB.prepare(
        "SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'"
      ).all();
      const rows = lres?.results || [];
      const resolved = rows.length
        ? resolveEffectiveStorefrontConfig(rows, { previewDraft: false })
        : { config: cloneDefaultStorefrontConfig() };
      for (const cp of (resolved.config.custom_pages || [])) {
        if (!cp || !cp.slug || !isWithinSchedule(cp)) continue;
        addEntry(`/campaign/${cp.slug}`);
      }
    } catch {}

    // Published Blog / Journal posts
    try {
      const pres = await env.DB.prepare(
        "SELECT slug, title, featured_image, updated_at, published_at FROM blog_posts WHERE status = 'published' ORDER BY COALESCE(NULLIF(published_at, ''), created_at) DESC LIMIT 500"
      ).all();
      for (const row of (pres?.results || [])) {
        if (!row?.slug) continue;
        const postImgs = row.featured_image ? [{ loc: toAbsoluteSiteUrl(row.featured_image), title: row.title || '' }] : [];
        addEntry(`/journal/${row.slug}`, row.updated_at || row.published_at || '', postImgs);
      }
    } catch {}

    // Published Dynamic Site Pages
    try {
      const sres = await env.DB.prepare(
        "SELECT path, updated_at, show_in_sitemap, noindex FROM site_pages WHERE status = 'published' ORDER BY updated_at DESC LIMIT 300"
      ).all();
      for (const row of (sres?.results || [])) {
        if (!row?.path || Number(row.show_in_sitemap) === 0 || Number(row.noindex) === 1) continue;
        addEntry(row.path, row.updated_at || '');
      }
    } catch {}
  }

  const body = entries
    .map((e) => {
      const parts = [`<loc>${escapeXml(e.loc)}</loc>`];
      if (e.lastmod) parts.push(`<lastmod>${escapeXml(e.lastmod)}</lastmod>`);
      for (const im of (e.images || [])) {
        if (!im?.loc) continue;
        parts.push(`<image:image><image:loc>${escapeXml(im.loc)}</image:loc>${im.title ? `<image:title>${escapeXml(im.title)}</image:title>` : ''}</image:image>`);
      }
      return `  <url>${parts.join('')}</url>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${body}\n</urlset>`;
}

export async function buildGoogleMerchantFeedXml(env, baseProductsData) {
  const baseData = (baseProductsData && baseProductsData.default) || baseProductsData || { products: [] };
  const baseSlugs = new Set((baseData.products || []).map((p) => p.slug));
  const catalog = await syncCatalogFromDb(env?.DB);
  const stockMap = await loadProductStockMap(env?.DB, (catalog.products || []).flatMap((p) => (p.variants || []).map((v) => v.sku)));

  let shippingCfg = { free_shipping_threshold_pkr: 20000 };
  if (env?.DB) {
    try {
      const lres = await env.DB.prepare("SELECT id, config_json FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'").all();
      const resolved = lres?.results?.length ? resolveEffectiveStorefrontConfig(lres.results, { previewDraft: false }) : null;
      if (resolved?.config?.shipping) shippingCfg = resolved.config.shipping;
    } catch {}
  }
  const freeThresh = Math.max(0, Number(shippingCfg?.free_shipping_threshold_pkr ?? 20000));

  const itemsXml = (catalog.products || [])
    .filter((p) => p && p.visible !== false && !p.deleted_at)
    .map((p) => {
      const imgs = collectProductImageUrls(p);
      const link = baseSlugs.has(p.slug)
        ? `${BASE_URL}/product/${p.slug}`
        : `${BASE_URL}/item?slug=${encodeURIComponent(p.slug)}`;
      const avail = resolveProductAvailability(p, stockMap).merchant;
      const price = Math.max(0, Number(p.price_pkr) || 0);
      const compareAt = Number(p.compare_at_pkr) > price ? Number(p.compare_at_pkr) : 0;
      const shipFee = price >= freeThresh ? 0 : 250;
      const desc = (p.seo?.description || p.description || `${p.name} — Handloom clothing made in Pakistan.`).slice(0, 4000);
      const lines = [
        `      <g:id>${escapeXml(p.id || p.slug)}</g:id>`,
        `      <g:title>${escapeXml((p.seo?.title || p.name || '').slice(0, 150))}</g:title>`,
        `      <g:description>${escapeXml(desc)}</g:description>`,
        `      <g:link>${escapeXml(link)}</g:link>`,
        `      <g:image_link>${escapeXml(imgs[0] || `${BASE_URL}/images/look/banner-runway.jpg`)}</g:image_link>`,
        ...imgs.slice(1, 5).map((u) => `      <g:additional_image_link>${escapeXml(u)}</g:additional_image_link>`),
        `      <g:condition>new</g:condition>`,
        `      <g:availability>${avail}</g:availability>`,
        compareAt
          ? `      <g:price>${compareAt} PKR</g:price>\n      <g:sale_price>${price} PKR</g:sale_price>`
          : `      <g:price>${price} PKR</g:price>`,
        `      <g:brand>AASRA</g:brand>`,
        `      <g:google_product_category>${escapeXml('Apparel & Accessories > Clothing')}</g:google_product_category>`,
        `      <g:product_type>${escapeXml(`${p.gender === 'women' ? 'Women' : 'Men'} > ${p.category || 'Apparel'}`)}</g:product_type>`,
        `      <g:gender>${p.gender === 'women' ? 'female' : 'male'}</g:gender>`,
        p.fabric ? `      <g:material>${escapeXml(p.fabric)}</g:material>` : '',
        `      <g:shipping><g:country>PK</g:country><g:service>TCS Standard</g:service><g:price>${shipFee} PKR</g:price></g:shipping>`,
      ].filter(Boolean);
      return `    <item>\n${lines.join('\n')}\n    </item>`;
    })
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">\n  <channel>\n    <title>AASRA — Product Feed</title>\n    <link>${BASE_URL}</link>\n    <description>AASRA handloom apparel catalog for Google Merchant Center (PKR).</description>\n${itemsXml}\n  </channel>\n</rss>`;
}

export async function buildLlmsTxt(env, cfg, baseProductsData) {
  const baseData = (baseProductsData && baseProductsData.default) || baseProductsData || { products: [] };
  const baseSlugs = new Set((baseData.products || []).map((p) => p.slug));
  const catalog = await syncCatalogFromDb(env?.DB);
  const seoCfg = cfg?.seo || {};
  const shipCfg = cfg?.shipping || {};
  const contactCfg = cfg?.contact || {};
  const freeThresh = Number(shipCfg.free_shipping_threshold_pkr ?? 20000).toLocaleString('en-PK');
  const visibleProducts = (catalog.products || []).filter((p) => p && p.visible !== false && !p.deleted_at);

  const lines = [
    `# ${seoCfg.og_site_name || 'AASRA'}`,
    '',
    `> ${seoCfg.default_description || 'Handloom linen, natural dyes and small-batch clothing for women and men, made slowly in Pakistan.'}`,
    '',
    '## Store Summary',
    `- Website: ${BASE_URL}`,
    '- Model: Online-only atelier delivering across Pakistan (TCS & courier nationwide)',
    '- Payment: Prepaid online in PKR (Amanah policy — no Cash on Delivery)',
    `- Free Shipping: Complimentary shipping on orders over PKR ${freeThresh}`,
    '- Returns: 7-day return & exchange window on unworn pieces',
    `- Concierge Email: ${contactCfg.email || 'orders@aasra.shop'}`,
    '',
    '## Main Collections',
    `- [All Products](${BASE_URL}/shop)`,
    `- [Women](${BASE_URL}/women)`,
    `- [Men](${BASE_URL}/men)`,
    `- [New Arrivals](${BASE_URL}/new-arrivals)`,
    `- [Size & Care Guide](${BASE_URL}/size-guide)`,
    `- [Shipping & Returns](${BASE_URL}/shipping)`,
    `- [Journal](${BASE_URL}/journal)`,
    '',
    '## Active Catalog Highlights',
    ...visibleProducts.slice(0, 24).map((p) => {
      const link = baseSlugs.has(p.slug) ? `${BASE_URL}/product/${p.slug}` : `${BASE_URL}/item?slug=${encodeURIComponent(p.slug)}`;
      return `- [${p.name}](${link}) — PKR ${Number(p.price_pkr).toLocaleString('en-PK')} (${p.gender === 'women' ? 'Women' : 'Men'} · ${p.category})`;
    }),
    '',
    '## Crawlers & Feeds',
    `- Sitemap: ${BASE_URL}/sitemap.xml`,
    `- Product Feed: ${BASE_URL}/feeds/google-merchant.xml`,
  ];
  return lines.join('\n');
}

export async function resolveEdgePageSeo({
  url,
  cfg,
  env,
  campaignSlug = null,
  dynamicCategoryCtx = null,
  dynamicPost = null,
  dynamicSitePage = null,
  dynamicItemSlug = null,
}) {
  const path = canonicalPath(url.pathname);
  const seoCfg = cfg?.seo || {};
  const contactCfg = cfg?.contact || {};
  const shippingCfg = cfg?.shipping || {};
  const siteName = seoCfg.og_site_name || 'AASRA';

  // -1. Dynamic Site Page override / custom page (from D1 site_pages)
  if (dynamicSitePage && (dynamicSitePage.seo_title || dynamicSitePage.seo_description || dynamicSitePage.og_image || !dynamicSitePage.is_builtin)) {
    const title = dynamicSitePage.seo_title || `${dynamicSitePage.title} — ${siteName}`;
    const description = dynamicSitePage.seo_description || dynamicSitePage.subtitle || seoCfg.default_description || 'Handloom clothing made slowly in Pakistan.';
    const pagePath = canonicalPath(dynamicSitePage.path || path);
    const canonical = `${BASE_URL}${pagePath}`;
    const ogImg = toAbsoluteSiteUrl(dynamicSitePage.og_image || dynamicSitePage.hero_img || seoCfg.og_image || '/images/look/banner-runway.jpg');
    return {
      overrideMeta: true,
      removeNoindex: !dynamicSitePage.noindex,
      forceNoindex: Boolean(dynamicSitePage.noindex),
      title,
      description,
      canonical,
      ogTitle: title,
      ogDescription: description,
      ogImage: ogImg,
      ogType: 'website',
      jsonLd: [{
        '@context': 'https://schema.org',
        '@type': 'WebPage',
        name: dynamicSitePage.title,
        description,
        url: canonical,
      }],
    };
  }

  // 0. Dynamic Blog / Journal post (/journal/<slug> or /blog/<slug>)
  if (dynamicPost) {
    const title = dynamicPost.seo_title || `${dynamicPost.title} — ${siteName}`;
    const description = dynamicPost.seo_description || dynamicPost.excerpt || `${dynamicPost.title} — AASRA Journal.`;
    const canonical = dynamicPost.canonical_url || `${BASE_URL}/journal/${dynamicPost.slug}`;
    const ogImg = toAbsoluteSiteUrl(dynamicPost.og_image || dynamicPost.featured_image || seoCfg.og_image || '/images/look/banner-runway.jpg');
    const articleLd = {
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: dynamicPost.title,
      description,
      image: [ogImg],
      datePublished: dynamicPost.published_at || dynamicPost.created_at || undefined,
      dateModified: dynamicPost.updated_at || dynamicPost.published_at || undefined,
      author: { '@type': 'Organization', name: dynamicPost.author || siteName },
      publisher: { '@type': 'Organization', name: siteName, url: BASE_URL },
      mainEntityOfPage: { '@type': 'WebPage', '@id': canonical },
    };
    const breadcrumbLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL },
        { '@type': 'ListItem', position: 2, name: 'Journal', item: `${BASE_URL}/journal` },
        { '@type': 'ListItem', position: 3, name: dynamicPost.title, item: canonical },
      ],
    };
    return {
      overrideMeta: true,
      removeNoindex: true,
      title,
      description,
      canonical,
      ogTitle: title,
      ogDescription: description,
      ogImage: ogImg,
      ogType: 'article',
      jsonLd: [articleLd, breadcrumbLd],
    };
  }

  // 1. Product Page — unified live D1 SEO + Rich Product Schema for BOTH /item?slug=... AND /product/<slug>
  const prodMatch = path.match(/^\/product\/([a-z0-9-]+)$/i);
  const requestedSlug = (path === '/item' ? (url.searchParams.get('slug') || '') : (dynamicItemSlug || prodMatch?.[1] || '')).trim();
  if ((path === '/item' || prodMatch) && requestedSlug) {
    try {
      const catalog = await syncCatalogFromDb(env?.DB);
      const anyMatch = (catalog.products || []).find((p) => p.slug === requestedSlug);
      if (anyMatch && (anyMatch.deleted_at || anyMatch.visible === false)) {
        return {
          overrideMeta: true,
          forceNoindex: true,
          removeNoindex: false,
          replaceJsonLd: true,
          title: `Product unavailable — ${siteName}`,
          description: 'This product is currently unavailable.',
          canonical: `${BASE_URL}${path === '/item' ? `/item?slug=${encodeURIComponent(requestedSlug)}` : `/product/${requestedSlug}`}`,
          ogTitle: `Product unavailable — ${siteName}`,
          ogDescription: 'This product is currently unavailable.',
          ogImage: toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg'),
          ogType: 'website',
          jsonLd: [],
        };
      }
      const product = anyMatch;
      if (product) {
        const imgs = collectProductImageUrls(product);
        const firstImg = imgs[0] || toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg');
        const title = product.seo?.title || `${product.name} — ${siteName}`;
        const description = product.seo?.description || product.description || `${product.name} — handloom clothing made slowly in Pakistan.`;
        const canonical = path === '/item'
          ? `${BASE_URL}/item?slug=${encodeURIComponent(product.slug)}`
          : `${BASE_URL}/product/${product.slug}`;
        const [revSummary, stockMap] = await Promise.all([
          getProductReviewsSummary(env?.DB, product.slug),
          loadProductStockMap(env?.DB, (product.variants || []).map((v) => v.sku)),
        ]);
        const avail = resolveProductAvailability(product, stockMap);
        const productLd = buildRichProductSchema({
          product,
          canonical,
          siteName,
          seoCfg,
          shippingCfg,
          availabilitySchema: avail.schema,
          revSummary,
        });
        const breadcrumbLd = {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL },
            { '@type': 'ListItem', position: 2, name: product.gender === 'women' ? 'Women' : 'Men', item: `${BASE_URL}/${product.gender}` },
            { '@type': 'ListItem', position: 3, name: product.name, item: canonical },
          ],
        };
        return {
          overrideMeta: true,
          removeNoindex: true,
          replaceJsonLd: true,
          title,
          description,
          canonical,
          ogTitle: title,
          ogDescription: description,
          ogImage: firstImg,
          ogType: 'product',
          jsonLd: [productLd, breadcrumbLd],
        };
      }
    } catch {}
  }

  // 2. Dynamic category route (/<gender>/<category>(/<sub>)) with CollectionPage + ItemList
  if (dynamicCategoryCtx) {
    const gLabel = dynamicCategoryCtx.gender === 'women' ? 'Women' : 'Men';
    const catTitle = dynamicCategoryCtx.label || dynamicCategoryCtx.category;
    const subPart = dynamicCategoryCtx.sub ? ` / ${dynamicCategoryCtx.sub}` : '';
    const title = `${catTitle}${subPart} — ${gLabel} — ${siteName}`;
    const description = `Explore ${catTitle} for ${gLabel.toLowerCase()} at ${siteName} — small-batch handloom clothing made in Pakistan.`;
    const canonical = `${BASE_URL}${path}`;
    const catalog = await syncCatalogFromDb(env?.DB).catch(() => ({ products: [] }));
    const matching = (catalog.products || []).filter(
      (p) => p && p.visible !== false && !p.deleted_at && p.gender === dynamicCategoryCtx.gender && p.category === dynamicCategoryCtx.category
        && (!dynamicCategoryCtx.sub || p.subcategory === dynamicCategoryCtx.sub)
    );
    const breadcrumbLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL },
        { '@type': 'ListItem', position: 2, name: gLabel, item: `${BASE_URL}/${dynamicCategoryCtx.gender}` },
        { '@type': 'ListItem', position: 3, name: catTitle, item: canonical },
      ],
    };
    const collectionLd = {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: `${catTitle} — ${gLabel}`,
      description,
      url: canonical,
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: matching.length,
        itemListElement: matching.slice(0, 12).map((p, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          name: p.name,
          url: `${BASE_URL}/product/${p.slug}`,
        })),
      },
    };
    return {
      overrideMeta: true,
      title,
      description,
      canonical,
      ogTitle: title,
      ogDescription: description,
      ogImage: toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg'),
      ogType: 'website',
      jsonLd: [collectionLd, breadcrumbLd],
    };
  }

  // 3. Built-in Collection pages (/shop, /women, /men, /new-arrivals, /gifts) -> CollectionPage + ItemList
  if (['/shop', '/women', '/men', '/new-arrivals', '/gifts'].includes(path)) {
    try {
      const catalog = await syncCatalogFromDb(env?.DB);
      const list = (catalog.products || []).filter((p) => {
        if (!p || p.visible === false || p.deleted_at) return false;
        if (path === '/women') return p.gender === 'women';
        if (path === '/men') return p.gender === 'men';
        return true;
      });
      const labelMap = {
        '/shop': 'Shop All',
        '/women': 'Women',
        '/men': 'Men',
        '/new-arrivals': 'New Arrivals',
        '/gifts': 'Gift Selection',
      };
      const colName = labelMap[path] || 'Collection';
      const canonical = `${BASE_URL}${path}`;
      const collectionLd = {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: `${colName} — ${siteName}`,
        url: canonical,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: list.length,
          itemListElement: list.slice(0, 12).map((p, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            name: p.name,
            url: `${BASE_URL}/product/${p.slug}`,
          })),
        },
      };
      const breadcrumbLd = {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL },
          { '@type': 'ListItem', position: 2, name: colName, item: canonical },
        ],
      };
      return {
        overrideMeta: false,
        jsonLd: [collectionLd, breadcrumbLd],
      };
    } catch {}
  }

  // 4. Custom campaign page (/campaign/<slug>)
  if (campaignSlug) {
    const cp = (cfg?.custom_pages || []).find((p) => p.slug === campaignSlug);
    if (cp) {
      let heroImg = cp.og_image || '';
      if (!heroImg && Array.isArray(cp.blocks)) {
        for (const b of cp.blocks) {
          if (b && b.image) { heroImg = b.image; break; }
          if (b && Array.isArray(b.slides) && b.slides[0]?.image) { heroImg = b.slides[0].image; break; }
        }
      }
      const title = `${cp.title} — ${siteName}`;
      const description = cp.description || seoCfg.default_description || 'Handloom clothing made slowly in Pakistan.';
      const canonical = `${BASE_URL}/campaign/${cp.slug}`;
      return {
        overrideMeta: true,
        title,
        description,
        canonical,
        ogTitle: title,
        ogDescription: description,
        ogImage: toAbsoluteSiteUrl(heroImg || seoCfg.og_image || '/images/look/banner-runway.jpg'),
        ogType: 'website',
        jsonLd: [{
          '@context': 'https://schema.org',
          '@type': 'CollectionPage',
          name: cp.title,
          description,
          url: canonical,
        }],
      };
    }
  }

  // 5. Homepage overrides from Storefront Studio Global SEO + upgraded Organization/WebSite JSON-LD
  if (path === '/') {
    const title = seoCfg.default_title || 'AASRA — Wear the slow made';
    const description = seoCfg.default_description || 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.';
    const ogImg = toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg');
    const sameAs = [
      contactCfg.instagram_url,
      contactCfg.facebook_url,
      contactCfg.tiktok_url,
      contactCfg.youtube_url,
    ].filter((u) => /^https?:\/\//i.test(String(u || '').trim()));

    const orgLd = {
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: siteName,
      url: BASE_URL,
      logo: ogImg,
      description,
      ...(sameAs.length ? { sameAs } : {}),
      contactPoint: {
        '@type': 'ContactPoint',
        contactType: 'customer service',
        email: contactCfg.email || 'orders@aasra.shop',
        areaServed: 'PK',
        availableLanguage: ['English', 'Urdu'],
      },
    };
    const webSiteLd = {
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: siteName,
      url: BASE_URL,
      potentialAction: {
        '@type': 'SearchAction',
        target: `${BASE_URL}/shop?q={search_term_string}`,
        'query-input': 'required name=search_term_string',
      },
    };
    return {
      overrideMeta: Boolean(seoCfg.default_title || seoCfg.default_description || seoCfg.og_image),
      replaceJsonLd: true,
      title,
      description,
      canonical: `${BASE_URL}/`,
      ogTitle: title,
      ogDescription: description,
      ogImage: ogImg,
      ogType: 'website',
      jsonLd: [orgLd, webSiteLd],
    };
  }

  return { overrideMeta: false, jsonLd: [] };
}

export function buildVerificationAndAnalyticsHtml({ seo = {}, nonce = '' } = {}) {
  const chunks = [];
  const gsv = String(seo.google_site_verification || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const mdv = String(seo.meta_domain_verification || '').replace(/[^a-zA-Z0-9_-]/g, '');
  const tw = String(seo.twitter_handle || '').replace(/[^a-zA-Z0-9_@]/g, '');
  const siteName = escapeHtmlAttr(seo.og_site_name || 'AASRA');

  chunks.push(`<meta property="og:site_name" content="${siteName}" />`);
  if (tw) chunks.push(`<meta name="twitter:site" content="${escapeHtmlAttr(tw)}" />`);
  if (gsv) chunks.push(`<meta name="google-site-verification" content="${escapeHtmlAttr(gsv)}" />`);
  if (mdv) chunks.push(`<meta name="facebook-domain-verification" content="${escapeHtmlAttr(mdv)}" />`);

  const ga4 = /^G-[A-Z0-9]{4,20}$/.test(String(seo.ga4_id || '')) ? seo.ga4_id : '';
  const mp = /^\d{6,24}$/.test(String(seo.meta_pixel_id || '')) ? seo.meta_pixel_id : '';
  const tp = /^[A-Za-z0-9_-]{6,36}$/.test(String(seo.tiktok_pixel_id || '')) ? seo.tiktok_pixel_id : '';

  if (ga4) {
    chunks.push(`<script async src="https://www.googletagmanager.com/gtag/js?id=${ga4}" nonce="${nonce}"></script>`);
    chunks.push(`<script nonce="${nonce}">window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;gtag('js',new Date());gtag('config','${ga4}');</script>`);
  }
  if (mp) {
    chunks.push(`<script nonce="${nonce}">!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${mp}');fbq('track','PageView');</script>`);
  }
  if (tp) {
    chunks.push(`<script nonce="${nonce}">!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.load=function(e){var i="https://analytics.tiktok.com/i18n/pixel/events.js";ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=i;var n=d.createElement("script");n.type="text/javascript";n.async=!0;n.src=i+"?sdkid="+e+"&lib="+t;var a=d.getElementsByTagName("script")[0];a.parentNode.insertBefore(n,a)};ttq.load('${tp}');ttq.page()}(window,document,'ttq');</script>`);
  }

  return chunks.join('');
}
