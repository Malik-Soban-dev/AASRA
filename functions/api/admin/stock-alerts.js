/**
 * Admin Restock Waitlist ("Notify Me") API:
 *   GET  /api/admin/stock-alerts
 *   POST /api/admin/stock-alerts -> { action: 'notify_sku'|'mark_notified'|'delete', sku?, id? }
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { ensureReviewsAndAlertsTables } from '../../lib/reviews.js';
import { sendEmail, wrapEmail, escapeHtml } from '../../lib/email.js';
import { getEmailSettings } from '../../lib/email-settings.js';
import { getWhatsAppSettings, sendWhatsAppNotification } from '../../lib/whatsapp.js';
import { recordAuditEvent } from '../../lib/security.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureReviewsAndAlertsTables(env.DB);
  try {
    const res = await env.DB.prepare(
      'SELECT * FROM stock_alerts ORDER BY CASE WHEN status = \'waiting\' THEN 0 ELSE 1 END, created_at DESC LIMIT 300'
    ).all();
    const alerts = res?.results || [];
    const summaryMap = new Map();
    let waitingCount = 0;
    let notifiedCount = 0;
    for (const a of alerts) {
      if (a.status === 'waiting') {
        waitingCount += 1;
        const cur = summaryMap.get(a.sku) || {
          sku: a.sku,
          product_slug: a.product_slug,
          product_name: a.product_name || a.product_slug,
          color: a.color,
          size: a.size,
          waiting: 0,
        };
        cur.waiting += 1;
        summaryMap.set(a.sku, cur);
      } else {
        notifiedCount += 1;
      }
    }
    return jsonResponse({
      ok: true,
      alerts,
      by_sku: [...summaryMap.values()].sort((a, b) => b.waiting - a.waiting),
      counts: { waiting: waitingCount, notified: notifiedCount, total: alerts.length },
    });
  } catch (err) {
    return errorResponse(err && err.message ? err.message : 'Failed to load stock alerts', 500);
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
  if (action === 'delete') {
    const id = String(body.id || '').trim();
    if (!id) return errorResponse('missing id', 400);
    await env.DB.prepare('DELETE FROM stock_alerts WHERE id = ?').bind(id).run();
    return jsonResponse({ ok: true, id, action });
  }

  if (action === 'mark_notified') {
    const id = String(body.id || '').trim();
    if (!id) return errorResponse('missing id', 400);
    await env.DB.prepare(
      "UPDATE stock_alerts SET status = 'notified', notified_at = datetime('now') WHERE id = ?"
    ).bind(id).run();
    return jsonResponse({ ok: true, id, action });
  }

  if (action === 'notify_sku') {
    const sku = String(body.sku || '').trim();
    if (!sku) return errorResponse('missing sku', 400);
    const res = await env.DB.prepare(
      "SELECT * FROM stock_alerts WHERE sku = ? AND status = 'waiting'"
    ).bind(sku).all();
    const waitingRows = res?.results || [];
    if (!waitingRows.length) {
      return jsonResponse({ ok: true, sent: 0, failed: 0, message: 'No waiting customers for this SKU.' });
    }

    const baseUrl = (env.PUBLIC_BASE_URL || 'https://aasra.shop').replace(/\/+$/, '');
    const [emailSettings, waSettings] = await Promise.all([
      getEmailSettings(env.DB),
      getWhatsAppSettings(env.DB),
    ]);
    let sent = 0;
    let waSent = 0;
    let failed = 0;
    for (const row of waitingRows) {
      const pName = row.product_name || row.product_slug || 'AASRA piece';
      const variantLabel = [row.color, row.size].filter(Boolean).join(' · ');
      const itemUrl = `${baseUrl}/product/${encodeURIComponent(row.product_slug)}`;
      const subject = `Back in stock: ${pName}${variantLabel ? ` (${variantLabel})` : ''} — AASRA`;
      const wrapped = wrapEmail(env, {
        subject,
        title: `${pName} is back in stock`,
        intro: `Good news — the piece you asked us to watch (${variantLabel || row.sku}) has just been restocked in limited numbers.`,
        body: `<p style="margin:0 0 12px;">Because AASRA pieces are made in small batches, availability can move quickly.</p><p style="margin:0;"><strong>Piece:</strong> ${escapeHtml(pName)}<br/>${variantLabel ? `<strong>Option:</strong> ${escapeHtml(variantLabel)}<br/>` : ''}<strong>SKU:</strong> ${escapeHtml(row.sku)}</p>`,
        btnText: 'Shop now',
        btnUrl: itemUrl,
        outro: 'Prepaid online only across Pakistan via TCS · 7-day returns.',
        settings: emailSettings,
      });
      const mailRes = await sendEmail(env, {
        to: row.contact_email,
        subject: wrapped.subject,
        html: wrapped.html,
        text: `${pName} (${variantLabel || row.sku}) is back in stock at ${itemUrl}`,
        eventKey: 'customer_stock_alert',
        settings: emailSettings,
        idempotencyKey: `stock_alert:${row.sku}:${row.id}`,
      });
      let waOk = false;
      if (row.contact_phone) {
        const waRes = await sendWhatsAppNotification(env, {
          to: row.contact_phone,
          eventKey: 'customer_stock_alert',
          data: {
            product_name: variantLabel ? `${pName} (${variantLabel})` : pName,
            product_url: `/product/${encodeURIComponent(row.product_slug)}`,
          },
          settings: waSettings,
          idempotencyKey: `stock_alert:${row.sku}:${row.id}`,
        }).catch(() => ({ ok: false }));
        waOk = Boolean(waRes && waRes.ok && !waRes.skipped);
        if (waOk) waSent += 1;
      }
      if ((mailRes && mailRes.ok) || waOk) {
        if (mailRes && mailRes.ok) sent += 1;
        await env.DB.prepare(
          "UPDATE stock_alerts SET status = 'notified', notified_at = datetime('now') WHERE id = ?"
        ).bind(row.id).run();
      } else {
        failed += 1;
      }
    }

    await recordAuditEvent(env.DB, request, 'stock_alert_notify', `${sku}: email=${sent}, wa=${waSent}, failed=${failed}`);
    return jsonResponse({
      ok: true,
      sku,
      sent,
      whatsapp_sent: waSent,
      failed,
      total: waitingRows.length,
      message: (sent > 0 || waSent > 0)
        ? `Sent ${sent} email(s) and ${waSent} WhatsApp alert(s)${failed ? ` (${failed} failed)` : ''}.`
        : 'Email/WhatsApp provider not configured or send failed.',
    });
  }

  return errorResponse('unsupported action', 400);
}
