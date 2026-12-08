/**
 * GET  /api/admin/login  -> checks whether the caller has an active admin session
 * POST /api/admin/login  -> verifies brute-force lockout, optional Turnstile, and ADMIN_API_KEY; sets signed HttpOnly cookie
 */

import {
  getAdminKey,
  timingSafeEqual,
  signAdminSession,
  buildAdminCookie,
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { verifyTurnstile } from '../../lib/turnstile.js';
import {
  checkLoginLockout,
  clearLoginFailures,
  recordAuditEvent,
  recordLoginFailure,
} from '../../lib/security.js';

export async function onRequestGet(context) {
  const { request, env } = context;
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return errorResponse('admin_not_configured', 503, 'admin_not_configured');
  }
  const auth = await requireAdminAuth(request, env);
  return jsonResponse({
    ok: true,
    authenticated: auth.ok,
    turnstile_required: String(env.ADMIN_TURNSTILE_REQUIRED || '').toLowerCase() === 'true',
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return errorResponse('admin_not_configured', 503, 'admin_not_configured');
  }

  const lock = await checkLoginLockout(env, request);
  if (lock.locked) {
    return jsonResponse(
      { ok: false, error: 'Too many failed login attempts. Try again later.', code: 'locked_out', retry_after: lock.retryAfter },
      429,
      { 'Retry-After': String(lock.retryAfter) }
    );
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const requireTs = String(env.ADMIN_TURNSTILE_REQUIRED || '').toLowerCase() === 'true';
  if (requireTs || (typeof body.turnstile_token === 'string' && body.turnstile_token.trim() && env.TURNSTILE_SECRET_KEY)) {
    const ts = await verifyTurnstile(env, body.turnstile_token);
    if (!ts.ok) {
      await recordAuditEvent(env.DB, request, 'login_turnstile_failed', ts.code || '');
      return errorResponse(ts.error || 'turnstile verification failed', ts.status || 403, ts.code || 'turnstile_failed');
    }
  }

  const provided = String(body.api_key || body.password || '').trim();
  if (!provided || !timingSafeEqual(provided, adminKey)) {
    const fail = await recordLoginFailure(env, request);
    await recordAuditEvent(env.DB, request, 'login_failed', `attempt=${fail.count}`);
    return errorResponse('invalid admin password', 401, 'unauthorized');
  }

  await clearLoginFailures(env, request);
  await recordAuditEvent(env.DB, request, 'login_success', 'session issued');
  const token = await signAdminSession(adminKey);
  return jsonResponse(
    { ok: true, authenticated: true },
    200,
    { 'Set-Cookie': buildAdminCookie(token) }
  );
}
