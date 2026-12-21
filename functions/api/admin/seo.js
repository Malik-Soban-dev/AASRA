/**
 * GET  /api/admin/seo -> Live SEO Readiness Score, Gaps, Crawler Feed counts & Update Tracking log
 * POST /api/admin/seo -> Ping IndexNow, generate IndexNow key, refresh audit, or log SEO update events
 */
import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';
import {
  cloneDefaultStorefrontConfig,
  normalizeStorefrontConfig,
  resolveEffectiveStorefrontConfig,
  ensureStorefrontLayoutTable,
} from '../../lib/storefront.js';
import { ensureBlogTables, formatPostRow } from '../../lib/posts.js';
import { ensureSitePagesTable, mergeSitePages, BUILTIN_SITE_PAGES } from '../../lib/pages.js';
import { buildDynamicSitemapXml } from '../../lib/seo.js';
import defaultProductsData from '../../../data/products.json' with { type: 'json' };

const TRACKING_ROW_ID = 'seo:tracking';
const BASE_URL = 'https://aasra.shop';

function defaultTracking() {
  return {
    last_audit_at: '',
    last_ping_at: '',
    last_ping_status: '',
    last_ping_urls_count: 0,
    recent_events: [],
  };
}

async function readTracking(db) {
  if (!db) return defaultTracking();
  try {
    await ensureStorefrontLayoutTable(db);
    const row = await db.prepare('SELECT config_json FROM storefront_layout WHERE id = ?').bind(TRACKING_ROW_ID).first();
    if (!row?.config_json) return defaultTracking();
    const parsed = JSON.parse(row.config_json);
    return {
      ...defaultTracking(),
      ...(parsed && typeof parsed === 'object' ? parsed : {}),
      recent_events: Array.isArray(parsed?.recent_events) ? parsed.recent_events.slice(0, 20) : [],
    };
  } catch {
    return defaultTracking();
  }
}

async function writeTracking(db, nextTracking) {
  if (!db) return;
  await ensureStorefrontLayoutTable(db);
  const now = new Date().toISOString();
  const payload = {
    last_audit_at: nextTracking.last_audit_at || '',
    last_ping_at: nextTracking.last_ping_at || '',
    last_ping_status: nextTracking.last_ping_status || '',
    last_ping_urls_count: Number(nextTracking.last_ping_urls_count) || 0,
    recent_events: Array.isArray(nextTracking.recent_events) ? nextTracking.recent_events.slice(0, 20) : [],
  };
  await db.prepare(
    `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
     VALUES (?, 'SEO Update Tracking', ?, 'system', ?)
     ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`
  ).bind(TRACKING_ROW_ID, JSON.stringify(payload), now).run();
}

function appendEvent(tracking, event) {
  const list = Array.isArray(tracking.recent_events) ? tracking.recent_events : [];
  const next = [{
    at: new Date().toISOString(),
    type: String(event.type || 'update').slice(0, 40),
    summary: String(event.summary || '').slice(0, 180),
    detail: String(event.detail || '').slice(0, 180),
  }, ...list].slice(0, 20);
  return { ...tracking, recent_events: next };
}

