/**
 * GET  /api/admin/categories -> returns women & men categories + subcategories (merged with D1)
 * POST /api/admin/categories -> add/edit/hide a category and its subcategories in D1
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { mergeCatalogCategories } from '../../lib/pricing.js';
import { sanitizeString } from '../../lib/validation.js';
import defaultProductsData from '../../../data/products.json' with { type: 'json' };

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function ensureCategoriesTable(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS catalog_categories (
        id                 TEXT PRIMARY KEY,
        gender             TEXT NOT NULL,
        category           TEXT NOT NULL,
        label              TEXT NOT NULL,
        subcategories_json TEXT NOT NULL DEFAULT '[]',
        visible            INTEGER NOT NULL DEFAULT 1,
        updated_at         TEXT NOT NULL
      )`
    ).run();
  } catch {}
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let rows = [];
  let migrationNeeded = false;
  try {
    await ensureCategoriesTable(env.DB);
    const res = await env.DB.prepare('SELECT * FROM catalog_categories').all();
    rows = (res && res.results) || [];
  } catch (e) {
    if (/no such table/i.test(e.message || '')) migrationNeeded = true;
  }

  let prodRows = [];
  try {
    const pres = await env.DB.prepare('SELECT gender, category, subcategory, images_json, visible FROM catalog_products').all();
    prodRows = (pres && pres.results) || [];
  } catch {}

  const baseObj = defaultProductsData.default || defaultProductsData;
  const baseCats = baseObj.categories;
  const allProducts = [...(baseObj.products || []), ...prodRows];
  const categories = mergeCatalogCategories(baseCats, rows, allProducts);
  return jsonResponse({ ok: true, categories, migration_needed: migrationNeeded });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body;
  try { body = await request.json(); } catch { return errorResponse('invalid JSON body', 400, 'invalid_json'); }

  const action = sanitizeString(body.action || 'upsert', 16).toLowerCase();
  const rawGender = String(body.gender || '').toLowerCase();
  const targetGenders = rawGender === 'all' ? ['women', 'men'] : (['women', 'men'].includes(rawGender) ? [rawGender] : []);
  const category = slugify(body.category);
  if (!targetGenders.length) return errorResponse('gender must be women, men, or all', 400, 'invalid_gender');
  if (!category) return errorResponse('category key is required', 400, 'missing_category');

  await ensureCategoriesTable(env.DB);

  if (action === 'reset') {
    for (const g of targetGenders) {
      const id = `${g}:${category}`;
      try {
        await env.DB.prepare('DELETE FROM catalog_categories WHERE id = ?').bind(id).run();
      } catch (e) {
        if (/no such table/i.test(e.message || '')) return errorResponse('apply migrations/0005_catalog_categories.sql first', 503, 'migration_required');
        throw e;
      }
    }
    return jsonResponse({ ok: true, reset: targetGenders.map((g) => `${g}:${category}`).join(',') });
  }

  const label = sanitizeString(body.label, 80) || category;
  const visible = body.visible === false ? 0 : 1;
  const rawSubs = Array.isArray(body.subcategories) ? body.subcategories : [];
  const subcategories = rawSubs
    .map((s) => {
      const sLabel = sanitizeString(typeof s === 'string' ? s : s?.label, 60);
      const sKey = slugify(typeof s === 'string' ? s : (s?.key || sLabel));
      return sKey && sLabel ? { key: sKey, label: sLabel } : null;
    })
    .filter(Boolean);

  const now = new Date().toISOString();
  for (const g of targetGenders) {
    const id = `${g}:${category}`;
    try {
      await env.DB.prepare(
        `INSERT INTO catalog_categories (id, gender, category, label, subcategories_json, visible, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           label = excluded.label,
           subcategories_json = excluded.subcategories_json,
           visible = excluded.visible,
           updated_at = excluded.updated_at`
      ).bind(id, g, category, label, JSON.stringify(subcategories), visible, now).run();
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0005_catalog_categories.sql in D1 Console first', 503, 'migration_required');
      }
      throw e;
    }
  }

  return jsonResponse({ ok: true, id: `${targetGenders[0]}:${category}`, genders: targetGenders, gender: rawGender, category, label, subcategories, visible: Boolean(visible) });
}
