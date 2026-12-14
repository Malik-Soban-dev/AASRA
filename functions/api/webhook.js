/**
 * POST /api/webhook
 *
 * Payment webhook from the gateway (Safepay primary).
 *
 * Rules (per brief section 5):
 *  - Verify signature on the RAW request body (X-SFPY-SIGNATURE).
 *  - Match tracker_token + amount to a pending payment.
 *  - Idempotent: ignore duplicate webhooks (raw_event_id).
 *  - The browser redirect is informational only; the webhook is the source of truth.
 *  - Mark payment paid, update order state, confirm stock reservation, email customer.
 *  - Ignore unknown events, log failures.
 *
 * Event names accepted (Safepay endpoint configurations differ):
 *  payment.succeeded | payment.paid | payment:created
 * Amounts may be reported in rupees or paisa; both are accepted and must match
 * exactly one interpretation of the pending payment amount.
 */

import { verifyWebhookSignature, confirmPaidWithSafepay } from '../lib/gateway.js';
import { reserveStock, linkReservationsToOrder } from '../lib/stock.js';
import {
  sendEmail,
  paymentPaidEmail,
  wrapEmail,
  cancelledEmail,
  adminNewOrderEmail,
  adminCancelledOrderEmail,
  getAdminAlertRecipients,
} from '../lib/email.js';
import { getEmailSettings } from '../lib/email-settings.js';
import { getWhatsAppSettings, sendWhatsAppNotification, parseAdminPhones } from '../lib/whatsapp.js';
import { markAbandonedCartRecovered } from '../lib/recovery.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function nowIso() {
  return new Date().toISOString();
}

function amountMatches(paymentAmount, reported) {
  const pending = Number(paymentAmount);
  const seen = Number(reported);
  return seen === pending || seen === pending * 100; // rupees or paisa
}

/**
 * Transition order state based on payment kind and current status.
 * Returns { newStatus, eventType, depositStatus, balanceStatus }.
 */
function transitionOrder(order, kind) {
  const depositStatus = order.deposit_status;
  const balanceStatus = order.balance_status;

  if (kind === 'full') {
    return {
      newStatus: 'paid',
      eventType: 'payment_paid_full',
      depositStatus: 'paid',
      balanceStatus: 'paid',
    };
  }

  if (kind === 'deposit') {
    if (order.payment_type !== 'deposit') {
      throw new Error('deposit payment on non-deposit order');
    }
    if (depositStatus === 'paid') {
      throw new Error('deposit already paid');
    }
    return {
      newStatus: 'deposit-paid',
      eventType: 'payment_paid_deposit',
      depositStatus: 'paid',
      balanceStatus: 'unpaid', // balance still pending
    };
  }

  if (kind === 'balance') {
    if (order.payment_type !== 'deposit') {
      throw new Error('balance payment on non-deposit order');
    }
    if (depositStatus !== 'paid') {
      throw new Error('balance paid before deposit');
    }
    if (balanceStatus === 'paid') {
      throw new Error('balance already paid');
    }
    return {
      newStatus: 'paid',
      eventType: 'payment_paid_balance',
      depositStatus: 'paid',
      balanceStatus: 'paid',
    };
  }

  throw new Error(`unknown payment kind: ${kind}`);
}

/**
 * Shared, idempotent payment settlement — used by the webhook AND by the
 * HMAC-signed server-to-server payment return (/api/safepay-return).
 * Every caller must have authenticated the payload before invoking this.
 *
 * @returns {{status: number, body: object}}
 */
/**
 * Only Safepay's "payment succeeded" event for a finished tracker may settle an
 * order (KNOWN_ISSUES #2). Names follow Safepay's SDK: payment.succeeded and TRACKER_ENDED.
 */
export function isSettlementEvent(eventType, state) {
  return String(eventType) === 'payment.succeeded' && String(state) === 'TRACKER_ENDED';
}

/**
 * Late payment (KNOWN_ISSUES #4). If the order's stock hold has lapsed, reserve
 * the same items again. Returns null when the order is covered, or { reason }
 * when the stock is gone, so the order must be refunded.
 */
async function restoreLapsedStock(db, orderId) {
  const rows = await db.prepare('SELECT sku, qty, status FROM reservations WHERE order_id = ?').bind(orderId).all();
  const lapsed = (rows.results || []).filter((r) => r.status === 'released');
  if (lapsed.length === 0) return null;
  try {
    const reserved = await reserveStock(db, lapsed.map((r) => ({ sku: r.sku, qty: r.qty })));
    await linkReservationsToOrder(db, reserved.reservations.map((r) => r.id), orderId);
    return null;
  } catch (e) {
    // Only genuine stock shortfalls should cancel a paid order for refund;
    // unexpected DB/catalog errors must fail the attempt so it can retry safely.
    if (e && typeof e.message === 'string' && e.message.startsWith('insufficient_stock:')) {
      return { reason: e.message };
    }
    throw e;
  }
}

