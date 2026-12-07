/**
 * GET /api/admin/dashboard -> Store overview KPIs for /admin
 */

import { requireAdminAuth, jsonResponse } from '../../lib/admin-auth.js';
import { syncCatalogFromDb } from '../../lib/pricing.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const catalog = await syncCatalogFromDb(env.DB);
  const access2faUser = request.headers.get('Cf-Access-Authenticated-User-Email') || '';
  const catalogSkus = [];
  for (const p of (catalog && catalog.products) || []) {
    for (const v of p.variants || []) catalogSkus.push(v.sku);
  }

  const now = new Date();
  const iso7d = new Date(now.getTime() - 7 * 86400_000).toISOString();
  const iso30d = new Date(now.getTime() - 30 * 86400_000).toISOString();

  const [statusRows, revenueRow, rev7dRow, rev30dRow, stockRows, newsletterRow, emailFailRow] =
    await Promise.all([
      env.DB.prepare('SELECT status, COUNT(*) AS cnt FROM orders GROUP BY status').all(),
      env.DB.prepare(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_pkr FROM orders WHERE status IN ('paid','packed','shipped','delivered')"
      ).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_pkr FROM orders WHERE status IN ('paid','packed','shipped','delivered') AND created_at >= ?"
      ).bind(iso7d).first(),
      env.DB.prepare(
        "SELECT COUNT(*) AS cnt, COALESCE(SUM(total), 0) AS sum_pkr FROM orders WHERE status IN ('paid','packed','shipped','delivered') AND created_at >= ?"
      ).bind(iso30d).first(),
      env.DB.prepare('SELECT sku, quantity_available FROM stock').all(),
      env.DB.prepare('SELECT COUNT(*) AS cnt FROM newsletter').first().catch(() => ({ cnt: 0 })),
      env.DB.prepare(
        "SELECT COUNT(*) AS cnt FROM order_events WHERE type = 'email_failed' AND created_at >= ?"
      ).bind(iso7d).first().catch(() => ({ cnt: 0 })),
    ]);

  const byStatus = {};
  for (const r of statusRows.results || []) {
    byStatus[r.status] = Number(r.cnt) || 0;
  }

  const stockMap = new Map();
  for (const r of stockRows.results || []) {
    stockMap.set(r.sku, Number(r.quantity_available) || 0);
  }

  let missingSkus = 0;
  let zeroSkus = 0;
  let lowSkus = 0;
  for (const sku of catalogSkus) {
    if (!stockMap.has(sku)) {
      missingSkus++;
    } else {
      const q = stockMap.get(sku);
      if (q === 0) zeroSkus++;
      else if (q <= 3) lowSkus++;
    }
  }

  return jsonResponse({
    ok: true,
    orders: {
      by_status: byStatus,
      needs_fulfilment: (byStatus.paid || 0) + (byStatus.packed || 0),
      stock_short: byStatus['paid-stock-short'] || 0,
      pending_payment: byStatus['pending-payment'] || 0,
      paid_all_time_count: Number(revenueRow?.cnt) || 0,
      paid_all_time_pkr: Number(revenueRow?.sum_pkr) || 0,
      paid_7d_count: Number(rev7dRow?.cnt) || 0,
      paid_7d_pkr: Number(rev7dRow?.sum_pkr) || 0,
      paid_30d_count: Number(rev30dRow?.cnt) || 0,
      paid_30d_pkr: Number(rev30dRow?.sum_pkr) || 0,
    },
    stock: {
      catalog_variants: catalogSkus.length,
      d1_rows: stockMap.size,
      missing_skus: missingSkus,
      zero_skus: zeroSkus,
      low_skus: lowSkus,
    },
    newsletter_count: Number(newsletterRow?.cnt) || 0,
    email_failed_7d: Number(emailFailRow?.cnt) || 0,
    access_2fa_user: access2faUser || null,
  });
}
