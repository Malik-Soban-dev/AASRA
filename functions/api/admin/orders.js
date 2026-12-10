/**
 * GET  /api/admin/orders           -> list orders (filter by status, q, limit, offset)
 * GET  /api/admin/orders?id=...    -> single order detail with items, payments, events
 * POST /api/admin/orders           -> non-fulfilment order actions: pack | note | cancel
 *   (ship / deliver / refund use POST /api/admin/fulfill)
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { sanitizeString } from '../../lib/validation.js';
import { releaseReservations, createOrderEvent } from '../../lib/stock.js';
import { sendEmail, wrapEmail, cancelledEmail } from '../../lib/email.js';
import { getEmailSettings } from '../../lib/email-settings.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const url = new URL(request.url);
  const id = sanitizeString(url.searchParams.get('id'), 64);

  if (id) {
    const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
    if (!order) {
      return errorResponse('order not found', 404, 'not_found');
    }
    let items = [];
    try {
      items = JSON.parse(order.items || '[]');
    } catch {}

    const [paymentsRes, eventsRes] = await Promise.all([
      env.DB.prepare('SELECT * FROM payments WHERE order_id = ? ORDER BY created_at DESC').bind(id).all(),
      env.DB.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY created_at DESC').bind(id).all(),
    ]);

    return jsonResponse({
      ok: true,
      order: {
        ...order,
        parsed_items: items,
      },
      payments: paymentsRes.results || [],
      events: eventsRes.results || [],
    });
  }

  const status = sanitizeString(url.searchParams.get('status'), 32);
  const q = sanitizeString(url.searchParams.get('q'), 80);
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
  const offset = Math.max(0, Number(url.searchParams.get('offset')) || 0);

  const conditions = [];
  const binds = [];

  if (status && status !== 'all') {
    conditions.push('status = ?');
    binds.push(status);
  }
  if (q) {
    const like = `%${q}%`;
    conditions.push('(id LIKE ? OR customer_name LIKE ? OR phone LIKE ? OR email LIKE ? OR city LIKE ? OR tracking_number LIKE ?)');
    binds.push(like, like, like, like, like, like);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await env.DB.prepare(
    `SELECT id, status, customer_name, phone, email, city, total, payment_type,
            coupon_code, courier, tracking_number, balance_token, created_at, updated_at
     FROM orders ${where}
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`
  )
    .bind(...binds, limit, offset)
    .all();

  return jsonResponse({
    ok: true,
    orders: rows.results || [],
    limit,
    offset,
  });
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

  const orderId = sanitizeString(body.order_id, 64);
  const action = sanitizeString(body.action, 32).toLowerCase();
  if (!orderId) return errorResponse('order_id is required', 400, 'missing_order_id');
  if (!['pack', 'note', 'cancel'].includes(action)) {
    return errorResponse('action must be pack, note, or cancel', 400, 'invalid_action');
  }

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return errorResponse('order not found', 404, 'not_found');

  const now = new Date().toISOString();

  if (action === 'pack') {
    if (order.status !== 'paid') {
      return errorResponse(`cannot pack order from status '${order.status}'`, 409, 'invalid_transition');
    }
    await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
      .bind('packed', now, orderId)
      .run();
    await createOrderEvent(env.DB, orderId, 'packed', { by: 'admin' });
    return jsonResponse({ ok: true, order_id: orderId, status: 'packed' });
  }

  if (action === 'note') {
    const note = sanitizeString(body.note, 500);
    if (!note) return errorResponse('note is required', 400, 'missing_note');
    await createOrderEvent(env.DB, orderId, 'admin_note', { note });
    return jsonResponse({ ok: true, order_id: orderId, status: order.status });
  }

  // action === 'cancel' (only pending-payment orders without settlement)
  if (!['pending-payment', 'pending-deposit'].includes(order.status)) {
    return errorResponse(
      `cannot cancel order in status '${order.status}' (refund paid orders instead)`,
      409,
      'invalid_transition'
    );
  }

  const activeRes = await env.DB.prepare(
    "SELECT id FROM reservations WHERE order_id = ? AND status = 'active'"
  )
    .bind(orderId)
    .all();
  const resIds = (activeRes.results || []).map((r) => r.id);
  if (resIds.length > 0) {
    await releaseReservations(env.DB, resIds);
  }

  const reason = sanitizeString(body.reason, 200) || 'Cancelled by store admin';
  await env.DB.prepare('UPDATE orders SET status = ?, updated_at = ? WHERE id = ?')
    .bind('cancelled', now, orderId)
    .run();
  await createOrderEvent(env.DB, orderId, 'cancelled', { reason, by: 'admin', released: resIds.length });

  let emailSent = false;
  if (body.notify_customer === true && order.email) {
    try {
      const emailSettings = await getEmailSettings(env.DB);
      const tpl = cancelledEmail({ order, reason, env });
      const wrapped = wrapEmail(env, {
        subject: tpl.subject,
        title: tpl.subject,
        body: tpl.html,
        intro: tpl.intro,
        outro: tpl.outro,
        settings: emailSettings,
      });
      const r = await sendEmail(env, { to: order.email, subject: wrapped.subject, html: wrapped.html, eventKey: 'customer_cancelled', settings: emailSettings, idempotencyKey: `order:${orderId}:admin_cancelled` });
      emailSent = Boolean(r && r.ok);
    } catch {}
  }

  return jsonResponse({
    ok: true,
    order_id: orderId,
    status: 'cancelled',
    released_reservations: resIds.length,
    email_sent: emailSent,
  });
}
