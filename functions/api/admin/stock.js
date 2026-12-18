/**
 * GET  /api/admin/stock  -> lists all catalog variants merged with D1 stock + active holds
 * POST /api/admin/stock  -> batch update quantities or seed missing catalog SKUs
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const catalog = await syncCatalogFromDb(env.DB);
  const [stockRes, holdRes] = await Promise.all([
    env.DB.prepare('SELECT sku, quantity_available, updated_at FROM stock').all(),
    env.DB.prepare(
      "SELECT sku, SUM(qty) AS held FROM reservations WHERE status = 'active' AND expires_at > ? GROUP BY sku"
    )
      .bind(new Date().toISOString())
      .all(),
  ]);

  const stockMap = new Map();
  for (const r of stockRes.results || []) {
    stockMap.set(r.sku, {
      quantity_available: Number(r.quantity_available) || 0,
      updated_at: r.updated_at || null,
    });
  }

  const holdMap = new Map();
  for (const r of holdRes.results || []) {
    holdMap.set(r.sku, Number(r.held) || 0);
  }

  const items = [];
  for (const p of (catalog && catalog.products) || []) {
    if (p.status === 'trash') continue;
    const colors = Array.isArray(p.colors) ? p.colors : [];
    const fallbackImg = (Array.isArray(p.images) && p.images[0]) || '';
    for (const v of p.variants || []) {
      const row = stockMap.get(v.sku);
      const colourName = v.colour || v.color || '';
      const matchedColor = colors.find(
        (c) => String(c?.name || '').trim().toLowerCase() === String(colourName).trim().toLowerCase()
      );
      const image = (matchedColor && ((Array.isArray(matchedColor.images) && matchedColor.images[0]) || matchedColor.image)) || fallbackImg;
      items.push({
        sku: v.sku,
        product_id: p.id,
        product_name: p.name,
        colour: colourName,
        color_hex: (matchedColor && matchedColor.hex) || '',
        image,
        size: v.size || '',
        price_pkr: p.price_pkr,
        quantity_available: row ? row.quantity_available : 0,
        reserved: holdMap.get(v.sku) || 0,
        missing_in_d1: !row,
        updated_at: row ? row.updated_at : null,
      });
    }
  }

  return jsonResponse({ ok: true, items });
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

  const catalog = await syncCatalogFromDb(env.DB);
  const validSkus = new Set();
  for (const p of (catalog && catalog.products) || []) {
    for (const v of p.variants || []) validSkus.add(v.sku);
  }

  const now = new Date().toISOString();

  if (body.action === 'seed_missing') {
    const qty = body.default_qty !== undefined ? Number(body.default_qty) : 0;
    if (!Number.isInteger(qty) || qty < 0 || qty > 100000) {
      return errorResponse('default_qty must be an integer between 0 and 100000', 400, 'invalid_qty');
    }
    const existingRes = await env.DB.prepare('SELECT sku FROM stock').all();
    const existing = new Set((existingRes.results || []).map((r) => r.sku));
    const missing = [...validSkus].filter((sku) => !existing.has(sku));

    if (missing.length > 0) {
      const stmt = env.DB.prepare(
        'INSERT OR IGNORE INTO stock (sku, quantity_available, updated_at) VALUES (?, ?, ?)'
      );
      await env.DB.batch(missing.map((sku) => stmt.bind(sku, qty, now)));
    }
    return jsonResponse({ ok: true, seeded: missing.length, default_qty: qty });
  }

  const updates = Array.isArray(body.updates) ? body.updates : [];
  if (updates.length === 0) {
    return errorResponse('updates array is required', 400, 'missing_updates');
  }
  if (updates.length > 300) {
    return errorResponse('too many updates in one request (max 300)', 400, 'too_many_updates');
  }

  const clean = [];
  for (const item of updates) {
    const sku = String(item?.sku || '').trim();
    const qty = Number(item?.quantity_available);
    if (!validSkus.has(sku)) {
      return errorResponse(`unknown SKU: ${sku}`, 400, 'unknown_sku');
    }
    if (!Number.isInteger(qty) || qty < 0 || qty > 100000) {
      return errorResponse(`invalid quantity for ${sku}`, 400, 'invalid_qty');
    }
    clean.push({ sku, qty });
  }

  const stmt = env.DB.prepare(
    `INSERT INTO stock (sku, quantity_available, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(sku) DO UPDATE SET
       quantity_available = excluded.quantity_available,
       updated_at = excluded.updated_at`
  );
  await env.DB.batch(clean.map((u) => stmt.bind(u.sku, u.qty, now)));

  return jsonResponse({ ok: true, updated: clean.length });
}
