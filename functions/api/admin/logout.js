/**
 * POST /api/admin/logout -> clears admin session cookie
 */

import { buildAdminCookie, jsonResponse } from '../../lib/admin-auth.js';

export async function onRequestPost() {
  return jsonResponse(
    { ok: true, authenticated: false },
    200,
    { 'Set-Cookie': buildAdminCookie('', 0) }
  );
}
