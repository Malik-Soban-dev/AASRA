/**
 * Public Back-in-Stock ("Notify Me") API:
 *   POST /api/stock-alert -> registers email (and optional phone) for an out-of-stock SKU
 */

import { isValidEmail, normalizePhone, sanitizeString } from '../lib/validation.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { ensureReviewsAndAlertsTables } from '../lib/reviews.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

function makeAlertId() {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `alt_${Date.now().toString(36)}_${hex}`;
}

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid_json', 400, 'invalid_json');
  }

  const slug = String(body.slug || '').trim().toLowerCase();
  const sku = sanitizeString(body.sku || '', 80);
  const productName = sanitizeString(body.product_name || '', 120);
  const color = sanitizeString(body.color || '', 60);
  const size = sanitizeString(body.size || '', 24);
  const email = String(body.email || '').trim().toLowerCase();
  const phone = normalizePhone(body.phone || '');

  if (!slug || !sku) {
    return errorResponse('Missing product or SKU.', 400, 'invalid_sku');
  }
  if (!isValidEmail(email)) {
    return errorResponse('Please enter a valid email address.', 400, 'invalid_email');
  }

  if (env?.TURNSTILE_SECRET_KEY && String(env.TURNSTILE_SECRET_KEY).trim()) {
    const ts = await verifyTurnstile(env, body.turnstile_token);
    if (!ts.ok) return errorResponse(ts.error, ts.status, ts.code);
  }

  if (!env?.DB) {
    return errorResponse('Database unavailable', 503, 'db_unavailable');
  }

  await ensureReviewsAndAlertsTables(env.DB);

  try {
    const existing = await env.DB.prepare(
      `SELECT id FROM stock_alerts WHERE sku = ? AND LOWER(contact_email) = ? AND status = 'waiting' LIMIT 1`
    ).bind(sku, email).first();

    if (existing) {
      return jsonResponse({
        ok: true,
        already_registered: true,
        message: "You're already on the restock list for this size — we'll email you as soon as it returns.",
      });
    }

    const id = makeAlertId();
    await env.DB.prepare(
      `INSERT INTO stock_alerts (
        id, product_slug, product_name, sku, color, size, contact_email, contact_phone, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'waiting', datetime('now'))`
    ).bind(id, slug, productName, sku, color, size, email, phone || '').run();

    return jsonResponse({
      ok: true,
      id,
      message: "You're on the list! We'll email you as soon as this piece is back in stock.",
    });
  } catch (err) {
    return errorResponse(err && err.message ? err.message : 'Could not save alert', 500, 'db_error');
  }
}