export async function processPayment(env, db, { eventId, trackerToken, orderId, amount, kind }) {
  const idempotencyId = eventId || `sf-return-${trackerToken}`;

  // Idempotency: already processed?
  const existing = await db
    .prepare('SELECT id FROM payments WHERE raw_event_id = ?')
    .bind(idempotencyId)
    .first();
  if (existing) return { status: 200, body: { ok: true, duplicate: true } };

  // Match to pending payment by tracker token (the trusted mapping).
  const payment = await db
    .prepare('SELECT * FROM payments WHERE tracker_token = ? AND status = ?')
    .bind(trackerToken, 'pending')
    .first();

  if (!payment) {
    const alreadyPaid = await db
      .prepare('SELECT id FROM payments WHERE tracker_token = ? AND status = ?')
      .bind(trackerToken, 'paid')
      .first();
    if (alreadyPaid) return { status: 200, body: { ok: true, duplicate: true } };
    return { status: 404, body: { ok: false, error: 'no_pending_payment' } };
  }

  // Match every settlement field against our pending payment record.
  if (orderId && payment.order_id !== orderId) return { status: 400, body: { ok: false, error: 'order_mismatch' } };
  if (amount != null && !amountMatches(payment.amount, amount)) {
    return { status: 400, body: { ok: false, error: 'amount_mismatch' } };
  }
  if (kind && kind !== payment.kind) return { status: 400, body: { ok: false, error: 'payment_kind_mismatch' } };

  // Fetch the order using the trusted payment record, not gateway text.
  const order = await db.prepare('SELECT * FROM orders WHERE id = ?').bind(payment.order_id).first();
  if (!order) return { status: 404, body: { ok: false, error: 'order_not_found' } };

  // Money safety: a second full payment for an order that is already paid is
  // recorded as a duplicate and flagged for refund. It is not settled again and
  // the customer is not emailed twice.
  if (payment.kind === 'full' && ['paid', 'paid-stock-short'].includes(order.status)) {
    const dupNow = nowIso();
    await db
      .prepare('UPDATE payments SET status = ?, raw_event_id = ?, updated_at = ? WHERE id = ?')
      .bind('duplicate', idempotencyId, dupNow, payment.id).run();
    await createOrderEvent(db, payment.order_id, 'duplicate_payment', {
      amount: payment.amount,
      tracker: trackerToken,
      action: 'refund_required',
    });
    return { status: 200, body: { ok: true, duplicate_payment: true, order_id: payment.order_id } };
  }

  let transition;
  try {
    transition = transitionOrder(order, payment.kind);
  } catch (e) {
    return { status: 400, body: { ok: false, error: e.message } };
  }

  const now = nowIso();

  // Late payment: restore lapsed stock first (KNOWN_ISSUES #4).
  const stockShort = payment.kind === 'full' ? await restoreLapsedStock(db, payment.order_id) : null;

  // Update payment record (mark paid, record idempotency id)
  await db
    .prepare('UPDATE payments SET status = ?, raw_event_id = ?, updated_at = ? WHERE id = ?')
    .bind('paid', idempotencyId, now, payment.id).run();

  // Update order state
  await db
    .prepare(
      `UPDATE orders SET
         status = ?, deposit_status = ?, balance_status = ?, updated_at = ?
       WHERE id = ?`
    )
    .bind(stockShort ? 'paid-stock-short' : transition.newStatus, transition.depositStatus, transition.balanceStatus, now, payment.order_id).run();

  // Confirm stock reservations (active → confirmed)
  await db
    .prepare("UPDATE reservations SET status = 'confirmed' WHERE order_id = ? AND status = 'active'")
    .bind(payment.order_id).run();

  // Log events
  await createOrderEvent(db, payment.order_id, stockShort ? 'stock_short_after_payment' : transition.eventType, {
    kind: payment.kind,
    amount: payment.amount,
    tracker: trackerToken,
    new_status: transition.newStatus,
  });

  // Stock could not be restored: the money is recorded, but the order must be refunded.
  // The customer is told, and no receipt or shipping email is sent (KNOWN_ISSUES #4).
  const emailSettings = await getEmailSettings(db);
  if (stockShort) {
    await createOrderEvent(db, payment.order_id, 'refund_required', {
      reason: stockShort.reason,
      amount: payment.amount,
      tracker: trackerToken,
    });
    try {
      const tpl = cancelledEmail({
        order,
        reason: 'We received your payment, but the items were no longer available. A full refund will be issued.',
        env,
      });
      const mail = wrapEmail(env, { subject: tpl.subject, title: 'Order cancelled', body: tpl.html, intro: tpl.intro, outro: tpl.outro, settings: emailSettings });
      await sendEmail(env, { to: order.email, subject: mail.subject, html: mail.html, text: mail.text, eventKey: 'customer_cancelled', settings: emailSettings, idempotencyKey: `order:${order.id}:stock_short:customer` });
      for (const adminTo of getAdminAlertRecipients(env, emailSettings)) {
        const atpl = adminCancelledOrderEmail({ order, reason: stockShort.reason || 'Stock short after payment', env });
        const amail = wrapEmail(env, { subject: atpl.subject, title: atpl.title, body: atpl.html, intro: atpl.intro, outro: atpl.outro, btnText: atpl.btnText, btnUrl: atpl.btnUrl, settings: emailSettings });
        await sendEmail(env, { to: adminTo, subject: amail.subject, html: amail.html, text: amail.text, eventKey: 'admin_cancelled_order', settings: emailSettings, idempotencyKey: `order:${order.id}:stock_short:admin:${adminTo.toLowerCase()}` });
      }
      if (order.phone) {
        const waSettings = await getWhatsAppSettings(db);
        await sendWhatsAppNotification(env, {
          to: order.phone,
          eventKey: 'customer_cancelled',
          data: { order, reason: 'We received your payment, but the items were no longer available. A full refund will be issued.' },
          settings: waSettings,
          idempotencyKey: `order:${order.id}:stock_short:customer`,
        });
      }
    } catch (e) {
      console.warn('[WEBHOOK] stock-short email/whatsapp failed', payment.order_id, e.message);
    }
    return { status: 200, body: { ok: true, stock_short: true, order_id: payment.order_id } };
  }

  // Coupon used: count it now that the order is paid, and only while the limit allows (KNOWN_ISSUES #15).
  if (payment.kind === 'full' && order.coupon_code) {
    const couponUpdate = await db
      .prepare('UPDATE coupons SET used_count = used_count + 1 WHERE code = ? AND (usage_limit IS NULL OR used_count < usage_limit)')
      .bind(order.coupon_code)
      .run();
    if (!(couponUpdate && couponUpdate.meta && couponUpdate.meta.changes)) {
      await createOrderEvent(db, payment.order_id, 'coupon_limit_reached', { code: order.coupon_code });
    }
  }

  // Email customer + admin notification
  try {
    const tpl = paymentPaidEmail({
      order,
      kind: payment.kind,
      amount: payment.amount,
      env,
      trackerToken,
      paidAt: new Date().toISOString(),
    });
    const mail = wrapEmail(env, {
      subject: tpl.subject,
      title: tpl.title || 'Payment confirmation',
      body: tpl.html,
      intro: tpl.intro,
      outro: tpl.outro,
      btnText: tpl.btnText,
      btnUrl: tpl.btnUrl,
      settings: emailSettings,
    });
    await sendEmail(env, { to: order.email, subject: mail.subject, html: mail.html, text: mail.text, eventKey: 'customer_order_paid', settings: emailSettings, idempotencyKey: `order:${order.id}:paid:${payment.kind}:${payment.id || trackerToken}` });

    for (const adminTo of getAdminAlertRecipients(env, emailSettings)) {
      const atpl = adminNewOrderEmail({ order, env });
      const amail = wrapEmail(env, {
        subject: atpl.subject,
        title: atpl.title,
        body: atpl.html,
        intro: atpl.intro,
        outro: atpl.outro,
        btnText: atpl.btnText,
        btnUrl: atpl.btnUrl,
        settings: emailSettings,
      });
      await sendEmail(env, { to: adminTo, subject: amail.subject, html: amail.html, text: amail.text, eventKey: 'admin_new_order', settings: emailSettings, idempotencyKey: `order:${order.id}:admin_new_order:${adminTo.toLowerCase()}` });
    }

    const waSettings = await getWhatsAppSettings(db);
    if (order.phone) {
      await sendWhatsAppNotification(env, {
        to: order.phone,
        eventKey: 'customer_order_paid',
        data: { order, amount: payment.amount },
        settings: waSettings,
        idempotencyKey: `order:${order.id}:paid:${payment.kind}:${payment.id || trackerToken}`,
      });
    }
    for (const adminPhone of parseAdminPhones(waSettings?.admin_phones || '')) {
      await sendWhatsAppNotification(env, {
        to: adminPhone,
        eventKey: 'admin_new_order',
        data: { order, amount: payment.amount },
        settings: waSettings,
        idempotencyKey: `order:${order.id}:admin_new_order:${adminPhone}`,
      });
    }
    await markAbandonedCartRecovered(db, { email: order.email, phone: order.phone, orderId: order.id, targetStatus: 'recovered' });
  } catch (e) {
    // Email/WhatsApp failure must not fail settlement; log and continue.
    console.warn('[WEBHOOK] notification failed', payment.order_id, e.message);
    await createOrderEvent(db, payment.order_id, 'email_failed', { kind: payment.kind, error: e.message });
  }

  // If paid in full, could trigger packing workflow here (out of scope v1)
  if (transition.newStatus === 'paid') {
    await createOrderEvent(db, payment.order_id, 'order_paid_in_full', {});
  }

  return { status: 200, body: { ok: true, order_id: payment.order_id, status: transition.newStatus } };
}

