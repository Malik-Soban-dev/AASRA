/**
 * GET  /api/admin/login  -> checks whether the caller has an active admin session
 * POST /api/admin/login  -> verifies ADMIN_API_KEY and sets signed HttpOnly cookie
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

export async function onRequestGet(context) {
  const { request, env } = context;
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return errorResponse('admin_not_configured', 503, 'admin_not_configured');
  }
  const auth = await requireAdminAuth(request, env);
  return jsonResponse({ ok: true, authenticated: auth.ok });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return errorResponse('admin_not_configured', 503, 'admin_not_configured');
  }

  let body = {};
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const provided = String(body.api_key || body.password || '').trim();
  if (!provided || !timingSafeEqual(provided, adminKey)) {
    return errorResponse('invalid admin password', 401, 'unauthorized');
  }

  const token = await signAdminSession(adminKey);
  return jsonResponse(
    { ok: true, authenticated: true },
    200,
    { 'Set-Cookie': buildAdminCookie(token) }
  );
}
