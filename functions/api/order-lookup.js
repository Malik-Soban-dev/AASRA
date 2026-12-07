import { reconcileOrderPayments } from '../lib/reconcile.js';

/**
 * POST /api/order-lookup  body: { "order_id": "...", "phone": "..." }
 *
 * Order status lookup (no customer account required).
 * Requires order ID + phone (both must match). Returns status and balance due.
 * The phone number is sent in the POST body, not the URL, so it does not end
 * up in request logs. CSRF-protected like the other POST endpoints.
 * Rate-limited; no exposure of other customers' data.
 */

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

export async function onRequestPost(context) {
  const { env } = context;

  let body;
  try {
    body = await context.request.json();
  } catch {
    return errorResponse('invalid_json', 400, 'invalid_json');
  }

  const orderId = typeof body?.order_id === 'string' ? body.order_id.trim() : '';
  const phone = typeof body?.phone === 'string' ? body.phone.trim() : '';

  if (!orderId || !phone) {
    return errorResponse('order_id and phone are required', 400, 'missing_fields');
  }

  // Normalize phone server-side
  let normalized = phone.replace(/\s|-|\(|\)|\./g, '');
  if (normalized.startsWith('+92')) normalized = '0' + normalized.slice(3);
  else if (normalized.startsWith('92') && normalized.length === 12) normalized = '0' + normalized.slice(2);

  let order = await context.env.DB.prepare(
    'SELECT * FROM orders WHERE id = ? AND phone = ?'
  ).bind(orderId, normalized).first();

  if (!order) {
    // Do not reveal whether order_id exists but phone mismatched
    return errorResponse('order_not_found', 404, 'order_not_found');
  }

  // Paid at Safepay but the webhook has not arrived yet? Ask Safepay now, so the
  // customer sees PAID without waiting. Runs only after the phone matched.
  if (order.status === 'pending-payment') {
    try {
      const outcomes = await reconcileOrderPayments(env, env.DB, order.id);
      if (outcomes.some((o) => o.status === 'settled')) {
        order = (await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(order.id).first()) || order;
      }
    } catch (e) {
      console.warn('[LOOKUP] reconcile failed', order.id, e.message);
    }
  }

  // Build safe response (no full address/phone logging concerns — this is the customer's own lookup)
  const balanceDue = order.balance_status === 'unpaid' ? order.balance_amount : 0;
  const canPayBalance =
    order.payment_type === 'deposit' &&
    order.deposit_status === 'paid' &&
    order.balance_status === 'unpaid' &&
    order.status !== 'cancelled' &&
    order.status !== 'refunded';
  // What the customer can pay right now from the lookup page (see pay-order.js).
  const canPayFull = order.payment_type === 'full' && order.status === 'pending-payment';
  const amountDue = canPayFull ? Number(order.total) : canPayBalance ? Number(order.balance_amount) : 0;

  return jsonResponse({
    ok: true,
    order_id: order.id,
    status: order.status,
    payment_type: order.payment_type,
    total: order.total,
    deposit_amount: order.deposit_amount,
    balance_amount: order.balance_amount,
    balance_due: balanceDue,
    deposit_status: order.deposit_status,
    balance_status: order.balance_status,
    balance_due_at: order.balance_due_at,
    can_pay_balance: canPayBalance,
    can_pay: canPayFull || canPayBalance,
    amount_due: amountDue,
    courier: order.courier,
    tracking_number: order.tracking_number,
    invoice_url: ['paid', 'packed', 'shipped', 'delivered'].includes(order.status) && order.balance_token
      ? `/api/invoice?order_id=${encodeURIComponent(order.id)}&token=${encodeURIComponent(order.balance_token)}`
      : null,
    created_at: order.created_at,
  });
}
