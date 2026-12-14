/**
 * Edge SEO, Dynamic Sitemap, Social Previews (OG/Twitter), JSON-LD & Analytics helpers.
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

  const entries = staticPaths.map((p) => ({ loc: `${BASE_URL}${p}`, lastmod: '' }));
  const seen = new Set(entries.map((e) => e.loc));
  const addEntry = (path, lastmod = '') => {
    const loc = `${BASE_URL}${path}`;
    if (seen.has(loc)) return;
    seen.add(loc);
    entries.push({ loc, lastmod: lastmod ? String(lastmod).slice(0, 10) : '' });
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

  // Products (static + D1 overrides + newly added products)
  const catalog = await syncCatalogFromDb(env?.DB);
  for (const p of (catalog.products || [])) {
    if (!p || p.visible === false || p.deleted_at) continue;
    if (baseSlugs.has(p.slug)) {
      addEntry(`/product/${p.slug}`, p.updated_at || '');
    } else {
      addEntry(`/item?slug=${encodeURIComponent(p.slug)}`, p.updated_at || '');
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
        "SELECT slug, updated_at, published_at FROM blog_posts WHERE status = 'published' ORDER BY COALESCE(NULLIF(published_at, ''), created_at) DESC LIMIT 500"
      ).all();
      for (const row of (pres?.results || [])) {
        if (!row?.slug) continue;
        addEntry(`/journal/${row.slug}`, row.updated_at || row.published_at || '');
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
    .map((e) => e.lastmod
      ? `  <url><loc>${escapeXml(e.loc)}</loc><lastmod>${escapeXml(e.lastmod)}</lastmod></url>`
      : `  <url><loc>${escapeXml(e.loc)}</loc></url>`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>`;
}

export async function resolveEdgePageSeo({
  url,
  cfg,
  env,
  campaignSlug = null,
  dynamicCategoryCtx = null,
  dynamicPost = null,
  dynamicSitePage = null,
}) {
  const path = url.pathname;
  const seoCfg = cfg?.seo || {};
  const siteName = seoCfg.og_site_name || 'AASRA';

  // -1. Dynamic Site Page override / custom page (from D1 site_pages)
  if (dynamicSitePage && (dynamicSitePage.seo_title || dynamicSitePage.seo_description || dynamicSitePage.og_image || !dynamicSitePage.is_builtin)) {
    const title = dynamicSitePage.seo_title || `${dynamicSitePage.title} — ${siteName}`;
    const description = dynamicSitePage.seo_description || dynamicSitePage.subtitle || seoCfg.default_description || 'Handloom clothing made slowly in Pakistan.';
    const pagePath = dynamicSitePage.path || path;
    const canonical = `${BASE_URL}${pagePath === '/' ? '/' : pagePath}`;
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

  // 1. Dynamic product shell (/item?slug=...)
  if (path === '/item' || path === '/item/') {
    const slug = (url.searchParams.get('slug') || '').trim();
    if (slug) {
      try {
        const catalog = await syncCatalogFromDb(env?.DB);
        const product = (catalog.products || []).find((p) => p.slug === slug && !p.deleted_at && p.visible !== false);
        if (product) {
          const allMedia = [
            ...(product.images || []),
            ...((product.colors || []).flatMap((c) => c.images || (c.image ? [c.image] : []))),
          ];
          const firstImg = pickFirstImageSrc(allMedia, seoCfg.og_image || '/images/look/banner-runway.jpg');
          const title = product.seo?.title || `${product.name} — ${siteName}`;
          const description = product.seo?.description || product.description || `${product.name} — handloom clothing made slowly in Pakistan.`;
          const canonical = `${BASE_URL}/item?slug=${encodeURIComponent(product.slug)}`;
          const revSummary = await getProductReviewsSummary(env?.DB, product.slug);
          const productLd = {
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: product.name,
            image: allMedia.filter((m) => !/\.(mp4|webm|mov|m4v)(\?|$)/i.test(m)).map((m) => toAbsoluteSiteUrl(m)),
            description,
            brand: { '@type': 'Brand', name: siteName },
            offers: {
              '@type': 'Offer',
              priceCurrency: 'PKR',
              price: product.price_pkr,
              availability: 'https://schema.org/InStock',
              url: canonical,
            },
          };
          if (revSummary.stats.count > 0) {
            productLd.aggregateRating = {
              '@type': 'AggregateRating',
              ratingValue: revSummary.stats.average,
              reviewCount: revSummary.stats.count,
            };
          }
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
            title,
            description,
            canonical,
            ogTitle: title,
            ogDescription: description,
            ogImage: toAbsoluteSiteUrl(firstImg),
            ogType: 'product',
            jsonLd: [productLd, breadcrumbLd],
          };
        }
      } catch {}
    }
  }

  // 2. Static product page (/product/<slug>) — attach live AggregateRating if approved reviews exist
  const prodMatch = path.match(/^\/product\/([a-z0-9-]+)\/?$/i);
  if (prodMatch && env?.DB) {
    try {
      const slug = prodMatch[1].toLowerCase();
      const revSummary = await getProductReviewsSummary(env.DB, slug);
      if (revSummary.stats.count > 0) {
        return {
          overrideMeta: false,
          jsonLd: [{
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: slug.replace(/-/g, ' '),
            aggregateRating: {
              '@type': 'AggregateRating',
              ratingValue: revSummary.stats.average,
              reviewCount: revSummary.stats.count,
            },
          }],
        };
      }
    } catch {}
  }

  // 3. Dynamic category route (/<gender>/<category>(/<sub>))
  if (dynamicCategoryCtx) {
    const gLabel = dynamicCategoryCtx.gender === 'women' ? 'Women' : 'Men';
    const catTitle = dynamicCategoryCtx.label || dynamicCategoryCtx.category;
    const subPart = dynamicCategoryCtx.sub ? ` / ${dynamicCategoryCtx.sub}` : '';
    const title = `${catTitle}${subPart} — ${gLabel} — ${siteName}`;
    const description = `Explore ${catTitle} for ${gLabel.toLowerCase()} at ${siteName} — small-batch handloom clothing made in Pakistan.`;
    const canonical = `${BASE_URL}${path}`;
    const breadcrumbLd = {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: 'Home', item: BASE_URL },
        { '@type': 'ListItem', position: 2, name: gLabel, item: `${BASE_URL}/${dynamicCategoryCtx.gender}` },
        { '@type': 'ListItem', position: 3, name: catTitle, item: canonical },
      ],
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
      jsonLd: [breadcrumbLd],
    };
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

  // 5. Homepage overrides from Storefront Studio Global SEO
  if (path === '/' && (seoCfg.default_title || seoCfg.default_description || seoCfg.og_image)) {
    return {
      overrideMeta: true,
      title: seoCfg.default_title || 'AASRA — Wear the slow made',
      description: seoCfg.default_description || 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
      canonical: `${BASE_URL}/`,
      ogTitle: seoCfg.default_title || 'AASRA — Wear the slow made',
      ogDescription: seoCfg.default_description || 'Handloom linen, natural dyes and small runs, made close to home in Pakistan.',
      ogImage: toAbsoluteSiteUrl(seoCfg.og_image || '/images/look/banner-runway.jpg'),
      ogType: 'website',
      jsonLd: [],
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
