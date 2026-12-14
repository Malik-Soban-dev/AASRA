/**
 * Admin WhatsApp Notification Control Center & Recovery API:
 *   GET  /api/admin/whatsapp  -> settings (token masked), notification metadata, provider status, logs & recovery queue
 *   POST /api/admin/whatsapp  -> action: 'save' | 'preview' | 'send_test' | 'run_recovery'
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import {
  WHATSAPP_NOTIFICATIONS,
  getWhatsAppSettings,
  saveWhatsAppSettings,
  getWhatsAppLogs,
  getWhatsAppProviderStatus,
  sanitizeWhatsAppSettingsForClient,
  normalizeWhatsAppSettings,
  buildWhatsAppMessage,
  sendWhatsAppNotification,
  toWhatsAppRecipient,
} from '../../lib/whatsapp.js';
import { ensureAbandonedCartsTable, runRecoveryReminders } from '../../lib/recovery.js';
import { recordAuditEvent } from '../../lib/security.js';

async function loadRecoverySnapshot(db) {
  if (!db) return { abandoned_carts: [], incomplete_orders: [] };
  try {
    await ensureAbandonedCartsTable(db);
    const [cartsRes, incRes] = await Promise.all([
      db.prepare(
        'SELECT token, customer_name, email, phone, subtotal, status, reminded_count, last_reminded_at, updated_at FROM abandoned_carts ORDER BY updated_at DESC LIMIT 30'
      ).all(),
      db.prepare(
        "SELECT id, customer_name, email, phone, total, status, created_at FROM orders WHERE status IN ('pending-payment', 'pending-deposit', 'pending') AND deposit_status = 'unpaid' ORDER BY created_at DESC LIMIT 30"
      ).all(),
    ]);
    return {
      abandoned_carts: cartsRes?.results || [],
      incomplete_orders: incRes?.results || [],
    };
  } catch {
    return { abandoned_carts: [], incomplete_orders: [] };
  }
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const [settings, logs, recovery] = await Promise.all([
    getWhatsAppSettings(env.DB),
    getWhatsAppLogs(env.DB, 30),
    loadRecoverySnapshot(env.DB),
  ]);

  return jsonResponse({
    ok: true,
    settings: sanitizeWhatsAppSettingsForClient(settings, env),
    notifications: WHATSAPP_NOTIFICATIONS,
    provider_status: getWhatsAppProviderStatus(env, settings),
    logs,
    recovery,
  });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid json', 400);
  }

  const action = String(body?.action || 'save');

  if (action === 'save') {
    const saved = await saveWhatsAppSettings(env.DB, body.settings || {});
    await recordAuditEvent(
      env.DB,
      request,
      'whatsapp_settings_updated',
      `enabled=${saved.enabled}, provider=${saved.provider}, mode=${saved.message_mode}`
    );
    return jsonResponse({
      ok: true,
      settings: sanitizeWhatsAppSettingsForClient(saved, env),
      provider_status: getWhatsAppProviderStatus(env, saved),
    });
  }

  if (action === 'preview') {
    const saved = await getWhatsAppSettings(env.DB);
    const draft = body.settings ? normalizeWhatsAppSettings(body.settings, saved) : saved;
    const eventKey = String(body.event_key || 'customer_order_paid');
    const built = buildWhatsAppMessage(eventKey, {
      order: {
        id: 'AAS-SAMPLE-1042',
        customer_name: 'Ayesha Khan',
        courier: 'TCS',
        tracking_number: 'TCS-998120341',
        total: 18500,
        balance_amount: 9250,
        city: 'Islamabad',
      },
      cart: {
        token: 'demo-recover-token',
        customer_name: 'Ayesha Khan',
        subtotal: 18500,
      },
      amount: 18500,
      product_name: 'Handloom Silk Kaftan — Ivory (M)',
      product_url: '/women/dresses',
      reason: 'Customer return approved',
    }, env);

    return jsonResponse({
      ok: true,
      event_key: eventKey,
      template_name: draft.templates?.[eventKey] || '',
      text: built.text,
      params: built.params,
    });
  }

  if (action === 'send_test') {
    const toPhone = toWhatsAppRecipient(body.to || '');
    if (!toPhone) {
      return errorResponse('Enter a valid Pakistani mobile number (e.g. 03001234567 or +923001234567).', 400, 'invalid_phone');
    }
    const saved = await getWhatsAppSettings(env.DB);
    const draft = body.settings ? normalizeWhatsAppSettings(body.settings, saved) : saved;
    const eventKey = String(body.event_key || 'customer_order_paid');

    const res = await sendWhatsAppNotification(env, {
      to: toPhone,
      eventKey,
      data: {
        order: {
          id: 'AAS-SAMPLE-1042',
          customer_name: 'Ayesha Khan',
          courier: 'TCS',
          tracking_number: 'TCS-998120341',
          total: 18500,
          balance_amount: 9250,
          city: 'Islamabad',
        },
        cart: {
          token: 'demo-recover-token',
          customer_name: 'Ayesha Khan',
          subtotal: 18500,
        },
        amount: 18500,
        product_name: 'Handloom Silk Kaftan — Ivory (M)',
        product_url: '/women/dresses',
      },
      force: true,
      settings: draft,
    });

    await recordAuditEvent(
      env.DB,
      request,
      'whatsapp_test_sent',
      `event=${eventKey}, ok=${res.ok}, provider=${res.provider || 'none'}`
    );

    const logs = await getWhatsAppLogs(env.DB, 30);
    if (!res.ok) {
      return jsonResponse({
        ok: false,
        error: res.error || 'send_failed',
        detail: res.detail || '',
        result: res,
        logs,
      }, res.error === 'whatsapp_provider_not_configured' ? 400 : 502);
    }

    return jsonResponse({ ok: true, result: res, logs });
  }

  if (action === 'run_recovery') {
    const summary = await runRecoveryReminders(env, new Date());
    const [logs, recovery] = await Promise.all([
      getWhatsAppLogs(env.DB, 30),
      loadRecoverySnapshot(env.DB),
    ]);
    await recordAuditEvent(env.DB, request, 'recovery_reminders_manual_run', JSON.stringify(summary));
    return jsonResponse({ ok: true, summary, logs, recovery });
  }

  return errorResponse('unsupported action', 400);
}
