/**
 * POST /api/coupon  { code, cart?, subtotal? }
 *
 * Validates a coupon code against D1 `coupons` and returns the PKR discount
 * preview for checkout without exposing internal coupon table structure.
 */

import { validateCart, sanitizeString } from '../lib/validation.js';
import { applyCoupon, findProductBySku, syncCatalogFromDb } from '../lib/pricing.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function reasonMessage(reason, minOrder) {
  if (reason === 'coupon_expired') return 'This coupon has expired.';
  if (reason === 'coupon_limit_reached') return 'This coupon has reached its usage limit.';
  if (reason === 'min_order_not_met') {
    return `Minimum order of PKR ${Number(minOrder || 0).toLocaleString('en-PK')} required for this coupon.`;
  }
  return 'Coupon code not found or inactive.';
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ ok: false, valid: false, error: 'invalid_json' }, 400);
  }

  const code = sanitizeString(body?.code, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
  if (!code) {
    return jsonResponse({ ok: false, valid: false, error: 'Please enter a coupon code.' }, 400);
  }

  let subtotal = Number(body?.subtotal);
  if (Array.isArray(body?.cart) && body.cart.length > 0) {
    const v = validateCart(body.cart);
    if (!v.ok) {
      return jsonResponse({ ok: false, valid: false, error: v.error }, 400);
    }
    await syncCatalogFromDb(env.DB);
    let calc = 0;
    for (const item of v.items) {
      const found = findProductBySku(item.sku);
      if (found) calc += found.product.price_pkr * item.qty;
    }
    subtotal = calc;
  }

  if (!Number.isFinite(subtotal) || subtotal <= 0) {
    return jsonResponse({ ok: false, valid: false, error: 'Your bag is empty.' }, 400);
  }

  const row = await env.DB.prepare('SELECT * FROM coupons WHERE code = ?').bind(code).first();
  if (!row) {
    return jsonResponse({
      ok: true,
      valid: false,
      code,
      discount: 0,
      reason: 'coupon_not_found',
      message: reasonMessage('coupon_not_found'),
    });
  }

  const res = applyCoupon(
    {
      code: row.code,
      type: row.type,
      value: row.value,
      min_order: row.min_order || 0,
      expires_at: row.expires_at,
      usage_limit: row.usage_limit,
      used_count: row.used_count || 0,
    },
    Math.floor(subtotal),
    new Date().toISOString()
  );

  return jsonResponse({
    ok: true,
    valid: res.applied,
    code: res.code,
    type: row.type,
    value: row.value,
    discount: res.discount,
    subtotal: Math.floor(subtotal),
    total_after_discount: Math.max(0, Math.floor(subtotal) - res.discount),
    reason: res.reason,
    message: res.applied
      ? `Coupon ${res.code} applied — saving PKR ${res.discount.toLocaleString('en-PK')}.`
      : reasonMessage(res.reason, row.min_order),
  });
}
