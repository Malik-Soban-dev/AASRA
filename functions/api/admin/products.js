/**
 * GET  /api/admin/products -> lists all products merged with D1 catalog_products overrides
 * POST /api/admin/products -> edit an existing product or create a new product in D1
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';
import { sanitizeString } from '../../lib/validation.js';

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const catalog = await syncCatalogFromDb(env.DB);
  let overrideIds = new Set();
  try {
    const ov = await env.DB.prepare('SELECT id FROM catalog_products').all();
    overrideIds = new Set(((ov && ov.results) || []).map((r) => r.id));
  } catch {}

  const products = ((catalog && catalog.products) || []).map((p) => ({
    id: p.id,
    slug: p.slug,
    name: p.name,
    gender: p.gender,
    category: p.category,
    subcategory: p.subcategory || '',
    price_pkr: p.price_pkr,
    description: p.description || '',
    fabric: p.fabric || '',
    care: p.care || '',
    badge: p.badge || '',
    visible: Boolean(p.visible),
    variant_count: (p.variants || []).length,
    overridden: overrideIds.has(p.id),
  }));

  return jsonResponse({ ok: true, products });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const action = sanitizeString(body.action || 'update', 16).toLowerCase();
  const catalog = await syncCatalogFromDb(env.DB);
  const now = new Date().toISOString();

  if (action === 'reset') {
    const id = sanitizeString(body.id, 64);
    if (!id) return errorResponse('id is required', 400, 'missing_id');
    try {
      await env.DB.prepare('DELETE FROM catalog_products WHERE id = ?').bind(id).run();
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
      }
      throw e;
    }
    return jsonResponse({ ok: true, reset: id });
  }

  if (action === 'create') {
    const name = sanitizeString(body.name, 120);
    const gender = ['women', 'men'].includes(body.gender) ? body.gender : 'women';
    const category = sanitizeString(body.category, 64) || 'new-in';
    const subcategory = sanitizeString(body.subcategory, 64) || '';
    const price = Number(body.price_pkr);
    const skuPrefix = sanitizeString(body.sku_prefix, 24).toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const sizesRaw = Array.isArray(body.sizes) ? body.sizes : String(body.sizes || 'S,M,L').split(',');
    const sizes = sizesRaw.map((s) => sanitizeString(s, 12).toUpperCase()).filter(Boolean);
    const colorName = sanitizeString(body.color_name, 32) || 'Natural';
    const colorCode = colorName.slice(0, 3).toUpperCase();
    const image = sanitizeString(body.image, 300) || '/images/look/banner-runway.jpg';

    if (!name) return errorResponse('product name is required', 400, 'missing_name');
    if (!Number.isInteger(price) || price <= 0) return errorResponse('price_pkr must be a positive integer', 400, 'invalid_price');
    if (!skuPrefix) return errorResponse('sku_prefix is required (e.g. AS-W901)', 400, 'missing_sku');
    if (sizes.length === 0) return errorResponse('at least one size is required', 400, 'missing_sizes');

    const id = sanitizeString(body.id, 40) || skuPrefix;
    const slug = sanitizeString(body.slug, 120) || slugify(name);
    if ((catalog.products || []).some((p) => p.id === id || p.slug === slug)) {
      return errorResponse('a product with this ID or slug already exists', 409, 'duplicate_product');
    }

    const variants = sizes.map((sz) => ({
      sku: `${skuPrefix}-${colorCode}-${sz}`,
      size: sz,
      color: colorName,
      colour: colorName,
    }));

    const description = sanitizeString(body.description, 1000);
    const fabric = sanitizeString(body.fabric, 240);
    const care = sanitizeString(body.care, 240);
    const badge = sanitizeString(body.badge, 32) || null;
    const visible = body.visible === false ? 0 : 1;
    const defaultStock = Number.isInteger(Number(body.initial_stock)) && Number(body.initial_stock) >= 0
      ? Number(body.initial_stock)
      : 0;

    try {
      await env.DB.prepare(
        `INSERT INTO catalog_products
         (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(
        id, slug, name, gender, category, subcategory, price, description, fabric, care, badge, visible,
        JSON.stringify([image]), JSON.stringify(variants), now
      ).run();

      const stmt = env.DB.prepare('INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (?, ?, ?)');
      await env.DB.batch(variants.map((v) => stmt.bind(v.sku, defaultStock, now)));
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
      }
      throw e;
    }

    return jsonResponse({ ok: true, id, slug, variants_created: variants.length });
  }

  // action === 'update'
  const id = sanitizeString(body.id, 64);
  if (!id) return errorResponse('product id is required', 400, 'missing_id');
  const existing = (catalog.products || []).find((p) => p.id === id);
  if (!existing) return errorResponse('product not found', 404, 'not_found');

  const name = body.name !== undefined ? sanitizeString(body.name, 120) : existing.name;
  const gender = body.gender !== undefined && ['women', 'men'].includes(body.gender) ? body.gender : existing.gender;
  const category = body.category !== undefined ? (sanitizeString(body.category, 64) || existing.category) : existing.category;
  const price = body.price_pkr !== undefined ? Number(body.price_pkr) : existing.price_pkr;
  const description = body.description !== undefined ? sanitizeString(body.description, 1000) : (existing.description || '');
  const fabric = body.fabric !== undefined ? sanitizeString(body.fabric, 240) : (existing.fabric || '');
  const care = body.care !== undefined ? sanitizeString(body.care, 240) : (existing.care || '');
  const badge = body.badge !== undefined ? (sanitizeString(body.badge, 32) || null) : (existing.badge || null);
  const visible = body.visible !== undefined ? (body.visible ? 1 : 0) : (existing.visible ? 1 : 0);

  if (!name) return errorResponse('name cannot be empty', 400, 'invalid_name');
  if (!Number.isInteger(price) || price <= 0) {
    return errorResponse('price_pkr must be a positive integer', 400, 'invalid_price');
  }

  try {
    await env.DB.prepare(
      `INSERT INTO catalog_products
       (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         gender = excluded.gender,
         category = excluded.category,
         price_pkr = excluded.price_pkr,
         description = excluded.description,
         fabric = excluded.fabric,
         care = excluded.care,
         badge = excluded.badge,
         visible = excluded.visible,
         updated_at = excluded.updated_at`
    ).bind(
      existing.id,
      existing.slug,
      name,
      gender,
      category,
      existing.subcategory || '',
      price,
      description,
      fabric,
      care,
      badge,
      visible,
      JSON.stringify(existing.images || []),
      JSON.stringify(existing.variants || []),
      now
    ).run();
  } catch (e) {
    if (/no such table/i.test(e.message || '')) {
      return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
    }
    throw e;
  }

  return jsonResponse({ ok: true, id: existing.id, price_pkr: price, visible: Boolean(visible) });
}
