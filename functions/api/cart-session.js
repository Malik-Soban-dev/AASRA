/**
 * Public Bag Recovery Session API:
 *   GET  /api/cart-session?token=<token> -> returns saved items for /cart?recover=<token>
 *   POST /api/cart-session               -> captures email/phone + items for abandoned bag reminders
 */

import { upsertAbandonedCart, getAbandonedCartByToken } from '../lib/recovery.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

export async function onRequestGet({ request, env }) {
  const url = new URL(request.url);
  const token = (url.searchParams.get('token') || '').trim();
  if (!token) return json({ ok: false, error: 'missing_token' }, 400);

  const cart = await getAbandonedCartByToken(env.DB, token);
  if (!cart) return json({ ok: false, error: 'not_found' }, 404);
  return json({ ok: true, cart });
}

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, error: 'invalid_json' }, 400);
  }

  const res = await upsertAbandonedCart(env.DB, body || {});
  if (res.error) return json({ ok: false, error: res.error }, 400);
  return json(res, 200);
}
