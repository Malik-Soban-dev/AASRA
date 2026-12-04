/**
 * POST /api/admin/fulfill
 *
 * Owner-only bearer-authenticated fulfilment and refund transition endpoint.
 * Transitions an order in D1, records an audit row in order_events, and sends
 * the matching transactional customer email (shipped, delivered, or refunded).
 *
 * Auth: Authorization: Bearer <ADMIN_API_KEY> (fails closed if unset).
 * Body:
 *   { order_id, action: 'ship' | 'deliver' | 'refund',
 *     courier?, tracking_number?, amount?, reason? }
 */

import { sanitizeString } from '../../lib/validation.js';
import { createOrderEvent } from '../../lib/stock.js';
import {
  sendEmail,
  wrapEmail,
  shippedEmail,
  deliveredEmail,
  refundedEmail,
} from '../../lib/email.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

function timingSafeEqual(a, b) {
  const bufA = new TextEncoder().encode(String(a));
  const bufB = new TextEncoder().encode(String(b));
  const len = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < len; i++) {
    diff |= (bufA[i] || 0) ^ (bufB[i] || 0);
  }
  return diff === 0;
}

const ACTIONS = {
  ship: {
    allowedFrom: ['paid', 'packed'],
    nextStatus: 'shipped',
  },
  deliver: {
    allowedFrom: ['shipped'],
    nextStatus: 'delivered',
  },
  refund: {
    allowedFrom: ['paid', 'paid-stock-short', 'packed', 'shipped', 'delivered'],
    nextStatus: 'refunded',
  },
};

export async function onRequestPost(context) {
  const { request, env } = context;

  const adminKey = env && env.ADMIN_API_KEY ? String(env.ADMIN_API_KEY).trim() : '';
  if (!adminKey) {
    return errorResponse('admin_not_configured', 503, 'admin_not_configured');
  }

  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const provided = match ? match[1].trim() : '';
  if (!provided || !timingSafeEqual(provided, adminKey)) {
    return errorResponse('unauthorized', 401, 'unauthorized');
  }

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const orderId = sanitizeString(body.order_id, 64);
  const action = sanitizeString(body.action, 32).toLowerCase();
  const rule = ACTIONS[action];

  if (!orderId) {
    return errorResponse('order_id is required', 400, 'missing_order_id');
  }
  if (!rule) {
    return errorResponse('action must be ship, deliver, or refund', 400, 'invalid_action');
  }

  const order = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(orderId).first();
  if (!order) {
    return errorResponse('order not found', 404, 'not_found');
  }

  if (!rule.allowedFrom.includes(order.status)) {
    return errorResponse(
      `cannot ${action} order from status '${order.status}'`,
      409,
      'invalid_transition'
    );
  }

  const now = new Date().toISOString();
  let emailTpl;
  let eventDetails = { from: order.status, to: rule.nextStatus };
  let updatedOrder = { ...order, status: rule.nextStatus, updated_at: now };

  if (action === 'ship') {
    const tracking = sanitizeString(body.tracking_number, 120);
    if (!tracking) {
      return errorResponse('tracking_number is required for ship action', 400, 'missing_tracking');
    }
    const courier = sanitizeString(body.courier, 80) || order.courier || 'TCS';
    await env.DB.prepare(
      'UPDATE orders SET status = ?, courier = ?, tracking_number = ?, updated_at = ? WHERE id = ?'
    ).bind('shipped', courier, tracking, now, orderId).run();
    updatedOrder.courier = courier;
    updatedOrder.tracking_number = tracking;
    eventDetails = { ...eventDetails, courier, tracking_number: tracking };
    emailTpl = shippedEmail({ order: updatedOrder, tracking, env });
  } else if (action === 'deliver') {
    await env.DB.prepare(
      'UPDATE orders SET status = ?, updated_at = ? WHERE id = ?'
    ).bind('delivered', now, orderId).run();
    emailTpl = deliveredEmail({ order: updatedOrder, env });
  } else {
    const rawAmount = body.amount !== undefined && body.amount !== null ? Number(body.amount) : Number(order.total);
    if (!Number.isInteger(rawAmount) || rawAmount <= 0 || rawAmount > Number(order.total)) {
      return errorResponse('refund amount must be a positive integer <= order total', 400, 'invalid_amount');
    }
    const reason = sanitizeString(body.reason, 200);
    await env.DB.prepare(
      'UPDATE orders SET status = ?, updated_at = ? WHERE id = ?'
    ).bind('refunded', now, orderId).run();
    eventDetails = { ...eventDetails, amount: rawAmount, reason };
    emailTpl = refundedEmail({ order: updatedOrder, amount: rawAmount, reason, env });
  }

  await createOrderEvent(env.DB, orderId, action, eventDetails);

  let emailSent = false;
  if (order.email && emailTpl) {
    try {
      const wrapped = wrapEmail(env, {
        subject: emailTpl.subject,
        title: emailTpl.subject,
        body: emailTpl.html,
        intro: emailTpl.intro,
        outro: emailTpl.outro,
      });
      const res = await sendEmail(env, {
        to: order.email,
        subject: wrapped.subject,
        html: wrapped.html,
      });
      emailSent = Boolean(res && res.ok);
      if (!emailSent) {
        await createOrderEvent(env.DB, orderId, 'email_failed', {
          action,
          error: (res && res.error) || 'send_failed',
        });
      }
    } catch (err) {
      await createOrderEvent(env.DB, orderId, 'email_failed', {
        action,
        error: err && err.message ? err.message : 'send_exception',
      });
    }
  }

  return jsonResponse({
    ok: true,
    order_id: orderId,
    status: rule.nextStatus,
    courier: updatedOrder.courier || null,
    tracking_number: updatedOrder.tracking_number || null,
    email_sent: emailSent,
  });
}
