/**
 * Admin authentication helper for /api/admin/*.
 *
 * Accepts either:
 *   1. Authorization: Bearer <ADMIN_API_KEY> (CLI / automation)
 *   2. Signed HttpOnly session cookie `aasra_admin_session` (browser /admin UI)
 *
 * Fails closed (503) whenever ADMIN_API_KEY is unset.
 */

export const ADMIN_COOKIE_NAME = 'aasra_admin_session';
const SESSION_TTL_SECONDS = 12 * 60 * 60; // 12 hours

export function jsonResponse(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      ...extraHeaders,
    },
  });
}

export function errorResponse(message, status = 400, code) {
  return jsonResponse({ ok: false, error: message, code }, status);
}

export function timingSafeEqual(a, b) {
  const bufA = new TextEncoder().encode(String(a));
  const bufB = new TextEncoder().encode(String(b));
  const len = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < len; i++) {
    diff |= (bufA[i] || 0) ^ (bufB[i] || 0);
  }
  return diff === 0;
}

function toHex(buf) {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function hmacHex(secret, message) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret)),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(String(message)));
  return toHex(sig);
}

export async function signAdminSession(secret, nowSec = Math.floor(Date.now() / 1000)) {
  const exp = nowSec + SESSION_TTL_SECONDS;
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(8)));
  const payload = `${exp}.${nonce}`;
  const sig = await hmacHex(secret, `aasra-admin:${payload}`);
  return `${payload}.${sig}`;
}

export async function verifyAdminSession(secret, token, nowSec = Math.floor(Date.now() / 1000)) {
  if (!secret || !token || typeof token !== 'string') return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expStr, nonce, sig] = parts;
  const exp = Number(expStr);
  if (!Number.isInteger(exp) || exp < nowSec || !nonce || !sig) return false;
  const expected = await hmacHex(secret, `aasra-admin:${expStr}.${nonce}`);
  return timingSafeEqual(sig, expected);
}

export function readCookie(request, name) {
  const header = request.headers.get('Cookie') || '';
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = header.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
  return match ? decodeURIComponent(match[1]) : '';
}

export function buildAdminCookie(value, maxAge = SESSION_TTL_SECONDS) {
  return `${ADMIN_COOKIE_NAME}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`;
}

export function getAdminKey(env) {
  return env && env.ADMIN_API_KEY ? String(env.ADMIN_API_KEY).trim() : '';
}

export async function requireAdminAuth(request, env) {
  const adminKey = getAdminKey(env);
  if (!adminKey) {
    return { ok: false, response: errorResponse('admin_not_configured', 503, 'admin_not_configured') };
  }

  // Optional Zero Trust Cloudflare Access enforcement (set REQUIRE_CF_ACCESS=true once enabled in Cloudflare dashboard)
  if (env && String(env.REQUIRE_CF_ACCESS || '').toLowerCase() === 'true') {
    const cfEmail = request.headers.get('Cf-Access-Authenticated-User-Email') || '';
    const cfJwt = request.headers.get('Cf-Access-Jwt-Assertion') || '';
    if (!cfEmail.trim() || !cfJwt.trim()) {
      return { ok: false, response: errorResponse('cloudflare access verification required', 403, 'access_required') };
    }
  }

  const auth = request.headers.get('Authorization') || '';
  const match = auth.match(/^Bearer\s+(.+)$/i);
  if (match) {
    const provided = match[1].trim();
    if (provided && timingSafeEqual(provided, adminKey)) {
      return { ok: true, method: 'bearer' };
    }
    return { ok: false, response: errorResponse('unauthorized', 401, 'unauthorized') };
  }

  const cookieToken = readCookie(request, ADMIN_COOKIE_NAME);
  if (cookieToken && (await verifyAdminSession(adminKey, cookieToken))) {
    return { ok: true, method: 'cookie' };
  }

  return { ok: false, response: errorResponse('unauthorized', 401, 'unauthorized') };
}
