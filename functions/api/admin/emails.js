/**
 * Admin Email Control Center API:
 *   GET  /api/admin/emails  -> settings, provider config status, notification metadata & recent logs
 *   POST /api/admin/emails  -> action: 'save' | 'preview' | 'send_test'
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { isValidEmail } from '../../lib/validation.js';
import {
  EMAIL_NOTIFICATIONS,
  getEmailSettings,
  saveEmailSettings,
  getEmailLogs,
  getProviderStatus,
  normalizeEmailSettings,
} from '../../lib/email-settings.js';
import { buildEmailPreview, sendEmail } from '../../lib/email.js';
import { recordAuditEvent } from '../../lib/security.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const [settings, logs] = await Promise.all([
    getEmailSettings(env.DB),
    getEmailLogs(env.DB, 30),
  ]);

  return jsonResponse({
    ok: true,
    settings,
    notifications: EMAIL_NOTIFICATIONS,
    provider_status: getProviderStatus(env),
    logs,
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
    const saved = await saveEmailSettings(env.DB, body.settings || {});
    await recordAuditEvent(
      env.DB,
      request,
      'email_settings_updated',
      `primary=${saved.providers.primary}, backup=${saved.providers.backup}, failover=${saved.providers.auto_failover}`
    );
    return jsonResponse({
      ok: true,
      settings: saved,
      provider_status: getProviderStatus(env),
    });
  }

  if (action === 'preview') {
    const draft = body.settings ? normalizeEmailSettings(body.settings) : await getEmailSettings(env.DB);
    const templateKey = String(body.template_key || 'customer_order_paid');
    const preview = buildEmailPreview(env, { templateKey, settings: draft });
    return jsonResponse({
      ok: true,
      subject: preview.subject,
      html: preview.html,
    });
  }

  if (action === 'send_test') {
    const to = String(body.to || '').trim();
    if (!isValidEmail(to)) {
      return errorResponse('Enter a valid recipient email address for the test send.', 400, 'invalid_email');
    }
    const draft = body.settings ? normalizeEmailSettings(body.settings) : await getEmailSettings(env.DB);
    const templateKey = String(body.template_key || 'customer_order_paid');
    const providerMode = String(body.provider_mode || 'auto');
    const providerOverride = providerMode === 'resend' || providerMode === 'brevo' ? providerMode : '';

    const preview = buildEmailPreview(env, { templateKey, settings: draft });
    const res = await sendEmail(env, {
      to,
      subject: `[TEST] ${preview.subject}`,
      html: preview.html,
      text: preview.text,
      eventKey: `test:${templateKey}`,
      providerOverride,
      force: true,
      settings: draft,
    });

    await recordAuditEvent(
      env.DB,
      request,
      'email_test_sent',
      `template=${templateKey}, mode=${providerMode}, ok=${res.ok}, provider=${res.provider || 'none'}, failover=${Boolean(res.failover)}`
    );

    const logs = await getEmailLogs(env.DB, 30);
    if (!res.ok) {
      return jsonResponse({
        ok: false,
        error: res.error || 'send_failed',
        detail: res.detail || '',
        result: res,
        logs,
      }, res.error === 'email_provider_not_configured' ? 400 : 502);
    }

    return jsonResponse({
      ok: true,
      result: res,
      logs,
    });
  }

  return errorResponse('unsupported action', 400);
}
