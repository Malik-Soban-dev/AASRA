/**
 * GET  /api/admin/orders           -> list orders (filter by status, q, limit, offset)
 * GET  /api/admin/orders?format=csv&preset=generic|tcs|leopards|postex -> Courier CSV Export
 * GET  /api/admin/orders?id=...    -> single order detail with items, payments, events
 * POST /api/admin/orders           -> non-fulfilment order actions: pack | note | cancel | trash | restore | delete | bulk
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
import {
  ensureOrderTrashColumns,
  deleteOrderCompletely,
  purgeExpiredOrderTrash,
} from '../../lib/trash.js';

function csvCell(v, neutralizeFormula = false) {
  let s = String(v ?? '');
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function summarizeOrderItems(itemsJson) {
  let arr = [];
  try {
    arr = JSON.parse(itemsJson || '[]');
  } catch {}
  if (!Array.isArray(arr) || !arr.length) return { summary: '', totalQty: 1 };
  let totalQty = 0;
  const parts = arr.map((it) => {
    const qty = Math.max(1, Number(it.qty || it.quantity || 1));
    totalQty += qty;
    const sku = it.sku ? ` (${it.sku})` : '';
    return `${qty}x ${it.name || it.sku || 'Item'}${sku}`;
  });
  return { summary: parts.join(' | '), totalQty };
}

function formatOrdersCsv(rows, preset = 'generic') {
  const cleanPreset = ['generic', 'tcs', 'leopards', 'postex'].includes(preset) ? preset : 'generic';
  const lines = [];

  if (cleanPreset === 'tcs') {
    lines.push('Consignee Name,Consignee Address,Consignee Contact,Consignee Email,Destination City,Pieces,Weight (kg),COD Amount,Order Reference,Product Details,Remarks');
    for (const o of rows) {
      const { summary, totalQty } = summarizeOrderItems(o.items);
      const codAmount = o.payment_type === 'cod' ? Number(o.total) || 0 : 0;
      const remarks = [
        o.payment_type === 'cod' ? 'COD' : 'Prepaid (Safepay)',
        o.notes || '',
      ].filter(Boolean).join(' — ');
      lines.push([
        csvCell(o.customer_name, true),
        csvCell(o.address, true),
        csvCell(o.phone, true),
        csvCell(o.email, true),
        csvCell(o.city, true),
        csvCell(totalQty),
        csvCell('0.5'),
        csvCell(codAmount),
        csvCell(o.id),
        csvCell(summary, true),
        csvCell(remarks, true),
      ].join(','));
    }
  } else if (cleanPreset === 'leopards') {
    lines.push('Booked Packet Weight (g),Booked Packet No. Pieces,Booked Packet Collect Amount,Booked Packet Order ID,Consignment Name,Consignment Phone,Consignment Email,Consignment Address,Destination City,Special Instructions');
    for (const o of rows) {
      const { summary, totalQty } = summarizeOrderItems(o.items);
      const codAmount = o.payment_type === 'cod' ? Number(o.total) || 0 : 0;
      const notes = [summary, o.payment_type === 'cod' ? 'COD' : 'Prepaid', o.notes || ''].filter(Boolean).join(' | ');
      lines.push([
        csvCell(500 * totalQty),
        csvCell(totalQty),
        csvCell(codAmount),
        csvCell(o.id),
        csvCell(o.customer_name, true),
        csvCell(o.phone, true),
        csvCell(o.email, true),
        csvCell(o.address, true),
        csvCell(o.city, true),
        csvCell(notes, true),
      ].join(','));
    }
  } else if (cleanPreset === 'postex') {
    lines.push('Order Reference Number,Order Amount,Order Detail,Customer Name,Customer Phone,Delivery Address,City Name,Invoice Division,Notes');
    for (const o of rows) {
      const { summary } = summarizeOrderItems(o.items);
      const codAmount = o.payment_type === 'cod' ? Number(o.total) || 0 : 0;
      lines.push([
        csvCell(o.id),
        csvCell(codAmount),
        csvCell(summary, true),
        csvCell(o.customer_name, true),
        csvCell(o.phone, true),
        csvCell(o.address, true),
        csvCell(o.city, true),
        csvCell('1'),
        csvCell([o.payment_type === 'cod' ? 'COD' : 'Prepaid', o.notes || ''].filter(Boolean).join(' — '), true),
      ].join(','));
    }
  } else {
    lines.push('Order ID,Status,Date,Customer Name,Phone,Email,City,Address,Items,Qty,Subtotal (PKR),Shipping (PKR),Discount (PKR),Total (PKR),Payment Type,Coupon,Courier,Tracking Number,Notes');
    for (const o of rows) {
      const { summary, totalQty } = summarizeOrderItems(o.items);
      lines.push([
        csvCell(o.id),
        csvCell(o.status),
        csvCell(o.created_at),
        csvCell(o.customer_name, true),
        csvCell(o.phone, true),
        csvCell(o.email, true),
        csvCell(o.city, true),
        csvCell(o.address, true),
        csvCell(summary, true),
        csvCell(totalQty),
        csvCell(o.subtotal ?? ''),
        csvCell(o.shipping_fee ?? ''),
        csvCell(o.discount ?? ''),
        csvCell(o.total ?? ''),
        csvCell(o.payment_type || 'full'),
        csvCell(o.coupon_code || '', true),
        csvCell(o.courier || '', true),
        csvCell(o.tracking_number || '', true),
        csvCell(o.notes || '', true),
      ].join(','));
    }
  }

  return { preset: cleanPreset, csv: lines.join('\n') + '\n' };
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureOrderTrashColumns(env.DB);
  await purgeExpiredOrderTrash(env.DB);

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
  const format = String(sanitizeString(url.searchParams.get('format'), 16) || '').toLowerCase();
  const preset = String(sanitizeString(url.searchParams.get('preset'), 24) || '').toLowerCase() || 'generic';
  const isCsv = format === 'csv';
  const limit = isCsv ? 1000 : Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
  const offset = isCsv ? 0 : Math.max(0, Number(url.searchParams.get('offset')) || 0);

  const conditions = [];
  const binds = [];

  if (status === 'trash') {
    conditions.push("status = 'trash'");
  } else if (status === 'dispatch') {
    conditions.push("status IN ('paid', 'packed')");
  } else if (status && status !== 'all') {
    conditions.push('status = ?');
    binds.push(status);
  } else {
    conditions.push("status != 'trash'");
  }
  if (q) {
    const like = `%${q}%`;
    conditions.push('(id LIKE ? OR customer_name LIKE ? OR phone LIKE ? OR email LIKE ? OR city LIKE ? OR tracking_number LIKE ?)');
    binds.push(like, like, like, like, like, like);
  }

  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  const selectCols = isCsv
    ? `id, status, customer_name, phone, email, city, address, notes, items,
       subtotal, shipping_fee, discount, total, payment_type,
       coupon_code, courier, tracking_number, created_at, updated_at`
    : `id, status, customer_name, phone, email, city, total, payment_type,
       coupon_code, courier, tracking_number, balance_token, trashed_at, pre_trash_status, created_at, updated_at`;

  const rows = await env.DB.prepare(
    `SELECT ${selectCols}
     FROM orders ${where}
     ORDER BY created_at DESC
     LIMIT ? OFFSET ?`
  )
    .bind(...binds, limit, offset)
    .all();

  if (isCsv) {
    const out = formatOrdersCsv(rows.results || [], preset);
    const stamp = new Date().toISOString().slice(0, 10);
    return new Response(out.csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="aasra-orders-${out.preset}-${stamp}.csv"`,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  let trashCount = 0;
  try {
    const tr = await env.DB.prepare("SELECT COUNT(*) AS cnt FROM orders WHERE status = 'trash'").first();
    trashCount = Number(tr?.cnt || 0);
  } catch {}

  return jsonResponse({
    ok: true,
    orders: rows.results || [],
    trash_count: trashCount,
    limit,
    offset,
  });
}

async function moveOrderToTrash(db, order, now) {
  if (!order || order.status === 'trash') return;
  try {
    const activeRes = await db.prepare(
      "SELECT id FROM reservations WHERE order_id = ? AND status = 'active'"
    ).bind(order.id).all();
    const resIds = (activeRes.results || []).map((r) => r.id);
    if (resIds.length > 0) await releaseReservations(db, resIds);
  } catch {}
  await db.prepare(
    "UPDATE orders SET status = 'trash', pre_trash_status = ?, trashed_at = ?, updated_at = ? WHERE id = ?"
  ).bind(order.status, now, now, order.id).run();
  await createOrderEvent(db, order.id, 'trashed', { previous_status: order.status });
}

async function restoreOrderFromTrash(db, order, now) {
  if (!order || order.status !== 'trash') return null;
  const restored = order.pre_trash_status && order.pre_trash_status !== 'trash'
    ? order.pre_trash_status
    : 'pending-payment';
  await db.prepare(
    'UPDATE orders SET status = ?, pre_trash_status = NULL, trashed_at = NULL, updated_at = ? WHERE id = ?'
  ).bind(restored, now, order.id).run();
  await createOrderEvent(db, order.id, 'restored', { status: restored });
  return restored;
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureOrderTrashColumns(env.DB);

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const orderId = sanitizeString(body.order_id, 64);
  const action = sanitizeString(body.action, 32).toLowerCase();
  if (!['pack', 'note', 'cancel', 'trash', 'restore', 'delete', 'bulk'].includes(action)) {
    return errorResponse('action must be pack, note, cancel, trash, restore, delete, or bulk', 400, 'invalid_action');
  }

  const now = new Date().toISOString();

  if (action === 'bulk') {
    const bulkAction = sanitizeString(body.bulk_action, 24).toLowerCase();
    const ids = Array.isArray(body.order_ids)
      ? [...new Set(body.order_ids.map((x) => sanitizeString(x, 64)).filter(Boolean))].slice(0, 100)
      : [];
    if (!['pack', 'trash', 'restore', 'delete'].includes(bulkAction)) {
      return errorResponse('bulk_action must be pack, trash, restore, or delete', 400, 'invalid_action');
    }
    if (!ids.length) return errorResponse('order_ids is required', 400, 'missing_order_ids');

    let affected = 0;
    let skipped = 0;
    for (const id of ids) {
      const ord = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(id).first();
      if (!ord) { skipped++; continue; }
      if (bulkAction === 'pack') {
        if (ord.status !== 'paid') { skipped++; continue; }
        await env.DB.prepare("UPDATE orders SET status = 'packed', updated_at = ? WHERE id = ?").bind(now, id).run();
        await createOrderEvent(env.DB, id, 'packed', { by: 'admin_bulk' });
        affected++;
      } else if (bulkAction === 'trash') {
        if (ord.status === 'trash') { skipped++; continue; }
        await moveOrderToTrash(env.DB, ord, now);
        affected++;
      } else if (bulkAction === 'restore') {
        if (ord.status !== 'trash') { skipped++; continue; }
        await restoreOrderFromTrash(env.DB, ord, now);
        affected++;
      } else if (bulkAction === 'delete') {
        if (ord.status !== 'trash') { skipped++; continue; }
        await deleteOrderCompletely(env.DB, id);
        affected++;
      }
    }
    return jsonResponse({ ok: true, bulk_action: bulkAction, affected, skipped });
  }

  if (!orderId) return errorResponse('order_id is required', 400, 'missing_order_id');

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) return errorResponse('order not found', 404, 'not_found');

  if (action === 'trash') {
    if (order.status === 'trash') return jsonResponse({ ok: true, order_id: orderId, status: 'trash' });
    await moveOrderToTrash(env.DB, order, now);
    return jsonResponse({ ok: true, order_id: orderId, status: 'trash', retention_days: 90 });
  }

  if (action === 'restore') {
    if (order.status !== 'trash') {
      return errorResponse('order is not in trash', 409, 'invalid_transition');
    }
    const restoredStatus = await restoreOrderFromTrash(env.DB, order, now);
    return jsonResponse({ ok: true, order_id: orderId, status: restoredStatus });
  }

  if (action === 'delete') {
    if (order.status !== 'trash') {
      return errorResponse('move order to Trash before permanently deleting it', 409, 'trash_first');
    }
    await deleteOrderCompletely(env.DB, orderId);
    return jsonResponse({ ok: true, deleted: orderId });
  }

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
