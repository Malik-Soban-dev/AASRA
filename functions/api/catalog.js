/**
 * GET /api/catalog -> returns live D1 catalog overrides + merged categories + effective storefront layout
 * Supports ?preview=draft when called by an authenticated admin session.
 */
import { mergeCatalogCategories } from '../lib/pricing.js';
import { requireAdminAuth } from '../lib/admin-auth.js';
import { cloneDefaultStorefrontConfig, resolveEffectiveStorefrontConfig } from '../lib/storefront.js';
import defaultProductsData from '../../data/products.json' with { type: 'json' };

export async function onRequestGet(context) {
  const { request, env } = context;
  let overrides = [];
  let categoryRows = [];
  let layout = cloneDefaultStorefrontConfig();
  let layoutSource = 'default';

  let previewDraft = false;
  try {
    if (request) {
      const u = new URL(request.url);
      if (u.searchParams.get('preview') === 'draft') {
        const auth = await requireAdminAuth(request, env);
        if (auth.ok) previewDraft = true;
      }
    }
  } catch {}

  if (env && env.DB) {
    try {
      const res = await env.DB.prepare(
        'SELECT id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at FROM catalog_products'
      ).all();
      overrides = (res && res.results) || [];
    } catch {}
    try {
      const cres = await env.DB.prepare(
        'SELECT id, gender, category, label, subcategories_json, visible, updated_at FROM catalog_categories'
      ).all();
      categoryRows = (cres && cres.results) || [];
    } catch {}
    try {
      const lres = await env.DB.prepare(
        "SELECT id, name, config_json, active_preset, updated_at FROM storefront_layout WHERE id IN ('active', 'draft') OR id LIKE 'preset:%'"
      ).all();
      const resolved = resolveEffectiveStorefrontConfig((lres && lres.results) || [], { previewDraft });
      layout = resolved.config;
      layoutSource = resolved.source;
    } catch {}
  }
  const baseCats = (defaultProductsData.default || defaultProductsData).categories;
  const categories = mergeCatalogCategories(baseCats, categoryRows);

  return new Response(JSON.stringify({ ok: true, overrides, categories, layout, layout_source: layoutSource }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
