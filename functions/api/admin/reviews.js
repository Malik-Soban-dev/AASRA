/**
 * Admin Reviews Moderation API:
 *   GET  /api/admin/reviews?status=pending|approved|rejected|all
 *   POST /api/admin/reviews -> { action: 'approve'|'reject'|'delete', id }
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { ensureReviewsAndAlertsTables } from '../../lib/reviews.js';
import { recordAuditEvent } from '../../lib/security.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureReviewsAndAlertsTables(env.DB);
  const url = new URL(request.url);
  const status = String(url.searchParams.get('status') || 'all').toLowerCase();
  const validStatus = ['pending', 'approved', 'rejected'].includes(status) ? status : 'all';

  try {
    const sql = validStatus === 'all'
      ? 'SELECT * FROM product_reviews ORDER BY created_at DESC LIMIT 250'
      : 'SELECT * FROM product_reviews WHERE status = ? ORDER BY created_at DESC LIMIT 250';
    const stmt = env.DB.prepare(sql);
    const res = validStatus === 'all' ? await stmt.all() : await stmt.bind(validStatus).all();
    const rows = res?.results || [];

    const countRes = await env.DB.prepare(
      'SELECT status, COUNT(*) AS cnt FROM product_reviews GROUP BY status'
    ).all().catch(() => null);
    const counts = { pending: 0, approved: 0, rejected: 0, total: 0 };
    for (const r of (countRes?.results || [])) {
      const k = r.status;
      if (k in counts) counts[k] = Number(r.cnt) || 0;
      counts.total += Number(r.cnt) || 0;
    }

    return jsonResponse({ ok: true, reviews: rows, counts });
  } catch (err) {
    return errorResponse(err && err.message ? err.message : 'Failed to load reviews', 500);
  }
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureReviewsAndAlertsTables(env.DB);
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid json', 400);
  }

  const action = String(body.action || '').trim().toLowerCase();
  const id = String(body.id || '').trim();
  if (!id || !['approve', 'reject', 'delete'].includes(action)) {
    return errorResponse('invalid action or id', 400);
  }

  try {
    if (action === 'delete') {
      await env.DB.prepare('DELETE FROM product_reviews WHERE id = ?').bind(id).run();
    } else {
      const nextStatus = action === 'approve' ? 'approved' : 'rejected';
      await env.DB.prepare('UPDATE product_reviews SET status = ? WHERE id = ?').bind(nextStatus, id).run();
    }
    await recordAuditEvent(env.DB, request, `review_${action}`, id);
    return jsonResponse({ ok: true, id, action });
  } catch (err) {
    return errorResponse(err && err.message ? err.message : 'Failed to update review', 500);
  }
}
