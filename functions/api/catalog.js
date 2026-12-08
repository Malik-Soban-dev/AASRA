/**
 * GET /api/catalog -> returns live D1 catalog overrides + merged categories/subcategories
 * so /admin edits reflect immediately on storefront pages without waiting for a rebuild.
 */
import { mergeCatalogCategories } from '../lib/pricing.js';
import { cloneDefaultStorefrontConfig, normalizeStorefrontConfig } from '../lib/storefront.js';
import defaultProductsData from '../../data/products.json' with { type: 'json' };

export async function onRequestGet(context) {
  const { env } = context;
  let overrides = [];
  let categoryRows = [];
  let layout = cloneDefaultStorefrontConfig();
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
      const lrow = await env.DB.prepare("SELECT config_json FROM storefront_layout WHERE id = 'active'").first();
      if (lrow && lrow.config_json) {
        layout = normalizeStorefrontConfig(JSON.parse(lrow.config_json));
      }
    } catch {}
  }
  const baseCats = (defaultProductsData.default || defaultProductsData).categories;
  const categories = mergeCatalogCategories(baseCats, categoryRows);

  return new Response(JSON.stringify({ ok: true, overrides, categories, layout }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, max-age=0',
    },
  });
}
