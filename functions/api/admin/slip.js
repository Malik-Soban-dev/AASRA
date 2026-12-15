/**
 * GET /api/admin/slip?id=<order_id>&layout=a4|thermal
 * GET /api/admin/slip?status=paid,packed&layout=a4|thermal
 *
 * Returns printable HTML parcel packing slips (full delivery address, full phone,
 * "PREPAID — DO NOT COLLECT CASH" banner, and SKU pack checklist).
 */

import { requireAdminAuth, errorResponse } from '../../lib/admin-auth.js';
import { buildPackingSlipsHtml } from '../../lib/packing-slip.js';
import { getFinanceSettings } from '../../lib/finance.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const id = (url.searchParams.get('id') || '').trim();
  const statusParam = (url.searchParams.get('status') || 'paid,packed').trim();
  const layout = url.searchParams.get('layout') === 'thermal' ? 'thermal' : 'a4';

  let orders = [];
  if (id) {
    const row = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!row) return errorResponse('order not found', 404, 'not_found');
    orders = [row];
  } else {
    const allowed = new Set(['paid', 'packed', 'shipped', 'delivered', 'paid-stock-short']);
    const statuses = statusParam
      .split(',')
      .map((s) => s.trim())
      .filter((s) => allowed.has(s));
    const list = statuses.length ? statuses : ['paid', 'packed'];
    const placeholders = list.map(() => '?').join(',');
    const res = await env.DB.prepare(
      `SELECT * FROM orders WHERE status IN (${placeholders}) ORDER BY created_at ASC LIMIT 100`
    ).bind(...list).all();
    orders = (res && res.results) || [];
  }

  const financeSettings = await getFinanceSettings(env.DB);
  const { html, nonce } = buildPackingSlipsHtml(orders, { layout, env, financeSettings });

  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self';`,
    },
  });
}
