/**
 * GET  /api/admin/coupons -> lists all coupons in D1
 * POST /api/admin/coupons -> create/update or delete a coupon
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { sanitizeString } from '../../lib/validation.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const rows = await env.DB.prepare(
    'SELECT code, type, value, min_order, expires_at, usage_limit, used_count, created_at FROM coupons ORDER BY created_at DESC'
  ).all();

  return jsonResponse({ ok: true, coupons: rows.results || [] });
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

  const action = sanitizeString(body.action || 'upsert', 16).toLowerCase();
  const code = sanitizeString(body.code, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!code) {
    return errorResponse('valid coupon code is required', 400, 'invalid_code');
  }

  if (action === 'delete') {
    await env.DB.prepare('DELETE FROM coupons WHERE code = ?').bind(code).run();
    return jsonResponse({ ok: true, deleted: code });
  }

  const type = String(body.type || '').toLowerCase();
  if (!['percentage', 'fixed'].includes(type)) {
    return errorResponse('type must be percentage or fixed', 400, 'invalid_type');
  }

  const value = Number(body.value);
  if (!Number.isInteger(value) || value <= 0 || (type === 'percentage' && value > 100)) {
    return errorResponse('invalid coupon value', 400, 'invalid_value');
  }

  const minOrder = body.min_order !== undefined && body.min_order !== '' ? Number(body.min_order) : 0;
  if (!Number.isInteger(minOrder) || minOrder < 0) {
    return errorResponse('min_order must be an integer >= 0', 400, 'invalid_min_order');
  }

  let usageLimit = null;
  if (body.usage_limit !== undefined && body.usage_limit !== null && body.usage_limit !== '') {
    usageLimit = Number(body.usage_limit);
    if (!Number.isInteger(usageLimit) || usageLimit <= 0) {
      return errorResponse('usage_limit must be a positive integer or empty', 400, 'invalid_usage_limit');
    }
  }

  let expiresAt = null;
  if (body.expires_at) {
    const d = new Date(String(body.expires_at));
    if (Number.isNaN(d.getTime())) {
      return errorResponse('expires_at must be a valid date', 400, 'invalid_date');
    }
    expiresAt = d.toISOString();
  }

  const now = new Date().toISOString();
  await env.DB.prepare(
    `INSERT INTO coupons (code, type, value, min_order, expires_at, usage_limit, used_count, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)
     ON CONFLICT(code) DO UPDATE SET
       type = excluded.type,
       value = excluded.value,
       min_order = excluded.min_order,
       expires_at = excluded.expires_at,
       usage_limit = excluded.usage_limit`
  )
    .bind(code, type, value, minOrder, expiresAt, usageLimit, now)
    .run();

  return jsonResponse({ ok: true, code });
}
