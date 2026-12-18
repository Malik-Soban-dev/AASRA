/**
 * GET  /api/admin/products -> lists all products (with colors, swatches, sizes, images, subcategories)
 * POST /api/admin/products -> create or edit any product (colors, swatches, images, sizes, subcategory, price, visibility)
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';
import { sanitizeString } from '../../lib/validation.js';
import { purgeSkusFromDb, purgeExpiredProductTrash } from '../../lib/trash.js';
import baseProductsData from '../../../data/products.json' with { type: 'json' };

const defaultProductsList = (baseProductsData.default || baseProductsData).products || [];
const defaultProductsDataFallbackIds = new Set(defaultProductsList.map((p) => p.id));

function slugify(s) {
  return String(s || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function colorCode(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[^A-Z ]/g, '')
    .split(' ')
    .filter(Boolean)
    .map((w) => w.slice(0, 3))
    .join('')
    .slice(0, 4) || 'STD';
}

function cleanImageStr(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.startsWith('data:image/')) {
    // Allow compressed browser uploads up to ~350KB data URL
    return s.length <= 360000 ? s : '';
  }
  if (s.startsWith('/') || s.startsWith('https://') || s.startsWith('http://')) {
    return s.slice(0, 500);
  }
  return '';
}

function normalizeColors(rawColors, fallbackImg, fallbackColorName) {
  const list = Array.isArray(rawColors) ? rawColors : [];
  const out = [];
  const seen = new Set();
  for (const c of list) {
    if (!c) continue;
    const name = sanitizeString(c.name || c.color || c.colour, 40);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const hexRaw = String(c.hex || '').trim();
    const hex = /^#[0-9a-f]{3,8}$/i.test(hexRaw) ? hexRaw : '#b8b0a4';
    const rawImgs = Array.isArray(c.images) ? c.images : [];
    const imgs = [];
    const seenImg = new Set();
    for (const r of [c.image, ...rawImgs, fallbackImg]) {
      const s = cleanImageStr(r);
      if (s && !seenImg.has(s)) { seenImg.add(s); imgs.push(s); }
    }
    if (imgs.length === 0) imgs.push('/images/look/banner-runway.jpg');
    out.push({ name, hex, image: imgs[0], images: imgs });
  }
  if (out.length === 0) {
    const name = sanitizeString(fallbackColorName, 40) || 'Natural';
    const defImg = cleanImageStr(fallbackImg) || '/images/look/banner-runway.jpg';
    out.push({
      name,
      hex: '#d8d0c4',
      image: defImg,
      images: [defImg],
    });
  }
  return out;
}

function normalizeGallery(rawImages, colors) {
  const out = [];
  const seen = new Set();
  for (const c of colors) {
    const cImgs = Array.isArray(c.images) && c.images.length ? c.images : [c.image];
    for (const ci of cImgs) {
      if (ci && !seen.has(ci)) { seen.add(ci); out.push(ci); }
    }
  }
  for (const raw of (Array.isArray(rawImages) ? rawImages : [])) {
    const im = cleanImageStr(raw);
    if (im && !seen.has(im)) { seen.add(im); out.push(im); }
  }
  if (out.length === 0) out.push('/images/look/banner-runway.jpg');
  return out;
}

function normalizeSizeGuide(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const preset = sanitizeString(raw.preset, 40) || '';
  const note = sanitizeString(raw.note, 280) || '';
  const image = cleanImageStr(raw.image);
  const table = sanitizeString(raw.table, 2000) || '';
  if (!preset && !note && !image && !table) return null;
  return { preset, note, image, table };
}

function buildAutoSkuPrefix(name, gender, category, existingIds = new Set()) {
  const g = gender === 'men' ? 'M' : 'W';
  const catCode = String(category || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 2) || 'PD';
  const words = String(name || '')
    .toUpperCase()
    .replace(/[^A-Z0-9 ]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  let nameCode = 'ITEM';
  if (words.length >= 2) {
    nameCode = (words[0].slice(0, 2) + words.slice(1).map((w) => w[0]).join('')).slice(0, 4);
  } else if (words.length === 1) {
    nameCode = words[0].slice(0, 4);
  }
  const base = `AS-${g}${catCode}-${nameCode}`;
  if (!existingIds.has(base)) return base;
  let n = 2;
  while (existingIds.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

function buildVariants(skuBase, colors, sizes) {
  const prefix = skuBase.startsWith('AS-') ? skuBase : `AS-${skuBase}`;
  const variants = [];
  for (const c of colors) {
    const cc = colorCode(c.name);
    const cImgs = Array.isArray(c.images) && c.images.length ? c.images : (c.image ? [c.image] : []);
    for (const sz of sizes) {
      variants.push({
        sku: `${prefix}-${cc}-${sz}`,
        size: sz,
        color: c.name,
        colour: c.name,
        hex: c.hex,
        image: cImgs[0] || c.image,
        images: cImgs,
      });
    }
  }
  return variants;
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await purgeExpiredProductTrash(env.DB, new Date(), defaultProductsList, defaultProductsDataFallbackIds);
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
    details: p.details || [],
    compare_at_pkr: p.compare_at_pkr || null,
    seo: p.seo || null,
    fit: p.fit || '',
    model_info: p.model_info || '',
    size_guide: p.size_guide || null,
    fabric: p.fabric || '',
    care: p.care || '',
    badge: p.badge || '',
    status: p.status || (p.visible ? 'published' : 'draft'),
    trashed_at: p.trashed_at || null,
    visible: Boolean(p.visible),
    sizes: p.sizes || [],
    colors: p.colors || [],
    images: p.images || [],
    variant_count: (p.variants || []).length,
    overridden: overrideIds.has(p.id),
    is_sample: defaultProductsDataFallbackIds.has(p.id),
    is_custom: !overrideIds.has(p.id) ? false : !((defaultProductsDataFallbackIds).has(p.id)),
  }));

  return jsonResponse({ ok: true, products, categories: catalog.categories || { women: [], men: [] } });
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

  if (action === 'bulk') {
    const bulkAction = sanitizeString(body.bulk_action, 24).toLowerCase();
    const ids = Array.isArray(body.ids)
      ? [...new Set(body.ids.map((x) => sanitizeString(x, 64)).filter(Boolean))].slice(0, 100)
      : [];
    if (!['published', 'draft', 'trash', 'delete'].includes(bulkAction)) {
      return errorResponse('bulk_action must be published, draft, trash, or delete', 400, 'invalid_action');
    }
    if (!ids.length) return errorResponse('ids is required', 400, 'missing_ids');

    let affected = 0;
    let skipped = 0;
    try {
      for (const pid of ids) {
        const existing = (catalog.products || []).find((p) => p.id === pid);
        if (!existing) { skipped++; continue; }
        if (bulkAction === 'delete') {
          const skus = (existing.variants || []).map((v) => v.sku).filter(Boolean);
          await purgeSkusFromDb(env.DB, skus);
          if (defaultProductsDataFallbackIds.has(pid)) {
            await env.DB.prepare(
              `INSERT OR REPLACE INTO catalog_products
               (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
               VALUES (?, ?, '[Deleted Sample]', 'women', 'deleted', '', 0, '', '', '', NULL, 0, '{"gallery":[],"status":"deleted"}', '[]', ?)`
            ).bind(pid, `__deleted__${pid}`, now).run();
          } else {
            await env.DB.prepare('DELETE FROM catalog_products WHERE id = ?').bind(pid).run();
          }
          affected++;
        } else {
          const nextStatus = bulkAction;
          const visible = nextStatus === 'published' ? 1 : 0;
          const trashedAt = nextStatus === 'trash' ? (existing.trashed_at || now) : undefined;
          const imagesPayload = {
            gallery: existing.images || [],
            details: existing.details || [],
            compare_at_pkr: existing.compare_at_pkr || null,
            seo: existing.seo || null,
            ...(existing.fit ? { fit: existing.fit } : {}),
            ...(existing.model_info ? { model_info: existing.model_info } : {}),
            ...(existing.size_guide ? { size_guide: existing.size_guide } : {}),
            status: nextStatus,
            ...(trashedAt ? { trashed_at: trashedAt } : {}),
          };
          await env.DB.prepare(
            `INSERT INTO catalog_products
             (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               visible = excluded.visible,
               images_json = excluded.images_json,
               updated_at = excluded.updated_at`
          ).bind(
            existing.id,
            existing.slug,
            existing.name,
            existing.gender,
            existing.category,
            existing.subcategory || '',
            existing.price_pkr,
            existing.description || '',
            existing.fabric || '',
            existing.care || '',
            existing.badge || null,
            visible,
            JSON.stringify(imagesPayload),
            JSON.stringify(existing.variants || []),
            now
          ).run();
          affected++;
        }
      }
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
      }
      throw e;
    }
    return jsonResponse({ ok: true, bulk_action: bulkAction, affected, skipped });
  }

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

  if (action === 'delete') {
    const id = sanitizeString(body.id, 64);
    if (!id) return errorResponse('id is required', 400, 'missing_id');
    const prod = (catalog.products || []).find((p) => p.id === id) || defaultProductsList.find((p) => p.id === id);
    const skus = (prod?.variants || []).map((v) => v.sku).filter(Boolean);
    try {
      await purgeSkusFromDb(env.DB, skus);
      if (defaultProductsDataFallbackIds.has(id)) {
        await env.DB.prepare(
          `INSERT OR REPLACE INTO catalog_products
           (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
           VALUES (?, ?, '[Deleted Sample]', 'women', 'deleted', '', 0, '', '', '', NULL, 0, '{"gallery":[],"status":"deleted"}', '[]', ?)`
        ).bind(id, `__deleted__${id}`, now).run();
      } else {
        await env.DB.prepare('DELETE FROM catalog_products WHERE id = ?').bind(id).run();
      }
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
      }
      throw e;
    }
    return jsonResponse({ ok: true, delete: id, cleaned_skus: skus.length });
  }

  if (action === 'create') {
    const name = sanitizeString(body.name, 120);
    const gender = ['women', 'men'].includes(body.gender) ? body.gender : 'women';
    const category = slugify(body.category) || 'new-in';
    const subcategory = slugify(body.subcategory) || '';
    const price = Number(body.price_pkr);
    let skuPrefix = String(sanitizeString(body.sku_prefix, 24) || '').toUpperCase().replace(/[^A-Z0-9-]/g, '');
    const sizesRaw = Array.isArray(body.sizes) ? body.sizes : String(body.sizes || 'S,M,L').split(',');
    const sizes = sizesRaw.map((s) => sanitizeString(s, 12).toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean);

    if (!name) return errorResponse('product name is required', 400, 'missing_name');
    if (!Number.isInteger(price) || price <= 0) return errorResponse('price_pkr must be a positive integer', 400, 'invalid_price');
    if (sizes.length === 0) return errorResponse('at least one size is required', 400, 'missing_sizes');

    const existingIds = new Set((catalog.products || []).map((p) => p.id));
    if (!skuPrefix) {
      skuPrefix = buildAutoSkuPrefix(name, gender, category, existingIds);
    } else if (!skuPrefix.startsWith('AS-')) {
      skuPrefix = `AS-${skuPrefix}`;
    }

    const id = sanitizeString(body.id, 40) || skuPrefix;
    const slug = sanitizeString(body.slug, 120) || slugify(name);
    if ((catalog.products || []).some((p) => p.id === id || p.slug === slug)) {
      return errorResponse('a product with this ID or slug already exists', 409, 'duplicate_product');
    }

    const colors = normalizeColors(body.colors, body.image, body.color_name);
    const images = normalizeGallery(body.images, colors);
    const variants = buildVariants(skuPrefix, colors, sizes);

    const description = sanitizeString(body.description, 1000);
    const details = (Array.isArray(body.details) ? body.details : String(body.details || '').split('\n'))
      .map((d) => sanitizeString(d, 160))
      .filter(Boolean);
    const compareAt = Number(body.compare_at_pkr);
    const compareAtPkr = Number.isInteger(compareAt) && compareAt > price ? compareAt : null;
    const seo = body.seo && typeof body.seo === 'object'
      ? {
          title: sanitizeString(body.seo.title, 120),
          description: sanitizeString(body.seo.description, 320),
          keywords: sanitizeString(body.seo.keywords, 200),
        }
      : null;
    const status = ['published', 'draft', 'trash'].includes(body.status)
      ? body.status
      : (body.visible === false ? 'draft' : 'published');
    const fit = sanitizeString(body.fit, 60) || '';
    const modelInfo = sanitizeString(body.model_info, 180) || '';
    const sizeGuide = normalizeSizeGuide(body.size_guide);
    const imagesPayload = (details.length || compareAtPkr || status !== 'published' || fit || modelInfo || sizeGuide || (seo && (seo.title || seo.description || seo.keywords)))
      ? {
          gallery: images,
          details,
          compare_at_pkr: compareAtPkr,
          seo,
          ...(fit ? { fit } : {}),
          ...(modelInfo ? { model_info: modelInfo } : {}),
          ...(sizeGuide ? { size_guide: sizeGuide } : {}),
          status,
        }
      : images;

    const fabric = sanitizeString(body.fabric, 240);
    const care = sanitizeString(body.care, 240);
    const badge = sanitizeString(body.badge, 32) || null;
    const visible = status === 'published' ? 1 : 0;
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
        JSON.stringify(imagesPayload), JSON.stringify(variants), now
      ).run();

      const stmt = env.DB.prepare('INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (?, ?, ?)');
      if (variants.length) {
        await env.DB.batch(variants.map((v) => stmt.bind(v.sku, defaultStock, now)));
      }
    } catch (e) {
      if (/no such table/i.test(e.message || '')) {
        return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
      }
      throw e;
    }

    return jsonResponse({ ok: true, id, slug, sku_prefix: id, variants_created: variants.length });
  }

  // action === 'update'
  const id = sanitizeString(body.id, 64);
  if (!id) return errorResponse('product id is required', 400, 'missing_id');
  const existing = (catalog.products || []).find((p) => p.id === id);
  if (!existing) return errorResponse('product not found', 404, 'not_found');

  const name = body.name !== undefined ? sanitizeString(body.name, 120) : existing.name;
  const gender = body.gender !== undefined && ['women', 'men'].includes(body.gender) ? body.gender : existing.gender;
  const category = body.category !== undefined ? (slugify(body.category) || existing.category) : existing.category;
  const subcategory = body.subcategory !== undefined ? slugify(body.subcategory) : (existing.subcategory || '');
  const price = body.price_pkr !== undefined ? Number(body.price_pkr) : existing.price_pkr;
  const description = body.description !== undefined ? sanitizeString(body.description, 1000) : (existing.description || '');
  const fabric = body.fabric !== undefined ? sanitizeString(body.fabric, 240) : (existing.fabric || '');
  const care = body.care !== undefined ? sanitizeString(body.care, 240) : (existing.care || '');
  const badge = body.badge !== undefined ? (sanitizeString(body.badge, 32) || null) : (existing.badge || null);
  const status = ['published', 'draft', 'trash'].includes(body.status)
    ? body.status
    : (body.visible !== undefined
        ? (body.visible ? 'published' : 'draft')
        : (existing.status || (existing.visible ? 'published' : 'draft')));
  const visible = status === 'published' ? 1 : 0;

  if (!name) return errorResponse('name cannot be empty', 400, 'invalid_name');
  if (!Number.isInteger(price) || price <= 0) {
    return errorResponse('price_pkr must be a positive integer', 400, 'invalid_price');
  }

  let colors = existing.colors || [];
  let sizes = existing.sizes || [];
  let images = existing.images || [];
  let variants = existing.variants || [];

  const hasColorEdit = Array.isArray(body.colors) && body.colors.length > 0;
  const hasSizeEdit = body.sizes !== undefined;
  const hasImgEdit = Array.isArray(body.images);

  if (hasColorEdit) {
    colors = normalizeColors(body.colors, images[0], 'Natural');
  }
  if (hasSizeEdit) {
    const rawS = Array.isArray(body.sizes) ? body.sizes : String(body.sizes || '').split(',');
    const parsedS = rawS.map((s) => sanitizeString(s, 12).toUpperCase().replace(/[^A-Z0-9]/g, '')).filter(Boolean);
    if (parsedS.length > 0) sizes = parsedS;
  }
  if (hasColorEdit || hasImgEdit) {
    images = normalizeGallery(hasImgEdit ? body.images : images, colors);
  }
  if (hasColorEdit || hasSizeEdit) {
    const existingByColorSize = new Map(
      (existing.variants || []).map((v) => [`${v.color || v.colour}::${v.size}`, v])
    );
    const built = buildVariants(existing.id, colors, sizes);
    variants = built.map((v) => {
      const old = existingByColorSize.get(`${v.color}::${v.size}`);
      return old ? { ...v, sku: old.sku } : v;
    });
  }

  const details = body.details !== undefined
    ? (Array.isArray(body.details) ? body.details : String(body.details || '').split('\n'))
        .map((d) => sanitizeString(d, 160))
        .filter(Boolean)
    : (existing.details || []);
  const compareAt = body.compare_at_pkr !== undefined ? Number(body.compare_at_pkr) : existing.compare_at_pkr;
  const compareAtPkr = Number.isInteger(Number(compareAt)) && Number(compareAt) > price ? Number(compareAt) : null;
  const seo = body.seo !== undefined
    ? (body.seo && typeof body.seo === 'object'
        ? {
            title: sanitizeString(body.seo.title, 120),
            description: sanitizeString(body.seo.description, 320),
            keywords: sanitizeString(body.seo.keywords, 200),
          }
        : null)
    : (existing.seo || null);
  const fit = body.fit !== undefined ? (sanitizeString(body.fit, 60) || '') : (existing.fit || '');
  const modelInfo = body.model_info !== undefined ? (sanitizeString(body.model_info, 180) || '') : (existing.model_info || '');
  const sizeGuide = body.size_guide !== undefined ? normalizeSizeGuide(body.size_guide) : (existing.size_guide || null);
  const trashedAt = status === 'trash' ? (existing.trashed_at || now) : undefined;
  const imagesPayload = (details.length || compareAtPkr || status !== 'published' || fit || modelInfo || sizeGuide || (seo && (seo.title || seo.description || seo.keywords)))
    ? {
        gallery: images,
        details,
        compare_at_pkr: compareAtPkr,
        seo,
        ...(fit ? { fit } : {}),
        ...(modelInfo ? { model_info: modelInfo } : {}),
        ...(sizeGuide ? { size_guide: sizeGuide } : {}),
        status,
        ...(trashedAt ? { trashed_at: trashedAt } : {}),
      }
    : images;

  try {
    await env.DB.prepare(
      `INSERT INTO catalog_products
       (id, slug, name, gender, category, subcategory, price_pkr, description, fabric, care, badge, visible, images_json, variants_json, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         gender = excluded.gender,
         category = excluded.category,
         subcategory = excluded.subcategory,
         price_pkr = excluded.price_pkr,
         description = excluded.description,
         fabric = excluded.fabric,
         care = excluded.care,
         badge = excluded.badge,
         visible = excluded.visible,
         images_json = excluded.images_json,
         variants_json = excluded.variants_json,
         updated_at = excluded.updated_at`
    ).bind(
      existing.id,
      existing.slug,
      name,
      gender,
      category,
      subcategory,
      price,
      description,
      fabric,
      care,
      badge,
      visible,
      JSON.stringify(imagesPayload),
      JSON.stringify(variants),
      now
    ).run();

    if (variants.length) {
      const stmt = env.DB.prepare('INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (?, 0, ?)');
      await env.DB.batch(variants.map((v) => stmt.bind(v.sku, now)));
    }
  } catch (e) {
    if (/no such table/i.test(e.message || '')) {
      return errorResponse('apply migrations/0004_catalog_overrides.sql first', 503, 'migration_required');
    }
    throw e;
  }

  return jsonResponse({ ok: true, id: existing.id, price_pkr: price, status, visible: Boolean(visible), variants_count: variants.length });
}