function randomHexKey(bytes = 16) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf).map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function computeSeoAudit(env) {
  let cfg = cloneDefaultStorefrontConfig();
  if (env?.DB) {
    try {
      await ensureStorefrontLayoutTable(env.DB);
      const lres = await env.DB.prepare(
        "SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'"
      ).all();
      if (lres?.results?.length) {
        cfg = resolveEffectiveStorefrontConfig(lres.results, { previewDraft: false }).config;
      }
    } catch {}
  }

  const seo = cfg.seo || {};
  const contact = cfg.contact || {};
  const catalog = await syncCatalogFromDb(env?.DB);
  const activeProducts = (catalog.products || []).filter((p) => p && p.visible !== false && !p.deleted_at);

  const missingProducts = [];
  let prodWithTitle = 0;
  let prodWithDesc = 0;
  let prodWithKw = 0;
  let prodWithImg = 0;
  for (const p of activeProducts) {
    const hasT = Boolean(String(p.seo?.title || '').trim());
    const hasD = Boolean(String(p.seo?.description || '').trim());
    const hasK = Boolean(String(p.seo?.keywords || '').trim());
    const hasI = Boolean((p.images && p.images.length) || (p.colors || []).some((c) => c?.image || (c?.images && c.images.length)));
    if (hasT) prodWithTitle += 1;
    if (hasD) prodWithDesc += 1;
    if (hasK) prodWithKw += 1;
    if (hasI) prodWithImg += 1;
    const miss = [];
    if (!hasT) miss.push('SEO Title');
    if (!hasD) miss.push('Meta Description');
    if (!hasK) miss.push('Keywords');
    if (miss.length) {
      missingProducts.push({ id: p.id, name: p.name, slug: p.slug, missing: miss });
    }
  }

  // Pages CMS coverage
  let mergedPages = BUILTIN_SITE_PAGES.map((p) => ({ ...p, status: 'published', noindex: false }));
  if (env?.DB) {
    try {
      await ensureSitePagesTable(env.DB);
      const sres = await env.DB.prepare('SELECT * FROM site_pages').all();
      mergedPages = mergeSitePages(sres?.results || []);
    } catch {}
  }
  const pubPages = mergedPages.filter((p) => p.status === 'published' && !p.noindex);
  let pagesWithTitle = 0;
  let pagesWithDesc = 0;
  const missingPages = [];
  for (const pg of pubPages) {
    const hasT = Boolean(String(pg.seo_title || '').trim());
    const hasD = Boolean(String(pg.seo_description || '').trim());
    if (hasT) pagesWithTitle += 1;
    if (hasD) pagesWithDesc += 1;
    if (!hasT || !hasD) {
      missingPages.push({
        slug: pg.slug,
        title: pg.title,
        path: pg.path,
        missing: [!hasT ? 'SEO Title' : '', !hasD ? 'Meta Description' : ''].filter(Boolean),
      });
    }
  }

  // Journal / Blog Posts coverage
  let pubPosts = [];
  if (env?.DB) {
    try {
      await ensureBlogTables(env.DB);
      const pres = await env.DB.prepare("SELECT * FROM blog_posts WHERE status = 'published' ORDER BY updated_at DESC").all();
      pubPosts = (pres?.results || []).map(formatPostRow);
    } catch {}
  }
  let postsWithSeo = 0;
  let postsWithAlt = 0;
  const missingPosts = [];
  for (const post of pubPosts) {
    const hasT = Boolean(String(post.seo_title || '').trim());
    const hasD = Boolean(String(post.seo_description || '').trim());
    const hasK = Boolean(String(post.focus_keyword || '').trim());
    const hasAlt = !post.featured_image || Boolean(String(post.featured_alt || '').trim());
    if (hasT && hasD) postsWithSeo += 1;
    if (hasAlt) postsWithAlt += 1;
    const miss = [];
    if (!hasT) miss.push('SEO Title');
    if (!hasD) miss.push('Meta Description');
    if (!hasK) miss.push('Focus Keyword');
    if (!hasAlt) miss.push('Featured Alt Text');
    if (miss.length) {
      missingPosts.push({ id: post.id, slug: post.slug, title: post.title, missing: miss });
    }
  }

  // Approved reviews count
  let approvedReviews = 0;
  if (env?.DB) {
    try {
      const rrow = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM product_reviews WHERE status = 'approved'").first();
      approvedReviews = Number(rrow?.cnt || 0);
    } catch {}
  }

  const sitemapXml = await buildDynamicSitemapXml(env, defaultProductsData).catch(() => '');
  const sitemapUrlsCount = (sitemapXml.match(/<loc>/g) || []).length;

  const titleLen = String(seo.default_title || '').trim().length;
  const descLen = String(seo.default_description || '').trim().length;
  const socialCount = [contact.instagram_url, contact.facebook_url, contact.tiktok_url, contact.youtube_url].filter((u) => /^https?:\/\//i.test(String(u || '').trim())).length;

  const checks = [
    {
      id: 'home_title',
      label: 'Homepage SEO Title (ideal 30–65 chars)',
      ok: titleLen >= 25 && titleLen <= 65,
      warn: titleLen > 0 && (titleLen < 25 || titleLen > 65),
      detail: titleLen ? `${titleLen} characters` : 'Missing',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
    {
      id: 'home_desc',
      label: 'Homepage Meta Description (ideal 70–160 chars)',
      ok: descLen >= 70 && descLen <= 165,
      warn: descLen > 0 && (descLen < 70 || descLen > 165),
      detail: descLen ? `${descLen} characters` : 'Missing',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
    {
      id: 'og_image',
      label: 'Default Social Share Image (og:image)',
      ok: Boolean(String(seo.og_image || '').trim()),
      warn: false,
      detail: seo.og_image ? 'Configured' : 'Missing',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
    {
      id: 'gsc_verify',
      label: 'Google Search Console Verification Tag',
      ok: Boolean(String(seo.google_site_verification || '').trim()),
      warn: false,
      detail: seo.google_site_verification ? 'Meta tag active' : 'Not set yet',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
    {
      id: 'analytics',
      label: 'Google Analytics 4 or Marketing Pixel',
      ok: Boolean(seo.ga4_id || seo.meta_pixel_id || seo.tiktok_pixel_id),
      warn: false,
      detail: [seo.ga4_id && 'GA4', seo.meta_pixel_id && 'Meta', seo.tiktok_pixel_id && 'TikTok'].filter(Boolean).join(', ') || 'None connected',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
    {
      id: 'social_sameas',
      label: 'Brand Social Profiles (Organization sameAs schema)',
      ok: socialCount >= 1,
      warn: false,
      detail: socialCount ? `${socialCount} profile(s) linked` : 'No social URLs set',
      fix_tab: 'storefront',
      fix_view: 'contact',
    },
    {
      id: 'product_seo',
      label: 'Product SEO Titles & Descriptions',
      ok: activeProducts.length > 0 && prodWithTitle === activeProducts.length && prodWithDesc === activeProducts.length,
      warn: prodWithTitle > 0 || prodWithDesc > 0,
      detail: `${prodWithTitle}/${activeProducts.length} titles · ${prodWithDesc}/${activeProducts.length} descriptions`,
      fix_tab: 'products',
    },
    {
      id: 'page_seo',
      label: 'Pages CMS Custom SEO',
      ok: pubPages.length > 0 && pagesWithTitle === pubPages.length && pagesWithDesc === pubPages.length,
      warn: pagesWithTitle > 0 || pagesWithDesc > 0,
      detail: `${pagesWithTitle}/${pubPages.length} custom titles · ${pagesWithDesc}/${pubPages.length} descriptions`,
      fix_tab: 'pages',
    },
    {
      id: 'indexnow_key',
      label: 'IndexNow Instant Indexing Key',
      ok: Boolean(String(seo.indexnow_key || '').trim()),
      warn: false,
      detail: seo.indexnow_key ? `Active (/${seo.indexnow_key}.txt)` : 'Not generated yet',
      fix_tab: 'storefront',
      fix_view: 'seo',
    },
  ];

  // Weighted readiness score out of 100
  let pts = 0;
  for (const c of checks) {
    if (c.ok) pts += 1;
    else if (c.warn) pts += 0.5;
  }
  const score = Math.round((pts / checks.length) * 100);

  const tracking = await readTracking(env?.DB);

  return {
    score,
    checks,
    coverage: {
      products: {
        total: activeProducts.length,
        with_seo_title: prodWithTitle,
        with_seo_desc: prodWithDesc,
        with_keywords: prodWithKw,
        with_images: prodWithImg,
        missing_seo: missingProducts.slice(0, 20),
      },
      pages: {
        total: mergedPages.length,
        published: pubPages.length,
        with_seo_title: pagesWithTitle,
        with_seo_desc: pagesWithDesc,
        noindex_count: mergedPages.filter((p) => p.noindex).length,
        missing_seo: missingPages.slice(0, 20),
      },
      posts: {
        published: pubPosts.length,
        with_seo: postsWithSeo,
        with_alt: postsWithAlt,
        missing_seo: missingPosts.slice(0, 20),
      },
      reviews_approved: approvedReviews,
    },
    endpoints: {
      sitemap_url: `${BASE_URL}/sitemap.xml`,
      sitemap_urls_count: sitemapUrlsCount,
      merchant_feed_url: `${BASE_URL}/feeds/google-merchant.xml`,
      merchant_items_count: activeProducts.length,
      robots_url: `${BASE_URL}/robots.txt`,
      llms_url: `${BASE_URL}/llms.txt`,
      indexnow_key: seo.indexnow_key || '',
      indexnow_key_url: seo.indexnow_key ? `${BASE_URL}/${seo.indexnow_key}.txt` : '',
    },
    tracking,
  };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const audit = await computeSeoAudit(env);
  return jsonResponse({ ok: true, ...audit });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body = {};
  try { body = await request.json(); } catch {}
  const action = String(body.action || 'refresh_audit').toLowerCase();

  if (action === 'generate_indexnow_key') {
    const newKey = randomHexKey(16);
    if (env?.DB) {
      await ensureStorefrontLayoutTable(env.DB);
      const row = await env.DB.prepare("SELECT config_json, active_preset FROM storefront_layout WHERE id = 'active'").first();
      let cur = cloneDefaultStorefrontConfig();
      if (row?.config_json) {
        try { cur = normalizeStorefrontConfig(JSON.parse(row.config_json)); } catch {}
      }
      cur.seo = { ...(cur.seo || {}), indexnow_key: newKey };
      const now = new Date().toISOString();
      await env.DB.prepare(
        `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
         VALUES ('active', 'Active Storefront', ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`
      ).bind(JSON.stringify(cur), row?.active_preset || 'custom', now).run();

      const tr = appendEvent(await readTracking(env.DB), {
        type: 'indexnow_key',
        summary: 'Generated IndexNow verification key',
        detail: `${BASE_URL}/${newKey}.txt`,
      });
      await writeTracking(env.DB, tr);
    }
    const audit = await computeSeoAudit(env);
    return jsonResponse({ ok: true, indexnow_key: newKey, ...audit });
  }

  if (action === 'ping_indexnow') {
    let key = '';
    if (env?.DB) {
      await ensureStorefrontLayoutTable(env.DB);
      const row = await env.DB.prepare("SELECT config_json, active_preset FROM storefront_layout WHERE id = 'active'").first();
      let cur = cloneDefaultStorefrontConfig();
      if (row?.config_json) {
        try { cur = normalizeStorefrontConfig(JSON.parse(row.config_json)); } catch {}
      }
      key = cur?.seo?.indexnow_key || '';
      if (!key) {
        key = randomHexKey(16);
        cur.seo = { ...(cur.seo || {}), indexnow_key: key };
        const now = new Date().toISOString();
        await env.DB.prepare(
          `INSERT INTO storefront_layout (id, name, config_json, active_preset, updated_at)
           VALUES ('active', 'Active Storefront', ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at`
        ).bind(JSON.stringify(cur), row?.active_preset || 'custom', now).run();
      }
    } else {
      key = randomHexKey(16);
    }

    const sitemapXml = await buildDynamicSitemapXml(env, defaultProductsData);
    const urls = [...sitemapXml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).slice(0, 100);
    if (!urls.length) return errorResponse('no URLs available to submit', 400);

    let pingStatus = 'submitted';
    let pingCode = 200;
    try {
      const pingRes = await fetch('https://api.indexnow.org/indexnow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify({
          host: 'aasra.shop',
          key,
          keyLocation: `${BASE_URL}/${key}.txt`,
          urlList: urls,
        }),
      });
      pingCode = pingRes.status;
      pingStatus = pingRes.ok ? `HTTP ${pingRes.status} Accepted` : `HTTP ${pingRes.status}`;
    } catch (err) {
      pingCode = 0;
      pingStatus = err?.message || 'network_unavailable';
    }

    const now = new Date().toISOString();
    let tr = await readTracking(env?.DB);
    tr.last_ping_at = now;
    tr.last_ping_status = pingStatus;
    tr.last_ping_urls_count = urls.length;
    tr = appendEvent(tr, {
      type: 'indexnow_ping',
      summary: `IndexNow notified ${urls.length} URLs`,
      detail: pingStatus,
    });
    await writeTracking(env?.DB, tr);

    const audit = await computeSeoAudit(env);
    return jsonResponse({ ok: true, pinged_urls: urls.length, http_status: pingCode, status_text: pingStatus, ...audit });
  }

  if (action === 'record_event') {
    let tr = await readTracking(env?.DB);
    tr.last_audit_at = new Date().toISOString();
    tr = appendEvent(tr, {
      type: body.type || 'seo_update',
      summary: body.summary || 'Updated SEO settings',
      detail: body.detail || '',
    });
    await writeTracking(env?.DB, tr);
    const audit = await computeSeoAudit(env);
    return jsonResponse({ ok: true, ...audit });
  }

  // Default: refresh_audit
  let tr = await readTracking(env?.DB);
  tr.last_audit_at = new Date().toISOString();
  tr = appendEvent(tr, {
    type: 'audit',
    summary: 'Ran SEO health & feed audit',
    detail: 'Checked sitemap, feeds, products, pages & journal',
  });
  await writeTracking(env?.DB, tr);
  const audit = await computeSeoAudit(env);
  return jsonResponse({ ok: true, ...audit });
}
