/**
 * POST /api/newsletter
 *
 * Newsletter signup with consent. Stored privately in D1 (never in repo).
 * Rate-limited via WAF.
 */

import { isValidEmail, sanitizeString } from '../lib/validation.js';
import { verifyTurnstile } from '../lib/turnstile.js';
import { syncBrevoContact } from '../lib/brevo-contacts.js';

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

function makeId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export async function onRequestPost(context) {
  const { request, env } = context;

  let body;
  try {
    body = await request.json();
  } catch (e) {
    return errorResponse('invalid_json', 400, 'invalid_json');
  }

  const { email, consent, turnstile_token } = body;
  const source = sanitizeString(body.source, 40) || 'website';

  if (!isValidEmail(email)) {
    return errorResponse('invalid email address', 400, 'invalid_email');
  }
  if (consent !== true) {
    return errorResponse('consent required', 400, 'consent_required');
  }

  const ts = await verifyTurnstile(env, turnstile_token);
  if (!ts.ok) {
    return errorResponse(ts.error, ts.status, ts.code);
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const now = new Date().toISOString();

  let alreadySubscribed = false;
  try {
    await context.env.DB.prepare(
      `INSERT INTO newsletter (id, email, source, subscribed_at) VALUES (?, ?, ?, ?)`
    ).bind(makeId('nl'), normalizedEmail, source, now).run();
  } catch (e) {
    if (e.message && e.message.includes('UNIQUE')) {
      alreadySubscribed = true;
    } else {
      return errorResponse('signup_failed', 500, 'db_error');
    }
  }

  const syncTask = syncBrevoContact(env, { email: normalizedEmail, source }).catch(() => ({ ok: false }));
  if (typeof context.waitUntil === 'function') {
    context.waitUntil(syncTask);
    return jsonResponse({
      ok: true,
      message: alreadySubscribed ? 'already_subscribed' : 'subscribed',
    });
  }
  const brevoSync = await syncTask;
  return jsonResponse({
    ok: true,
    message: alreadySubscribed ? 'already_subscribed' : 'subscribed',
    ...(brevoSync && !brevoSync.skipped ? { brevo_synced: Boolean(brevoSync.ok) } : {}),
  });
}
