/**
 * GET /api/catalog -> returns live D1 catalog overrides + merged categories/subcategories
 * so /admin edits reflect immediately on storefront pages without waiting for a rebuild.
 */
import { mergeCatalogCategories } from '../lib/pricing.js';
import defaultProductsData from '../../data/products.json' with { type: 'json' };

export async function onRequestGet(context) {
  const { env } = context;
  let overrides = [];
  let categoryRows = [];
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
  }
  const baseCats = (defaultProductsData.default || defaultProductsData).categories;
  const categories = mergeCatalogCategories(baseCats, categoryRows);

  return new Response(JSON.stringify({ ok: true, overrides, categories }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=30',
    },
  });
}