export async function onRequestPost(context) {
  const { request, env } = context;

  // 1. Read RAW body (signature is over the raw body, not parsed JSON)
  let rawBody;
  try {
    rawBody = await request.text();
  } catch (e) {
    return jsonResponse({ ok: false, error: 'unreadable_body' }, 400);
  }

  // 2. Verify signature
  const signature = request.headers.get('X-SFPY-SIGNATURE') || request.headers.get('x-sfpy-signature');
  if (!(await verifyWebhookSignature(env, rawBody, signature))) {
    return jsonResponse({ ok: false, error: 'invalid_signature' }, 401);
  }

  // 3. Parse payload
  let payload;
  try {
    payload = JSON.parse(rawBody);
  } catch (e) {
    return jsonResponse({ ok: false, error: 'invalid_json' }, 400);
  }

  // 4. Extract webhook fields (names vary by Safepay endpoint configuration)
  // Safepay's documented envelope (safepay-python webhooks / README):
  //   { token: "evt_...", type: "payment.succeeded", data: { tracker: "track_...",
  //     state: "TRACKER_ENDED", amount: <lowest denomination>, currency, metadata: { order_id } } }
  const data = payload.data || payload.object || payload;
  const eventId = payload.token || payload.event_id || payload.id || data.event_id || null;
  const eventType = payload.type || payload.event || data.event || data.event_type || null;
  const trackerRaw = data.tracker_token || data.tracker || data.reference || null;
  const trackerToken =
    typeof trackerRaw === 'string' ? trackerRaw : (trackerRaw && trackerRaw.token) || data.token || null;
  const amount = data.amount == null ? null : Number(data.amount);
  const currency = data.currency || null;
  const state = data.state || null;
  const status = data.status || data.payment_status || state || null;
  const orderId =
    (data.metadata && data.metadata.order_id) || data.order_id || data.merchant_reference || data.order || null;
  const kind = data.payment_type || data.kind || null;

  console.log('[WEBHOOK] received', {
    type: eventType,
    event: eventId ? String(eventId).slice(0, 12) : null,
    state,
    hasTracker: !!trackerToken,
    hasOrder: !!orderId,
  });

  if (!eventId || !trackerToken || !orderId || !eventType || !status || amount === null || !Number.isFinite(amount) || !currency) {
    console.warn('[WEBHOOK] contract mismatch', { type: eventType, state, hasTracker: !!trackerToken, hasOrder: !!orderId, hasAmount: amount !== null, hasCurrency: !!currency });
    return jsonResponse({ ok: false, error: 'unverified_webhook_contract' }, 400);
  }
  if (!isSettlementEvent(eventType, state)) {
    return jsonResponse({ ok: true, ignored: true, reason: 'payment_not_successful' });
  }
  if (currency !== 'PKR') return jsonResponse({ ok: false, error: 'currency_mismatch' }, 400);

  // Verify with Safepay before settling (KNOWN_ISSUES #2). The webhook is a hint;
  // Safepay's own record decides, and the amount must match what it reports.
  const verified = await confirmPaidWithSafepay(env, String(trackerToken));
  if (verified.status === 'gateway_error') return jsonResponse({ ok: false, error: 'verification_unavailable' }, 502);
  if (verified.status !== 'settled') return jsonResponse({ ok: true, ignored: true, reason: 'not_settled_at_gateway' });
  if (!amountMatches(verified.amount, amount)) return jsonResponse({ ok: false, error: 'amount_mismatch' }, 400);

  const result = await processPayment(env, context.env.DB, {
    eventId,
    trackerToken: String(trackerToken),
    orderId: String(orderId),
    amount: verified.amount,
    kind,
  });
  return jsonResponse(result.body, result.status);
}

async function createOrderEvent(db, orderId, type, details = null) {
  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  try {
    await db
      .prepare('INSERT INTO order_events (id, order_id, type, details, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(id, orderId, type, details ? JSON.stringify(details) : null, new Date().toISOString()).run();
  } catch (e) {
    console.warn('[ORDER_EVENT] failed', type, e.message);
  }
}
