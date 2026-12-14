/**
 * GET  /api/admin/newsletter -> lists subscribers (or downloads CSV with ?format=csv)
 * POST /api/admin/newsletter -> { action: 'sync_brevo', list_id? } syncs subscribers to Brevo Contacts
 */

import { requireAdminAuth, jsonResponse, errorResponse } from '../../lib/admin-auth.js';
import { getProviderKeys } from '../../lib/email-settings.js';
import { syncBrevoContactsBatch } from '../../lib/brevo-contacts.js';
import { recordAuditEvent } from '../../lib/security.js';

function csvCell(v, neutralizeFormula = false) {
  let s = String(v ?? '');
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

async function querySubscribers(db) {
  try {
    const rows = await db
      .prepare('SELECT id, email, source, subscribed_at, unsubscribed_at FROM newsletter ORDER BY subscribed_at DESC LIMIT 1000')
      .all();
    return (rows.results || []).map((r) => ({
      id: r.id || '',
      email: r.email || '',
      source: r.source || 'website',
      consent: !r.unsubscribed_at,
      subscribed_at: r.subscribed_at || '',
      created_at: r.subscribed_at || '',
    }));
  } catch {
    // Fallback for test mocks or legacy schemas using (email, consent, created_at)
    const rows = await db
      .prepare('SELECT email, consent, created_at FROM newsletter ORDER BY created_at DESC LIMIT 1000')
      .all();
    return (rows.results || []).map((r) => ({
      id: '',
      email: r.email || '',
      source: r.source || 'website',
      consent: r.consent !== 0 && r.consent !== false,
      subscribed_at: r.created_at || r.subscribed_at || '',
      created_at: r.created_at || r.subscribed_at || '',
    }));
  }
}

export async function onRequestGet(context) {
  const { request, env } = context;
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const subscribers = await querySubscribers(env.DB);
  const url = new URL(request.url);
  if (url.searchParams.get('format') === 'csv') {
    const lines = ['email,consent,source,subscribed_at'];
    for (const s of subscribers) {
      lines.push(
        [
          csvCell(s.email, true),
          csvCell(s.consent ? 'true' : 'false'),
          csvCell(s.source || 'website', true),
          csvCell(s.subscribed_at || s.created_at),
        ].join(',')
      );
    }
    return new Response(lines.join('\n') + '\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="aasra-newsletter.csv"',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  const { brevoKey } = getProviderKeys(env);
  return jsonResponse({
    ok: true,
    subscribers,
    count: subscribers.length,
    brevo_configured: Boolean(brevoKey),
    brevo_list_id: Number(env?.BREVO_LIST_ID) > 0 ? Number(env.BREVO_LIST_ID) : null,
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

  const action = String(body?.action || '').trim().toLowerCase();
  if (action !== 'sync_brevo') {
    return errorResponse('unsupported action', 400, 'unsupported_action');
  }

  const { brevoKey } = getProviderKeys(env);
  if (!brevoKey) {
    return errorResponse('BREVO_API_KEY is not configured in Cloudflare Secrets.', 400, 'brevo_not_configured');
  }

  const listId = Number(body?.list_id) > 0 ? Number(body.list_id) : null;
  const subscribers = await querySubscribers(env.DB);
  const active = subscribers.filter((s) => s.consent);
  const result = await syncBrevoContactsBatch(env, active, { listId });

  await recordAuditEvent(
    env.DB,
    request,
    'newsletter_brevo_sync',
    `total=${result.total}, synced=${result.synced}, failed=${result.failed}`
  );

  return jsonResponse({
    ok: result.ok,
    ...result,
  }, result.ok ? 200 : 502);
}
