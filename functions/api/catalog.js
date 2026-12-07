/**
 * GET /api/catalog -> returns live D1 catalog overrides (price/visibility/custom items)
 * so /admin edits reflect immediately on storefront pages without waiting for a rebuild.
 */

export async function onRequestGet(context) {
  const { env } = context;
  let overrides = [];
  if (env && env.DB) {
    try {
      const res = await env.DB.prepare(
        'SELECT id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at FROM catalog_products'
      ).all();
      overrides = (res && res.results) || [];
    } catch {
      // catalog_products table may not exist before migration 0004
    }
  }
  return new Response(JSON.stringify({ ok: true, overrides }), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'public, max-age=60',
    },
  });
}
