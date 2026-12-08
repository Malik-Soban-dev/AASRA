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

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    let campaignSlug = null;
    let fetchReq = request;

    // Route /campaign/<slug> to the static /campaign/ shell so custom D1 campaign pages work with 0 rebuild
    const campMatch = url.pathname.match(/^\/campaign\/([a-z0-9-]+)\/?$/i);
    if ((request.method === 'GET' || request.method === 'HEAD') && campMatch) {
      campaignSlug = slugifyCampaignSlug(campMatch[1]);
      const shellUrl = new URL(url.toString());
      shellUrl.pathname = '/campaign/';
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

        if (!isAdmin && env?.DB) {
          let previewDraft = false;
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
          const cfg = resolved.config;

          if (campaignSlug) {
            const cp = (cfg.custom_pages || []).find((p) => p.slug === campaignSlug);
            if (!cp || (!previewDraft && !isWithinSchedule(cp))) {
              return new Response('Campaign not found', { status: 404, headers: { 'Content-Type': 'text/html; charset=utf-8' } });
            }
          }

          const safeJson = JSON.stringify(cfg).replace(/</g, '\\u003c');
          const safeSlug = campaignSlug ? JSON.stringify(campaignSlug) : 'null';
          liveScriptHtml = `<script id="as-live-layout" nonce="${nonce}">window.__AASRA_LAYOUT__=${safeJson};window.__AASRA_CAMPAIGN_SLUG__=${safeSlug};window.__AASRA_PREVIEW_DRAFT__=${previewDraft ? 'true' : 'false'};</script>`;
        }

        const rewriter = new HTMLRewriter()
          .on('script', {
            element(el) {
              if (!el.getAttribute('nonce')) el.setAttribute('nonce', nonce);
            },
          });
        if (liveScriptHtml) {
          rewriter.on('head', {
            element(el) {
              el.append(liveScriptHtml, { html: true });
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
