/**
 * AASRA — Worker entry point (Cloudflare Workers with static assets).
 */

// @ts-ignore — dist-worker/index.js is generated at build time
import functionsRouter from '../dist-worker/index.js';
import { onRequestScheduled } from '../functions/scheduled.js';
import { requireAdminAuth } from '../functions/lib/admin-auth.js';
import {
  cloneDefaultStorefrontConfig,
  resolveEffectiveStorefrontConfig,
  isWithinSchedule,
  slugifyCampaignSlug,
} from '../functions/lib/storefront.js';
import { generateCspNonce, buildStrictCsp } from '../functions/lib/security.js';
import { mergeCatalogCategories, syncCatalogFromDb } from '../functions/lib/pricing.js';
import {
  buildDynamicSitemapXml,
  buildGoogleMerchantFeedXml,
  buildLlmsTxt,
  resolveEdgePageSeo,
  buildVerificationAndAnalyticsHtml,
} from '../functions/lib/seo.js';
import { ensureBlogTables, formatPostRow, slugifyPost } from '../functions/lib/posts.js';
import {
  ensureSitePagesTable,
  formatSitePageRow,
  normalizePagePath,
} from '../functions/lib/pages.js';
import defaultProductsData from '../data/products.json' with { type: 'json' };

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    // Canonical host redirect: www.aasra.shop -> https://aasra.shop (301)
    if ((request.method === 'GET' || request.method === 'HEAD') && url.hostname.toLowerCase() === 'www.aasra.shop') {
      const target = new URL(url.toString());
      target.hostname = 'aasra.shop';
      return Response.redirect(target.toString(), 301);
    }

    let campaignSlug = null;
    let dynamicCategoryCtx = null;
    let dynamicPost = null;
    let dynamicSitePage = null;
    let dynamicItemSlug = null;
    let isCustomRootPage = false;
    let fetchReq = request;

    // Live dynamic /sitemap.xml from D1 (products + images, categories/subcategories, published campaigns/pages/posts)
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/sitemap.xml') {
      try {
        const xml = await buildDynamicSitemapXml(env, defaultProductsData);
        return new Response(request.method === 'HEAD' ? null : xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
          },
        });
      } catch {}
    }

    // Live Google Merchant Center product feed (/feeds/google-merchant.xml)
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/feeds/google-merchant.xml') {
      try {
        const xml = await buildGoogleMerchantFeedXml(env, defaultProductsData);
        return new Response(request.method === 'HEAD' ? null : xml, {
          status: 200,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
          },
        });
      } catch {}
    }

    // AI search readiness (/llms.txt)
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname === '/llms.txt') {
      try {
        let cfg = cloneDefaultStorefrontConfig();
        if (env?.DB) {
          const lres = await env.DB.prepare("SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'").all().catch(() => null);
          if (lres?.results?.length) cfg = resolveEffectiveStorefrontConfig(lres.results, { previewDraft: false }).config;
        }
        const txt = await buildLlmsTxt(env, cfg, defaultProductsData);
        return new Response(request.method === 'HEAD' ? null : txt, {
          status: 200,
          headers: {
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'public, max-age=300',
          },
        });
      } catch {}
    }

    // Dynamic IndexNow verification file (/<key>.txt)
    const idxMatch = (request.method === 'GET' || request.method === 'HEAD')
      ? url.pathname.match(/^\/([a-zA-Z0-9-]{8,64})\.txt$/)
      : null;
    if (idxMatch && env?.DB) {
      try {
        const lres = await env.DB.prepare("SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'").all().catch(() => null);
        const cfg = lres?.results?.length ? resolveEffectiveStorefrontConfig(lres.results, { previewDraft: false }).config : cloneDefaultStorefrontConfig();
        const savedKey = cfg?.seo?.indexnow_key || '';
        if (savedKey && idxMatch[1] === savedKey) {
          return new Response(request.method === 'HEAD' ? null : savedKey, {
            status: 200,
            headers: {
              'Content-Type': 'text/plain; charset=utf-8',
              'Cache-Control': 'public, max-age=300',
            },
          });
        }
      } catch {}
    }

    // Canonicalize trailing slashes away on all GET/HEAD non-API routes (e.g. /responsibility/ -> /responsibility)
    if (
      (request.method === 'GET' || request.method === 'HEAD') &&
      url.pathname.length > 1 &&
      url.pathname.endsWith('/') &&
      !url.pathname.startsWith('/api/')
    ) {
      const cleanPath = url.pathname.replace(/\/+$/, '') || '/';
      return Response.redirect(`${url.origin}${cleanPath}${url.search}`, 301);
    }

    // Route /blog -> /journal cleanly
    if ((request.method === 'GET' || request.method === 'HEAD') && /^\/blog\/?$/i.test(url.pathname)) {
      return Response.redirect(`${url.origin}/journal`, 301);
    }

    // Route /campaign/<slug> to the static /campaign shell so custom D1 campaign pages work with 0 rebuild
    const campMatch = url.pathname.match(/^\/campaign\/([a-z0-9-]+)$/i);
    if ((request.method === 'GET' || request.method === 'HEAD') && campMatch) {
      campaignSlug = slugifyCampaignSlug(campMatch[1]);
      const shellUrl = new URL(url.toString());
      shellUrl.pathname = '/campaign';
      fetchReq = new Request(shellUrl.toString(), request);
    }

    let response;
    try {
      if (functionsRouter && typeof functionsRouter.fetch === 'function') {
        response = await functionsRouter.fetch(fetchReq, env, ctx);
      } else {
        response = await env.ASSETS.fetch(fetchReq);
      }
    } catch (err) {
      console.error('[WORKER_ERROR]', url.pathname, err && err.stack ? err.stack : err);
      if (!url.pathname.startsWith('/api/') && env && env.ASSETS) {
        try {
          response = await env.ASSETS.fetch(fetchReq);
        } catch {}
      }
      if (!response) {
        return new Response('Internal Server Error', {
          status: 500,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }
    }

    // Route dynamic D1 categories/subcategories (/<gender>/<category> or /<gender>/<category>/<sub>) when static asset returns 404
    const prodDynMatch = !campaignSlug && (request.method === 'GET' || request.method === 'HEAD') && response && response.status === 404
      ? url.pathname.match(/^\/product\/([a-z0-9-]+)$/i)
      : null;
    if (prodDynMatch && env?.DB) {
      try {
        const dynSlug = prodDynMatch[1].toLowerCase();
        const catalog = await syncCatalogFromDb(env.DB);
        const matchProd = (catalog.products || []).find((p) => p && p.slug === dynSlug && !p.deleted_at && p.visible !== false);
        if (matchProd) {
          dynamicItemSlug = dynSlug;
          const itemShellUrl = new URL(url.toString());
          itemShellUrl.pathname = '/item';
          const itemReq = new Request(itemShellUrl.toString(), request);
          const shellRes = functionsRouter && typeof functionsRouter.fetch === 'function'
            ? await functionsRouter.fetch(itemReq, env, ctx)
            : await env.ASSETS.fetch(itemReq);
          if (shellRes && shellRes.ok) response = shellRes;
        }
      } catch {}
    }

    const catMatch = !campaignSlug && !dynamicItemSlug && (request.method === 'GET' || request.method === 'HEAD') && response && response.status === 404
      ? url.pathname.match(/^\/(women|men)\/([a-z0-9-]+)(?:\/([a-z0-9-]+))?$/i)
      : null;
    if (catMatch) {
      try {
        const g = catMatch[1].toLowerCase();
        const catSlug = catMatch[2].toLowerCase();
        const subSlug = catMatch[3] ? catMatch[3].toLowerCase() : '';
        let categoryRows = [];
        if (env?.DB) {
          const cres = await env.DB.prepare(
            'SELECT id, gender, category, label, subcategories_json, visible, updated_at FROM catalog_categories'
          ).all().catch(() => null);
          categoryRows = (cres && cres.results) || [];
        }
        const baseCats = (defaultProductsData.default || defaultProductsData).categories;
        const mergedCats = mergeCatalogCategories(baseCats, categoryRows);
        const catObj = (mergedCats[g] || []).find((c) => c.category === catSlug && c.visible !== false);
        const subValid = !subSlug || (catObj && (catObj.subcategories || []).some((s) => s.key === subSlug));
        if (catObj && subValid) {
          dynamicCategoryCtx = {
            gender: g,
            category: catSlug,
            sub: subSlug,
            label: catObj.label || catSlug,
          };
          const catShellUrl = new URL(url.toString());
          catShellUrl.pathname = '/category';
          const catReq = new Request(catShellUrl.toString(), request);
          const shellRes = functionsRouter && typeof functionsRouter.fetch === 'function'
            ? await functionsRouter.fetch(catReq, env, ctx)
            : await env.ASSETS.fetch(catReq);
          if (shellRes && shellRes.ok) response = shellRes;
        }
      } catch {}
    }

    // Route dynamic D1 blog posts (/journal/<slug> or /blog/<slug>) when static asset returns 404
    const postMatch = !campaignSlug && !dynamicCategoryCtx && (request.method === 'GET' || request.method === 'HEAD') && response && response.status === 404
      ? url.pathname.match(/^\/(?:journal|blog)\/([a-z0-9-]+)$/i)
      : null;
    if (postMatch && env?.DB) {
      try {
        await ensureBlogTables(env.DB);
        const postSlug = slugifyPost(postMatch[1], '');
        let previewPost = false;
        if (url.searchParams.get('preview') === 'draft') {
          const auth = await requireAdminAuth(request, env);
          if (auth.ok) previewPost = true;
        }
        const row = postSlug
          ? await env.DB.prepare(
              previewPost
                ? 'SELECT * FROM blog_posts WHERE slug = ? LIMIT 1'
                : "SELECT * FROM blog_posts WHERE slug = ? AND status = 'published' LIMIT 1"
            ).bind(postSlug).first()
          : null;
        if (row) {
          dynamicPost = formatPostRow(row);
          const postShellUrl = new URL(url.toString());
          postShellUrl.pathname = '/journal/post';
          const postReq = new Request(postShellUrl.toString(), request);
          const shellRes = functionsRouter && typeof functionsRouter.fetch === 'function'
            ? await functionsRouter.fetch(postReq, env, ctx)
            : await env.ASSETS.fetch(postReq);
          if (shellRes && shellRes.ok) response = shellRes;
        }
      } catch {}
    }

    // Route custom D1 pages (/<slug>) when static asset returns 404
    const rootPageMatch = !campaignSlug && !dynamicCategoryCtx && !dynamicPost && (request.method === 'GET' || request.method === 'HEAD') && response && response.status === 404
      ? url.pathname.match(/^\/([a-z0-9-]+)$/i)
      : null;
    if (rootPageMatch && env?.DB) {
      try {
        await ensureSitePagesTable(env.DB);
        const normPath = normalizePagePath(url.pathname);
        let previewPage = false;
        if (url.searchParams.get('preview') === 'draft') {
          const auth = await requireAdminAuth(request, env);
          if (auth.ok) previewPage = true;
        }
        const pRow = await env.DB.prepare(
          previewPage
            ? "SELECT * FROM site_pages WHERE path = ? AND status != 'trash' LIMIT 1"
            : "SELECT * FROM site_pages WHERE path = ? AND status = 'published' LIMIT 1"
        ).bind(normPath).first();
        if (pRow) {
          dynamicSitePage = formatSitePageRow(pRow);
          isCustomRootPage = true;
          const campShellUrl = new URL(url.toString());
          campShellUrl.pathname = '/campaign';
          const campReq = new Request(campShellUrl.toString(), request);
          const shellRes = functionsRouter && typeof functionsRouter.fetch === 'function'
            ? await functionsRouter.fetch(campReq, env, ctx)
            : await env.ASSETS.fetch(campReq);
          if (shellRes && shellRes.ok) response = shellRes;
        }
      } catch {}
    }

    try {
      const ct = response.headers.get('content-type') || '';
      if (
        request.method === 'GET' &&
        response.ok &&
        ct.includes('text/html') &&
        !url.pathname.startsWith('/api/') &&
        typeof HTMLRewriter !== 'undefined'
      ) {
        const isAdmin = url.pathname === '/admin' || url.pathname.startsWith('/admin/');
        const nonce = generateCspNonce();
        let liveScriptHtml = '';
        let edgeSeo = null;
        let headInjectHtml = '';

        if (!isAdmin) {
          let cfg = cloneDefaultStorefrontConfig();
          let previewDraft = false;
          if (env?.DB) {
            if (url.searchParams.get('preview') === 'draft') {
              const auth = await requireAdminAuth(request, env);
              if (auth.ok) previewDraft = true;
            }
            const lres = await env.DB.prepare(
              "SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'"
            ).all().catch(() => null);
            const rows = (lres && lres.results) || [];
            const resolved = rows.length
              ? resolveEffectiveStorefrontConfig(rows, { previewDraft })
              : { config: cloneDefaultStorefrontConfig(), source: 'default' };
            cfg = resolved.config;

            if (campaignSlug) {
              const cp = (cfg.custom_pages || []).find((p) => p.slug === campaignSlug);
              if (!cp || (!previewDraft && !isWithinSchedule(cp))) {
                return new Response('Campaign not found', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
              }
            }

            if (!dynamicSitePage && !dynamicPost && !dynamicCategoryCtx && !campaignSlug) {
              try {
                await ensureSitePagesTable(env.DB);
                const normPath = normalizePagePath(url.pathname);
                const pRow = await env.DB.prepare('SELECT * FROM site_pages WHERE path = ? LIMIT 1').bind(normPath).first();
                if (pRow) {
                  if ((pRow.status === 'draft' || pRow.status === 'trash') && !previewDraft) {
                    return new Response('Page not found', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
                  }
                  dynamicSitePage = formatSitePageRow(pRow);
                }
              } catch {}
            }

            const safeJson = JSON.stringify(cfg).replace(/</g, '\\u003c');
            const safeSlug = campaignSlug ? JSON.stringify(campaignSlug) : 'null';
            const safeCatCtx = dynamicCategoryCtx ? JSON.stringify(dynamicCategoryCtx).replace(/</g, '\\u003c') : 'null';
            const safePost = dynamicPost ? JSON.stringify(dynamicPost).replace(/</g, '\\u003c') : 'null';
            const safePage = dynamicSitePage ? JSON.stringify(dynamicSitePage).replace(/</g, '\\u003c') : 'null';
            const safeItemSlug = dynamicItemSlug ? JSON.stringify(dynamicItemSlug) : 'null';
            liveScriptHtml = `<script id="as-live-layout" nonce="${nonce}">window.__AASRA_LAYOUT__=${safeJson};window.__AASRA_CAMPAIGN_SLUG__=${safeSlug};window.__AASRA_CATEGORY_CTX__=${safeCatCtx};window.__AASRA_POST__=${safePost};window.__AASRA_PAGE__=${safePage};window.__AASRA_ITEM_SLUG__=${safeItemSlug};window.__AASRA_IS_CUSTOM_PAGE__=${isCustomRootPage ? 'true' : 'false'};window.__AASRA_PREVIEW_DRAFT__=${previewDraft ? 'true' : 'false'};</script>`;
          }

          edgeSeo = await resolveEdgePageSeo({
            url,
            cfg,
            env,
            campaignSlug,
            dynamicCategoryCtx,
            dynamicPost,
            dynamicSitePage,
            dynamicItemSlug,
          }).catch(() => null);

          const jsonLdTags = (edgeSeo?.jsonLd || []).map(
            (ld) => `<script type="application/ld+json" nonce="${nonce}">${JSON.stringify(ld).replace(/</g, '\\u003c')}</script>`
          ).join('');
          const analyticsAndVerify = buildVerificationAndAnalyticsHtml({ seo: cfg.seo, nonce });
          const noindexTag = edgeSeo?.forceNoindex ? '<meta name="robots" content="noindex, nofollow" />' : '';
          headInjectHtml = `${liveScriptHtml}${noindexTag}${jsonLdTags}${analyticsAndVerify}`;
        }

        const rewriter = new HTMLRewriter()
          .on('script', {
            element(el) {
              if (!el.getAttribute('nonce')) el.setAttribute('nonce', nonce);
            },
          });

        if (edgeSeo?.replaceJsonLd) {
          rewriter.on('script[type="application/ld+json"]', {
            element(el) { el.remove(); },
          });
        }

        if (edgeSeo?.overrideMeta) {
          rewriter
            .on('title', {
              element(el) { el.setInnerContent(edgeSeo.title || ''); },
            })
            .on('meta[name="description"]', {
              element(el) { el.setAttribute('content', edgeSeo.description || ''); },
            })
            .on('link[rel="canonical"]', {
              element(el) { el.setAttribute('href', edgeSeo.canonical || ''); },
            })
            .on('link[rel="alternate"][hreflang]', {
              element(el) { el.setAttribute('href', edgeSeo.canonical || ''); },
            })
            .on('meta[property="og:title"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogTitle || edgeSeo.title || ''); },
            })
            .on('meta[property="og:description"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogDescription || edgeSeo.description || ''); },
            })
            .on('meta[property="og:type"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogType || 'website'); },
            })
            .on('meta[property="og:url"]', {
              element(el) { el.setAttribute('content', edgeSeo.canonical || ''); },
            })
            .on('meta[property="og:image"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogImage || ''); },
            })
            .on('meta[name="twitter:title"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogTitle || edgeSeo.title || ''); },
            })
            .on('meta[name="twitter:description"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogDescription || edgeSeo.description || ''); },
            })
            .on('meta[name="twitter:image"]', {
              element(el) { el.setAttribute('content', edgeSeo.ogImage || ''); },
            });
          if (edgeSeo.removeNoindex) {
            rewriter.on('meta[name="robots"]', {
              element(el) { el.remove(); },
            });
          }
        }

        if (headInjectHtml) {
          rewriter.on('head', {
            element(el) {
              el.append(headInjectHtml, { html: true });
            },
          });
        }
        const transformed = rewriter.transform(response);
        const outHeaders = new Headers(transformed.headers);
        outHeaders.set('Content-Security-Policy', buildStrictCsp(nonce, { isAdmin }));
        return new Response(transformed.body, {
          status: transformed.status,
          statusText: transformed.statusText,
          headers: outHeaders,
        });
      }
    } catch {}

    return response;
  },

  async scheduled(controller, env, ctx) {
    const context = {
      request: new Request('https://aasra.shop/api/__cron__', { method: 'POST' }),
      env,
      params: {},
      data: {},
      cron: controller && controller.cron,
      waitUntil: (promise) => ctx.waitUntil(promise),
      next: () => Promise.resolve(new Response(null, { status: 204 })),
    };
    return onRequestScheduled(context);
  },
};
