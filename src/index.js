/**
 * AASRA — Worker entry point (Cloudflare Workers with static assets).
 *
 * The /api/* Pages-Functions tree in functions/ is compiled at build time
 * (`npm run build` → `wrangler pages functions build`) into dist-worker/index.js.
 * That compiled router dispatches /api/* requests exactly like Cloudflare Pages
 * would (including functions/api/_middleware.js) and falls back to the ASSETS
 * binding (dist/) for every non-API route.
 *
 * This entry re-exports that fetch handler and adds the cron `scheduled`
 * handler — Workers support Cron Triggers (Pages did not), configured in
 * wrangler.toml [triggers].
 */

// @ts-ignore — dist-worker/index.js is generated at build time
import functionsRouter from '../dist-worker/index.js';
import { onRequestScheduled } from '../functions/scheduled.js';
import { normalizeStorefrontConfig } from '../functions/lib/storefront.js';

export default {
  async fetch(request, env, ctx) {
    // Defensive: if the compiled router is missing or malformed, serve static
    // assets rather than throwing (which would 1101 every request).
    let response;
    if (functionsRouter && typeof functionsRouter.fetch === 'function') {
      response = await functionsRouter.fetch(request, env, ctx);
    } else {
      response = await env.ASSETS.fetch(request);
    }

    try {
      const url = new URL(request.url);
      const ct = response.headers.get('content-type') || '';
      if (
        request.method === 'GET' &&
        response.ok &&
        ct.includes('text/html') &&
        !url.pathname.startsWith('/api/') &&
        !url.pathname.startsWith('/admin') &&
        env?.DB &&
        typeof HTMLRewriter !== 'undefined'
      ) {
        const row = await env.DB.prepare("SELECT config_json FROM storefront_layout WHERE id = 'active'").first().catch(() => null);
        if (row?.config_json) {
          const cfg = normalizeStorefrontConfig(JSON.parse(row.config_json));
          const safeJson = JSON.stringify(cfg).replace(/</g, '\\u003c');
          return new HTMLRewriter()
            .on('head', {
              element(el) {
                el.append(`<script id="as-live-layout">window.__AASRA_LAYOUT__=${safeJson};</script>`, { html: true });
              },
            })
            .transform(response);
        }
      }
    } catch {}

    return response;
  },

  /**
   * Cron entry: adapts the Workers scheduled(controller, env, ctx) signature
   * to the Pages-style onRequestScheduled(context) used in functions/scheduled.js.
   */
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
