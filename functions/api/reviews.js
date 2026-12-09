/**
 * Public Product Reviews & Fit Ratings API:
 *   GET  /api/reviews?slug=<slug> -> returns approved reviews + stats
 *   POST /api/reviews             -> submits a review (pending moderation), auto-checks verified purchase
 */

import { isValidEmail, sanitizeString } from '../lib/validation.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import {
  ensureReviewsAndAlertsTables,
  getProductReviewsSummary,
  verifyPurchaseForEmail,
} from '../lib/reviews.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

function makeReviewId() {
  const bytes = new Uint8Array(5);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `rev_${Date.now().toString(36)}_${hex}`;
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const slug = String(url.searchParams.get('slug') || '').trim().toLowerCase();
  if (!slug || !/^[a-z0-9-]{2,120}$/.test(slug)) {
    return errorResponse('invalid product slug', 400, 'invalid_slug');
  }
  const summary = await getProductReviewsSummary(env?.DB, slug);
  return jsonResponse({ ok: true, slug, ...summary });
}

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid_json', 400, 'invalid_json');
  }

  const slug = String(body.slug || '').trim().toLowerCase();
  if (!slug || !/^[a-z0-9-]{2,120}$/.test(slug)) {
    return errorResponse('invalid product slug', 400, 'invalid_slug');
  }
  const authorName = sanitizeString(body.author_name || body.name || '', 80);
  if (authorName.length < 2) {
    return errorResponse('Please enter your name (min 2 characters).', 400, 'invalid_name');
  }
  const authorEmail = String(body.author_email || body.email || '').trim().toLowerCase();
  if (!isValidEmail(authorEmail)) {
    return errorResponse('Please enter a valid email address.', 400, 'invalid_email');
  }
  const rating = Number(body.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return errorResponse('Rating must be between 1 and 5.', 400, 'invalid_rating');
  }
  const fit = ['small', 'true', 'large'].includes(body.fit) ? body.fit : 'true';
  const title = sanitizeString(body.title || '', 120);
  const reviewBody = sanitizeString(body.body || '', 1200);
  if (reviewBody.length < 8) {
    return errorResponse('Please write at least 8 characters in your review.', 400, 'invalid_body');
  }

  if (env?.TURNSTILE_SECRET_KEY && String(env.TURNSTILE_SECRET_KEY).trim()) {
    const ts = await verifyTurnstile(env, body.turnstile_token);
    if (!ts.ok) return errorResponse(ts.error, ts.status, ts.code);
  }

  if (!env?.DB) {
    return errorResponse('Database unavailable', 503, 'db_unavailable');
  }

  await ensureReviewsAndAlertsTables(env.DB);
  const { verified, orderId } = await verifyPurchaseForEmail(env.DB, authorEmail, slug, body.product_name || '');
  const id = makeReviewId();

  try {
    await env.DB.prepare(
      `INSERT INTO product_reviews (
        id, product_slug, author_name, author_email, order_id,
        verified_purchase, rating, fit, title, body, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', datetime('now'))`
    ).bind(
      id,
      slug,
      authorName,
      authorEmail,
      orderId || '',
      verified ? 1 : 0,
      rating,
      fit,
      title,
      reviewBody
    ).run();
  } catch (err) {
    return errorResponse(err && err.message ? err.message : 'Could not save review', 500, 'db_error');
  }

  return jsonResponse({
    ok: true,
    id,
    status: 'pending',
    verified_purchase: verified,
    message: 'Thank you — your review has been submitted and will appear once approved.',
  });
}
