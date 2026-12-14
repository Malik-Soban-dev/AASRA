/**
 * Middleware for all /api/* routes.
 *
 * - CORS restricted to the merchant origin(s) (ALLOWED_ORIGIN; comma-separated
 *   list supported, e.g. production + workers.dev preview).
 * - CSRF protection (double-submit cookie): state-changing requests must
 *   send X-CSRF-Token matching the csrf_token cookie.
 * - Origin validation for state-changing requests.
 * - Security headers for JSON endpoints.
 * - Rate limiting is enforced by Cloudflare WAF at the zone level
 *   (see wrangler.toml + README for the WAF rule config).
 */

import { checkRateLimit } from '../lib/rate-limit.js';

export async function onRequest(context) {
  const { request, env, next } = context;
  const allowedOrigins = (env.ALLOWED_ORIGIN || '*')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const allowAll = allowedOrigins.includes('*');
  const origin = request.headers.get('Origin') || '';
  const method = request.method;

  // Gateway callbacks are matched by exact path (KNOWN_ISSUES #19). They are
  // server-to-server POSTs authenticated by HMAC inside the handler, so they
  // carry no Origin and no cookie.
  const path = new URL(request.url).pathname.replace(/\/+$/, '');
  const isWebhook = path === '/api/webhook';
  const isSafepayReturn = path === '/api/safepay-return';
  const isGatewayCallback = isWebhook || isSafepayReturn;
  // Server-to-server admin requests authenticated with Bearer token carry no
  // browser Origin/CSRF cookie. Browser /admin requests use session cookies and
  // still undergo full Origin + CSRF protection.
  const hasBearerAuth = /^Bearer\s+\S+/i.test(request.headers.get('Authorization') || '');
  const isAdminBearer = path.startsWith('/api/admin/') && hasBearerAuth;

  // Fail closed: an unset or wildcard ALLOWED_ORIGIN is a misconfiguration.
  // Refuse every browser-facing API call until it is fixed (KNOWN_ISSUES #31).
  if (allowAll && !isGatewayCallback) {
    return new Response(JSON.stringify({ ok: false, error: 'origin_not_configured', code: 'origin_not_configured' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }

  // Echo the requesting origin when allowed; otherwise fall back to the first
  // configured origin. (Credentials + '*' is invalid per the CORS spec, so
  // never return '*' when credentials are enabled.)
  const corsOrigin = allowAll
    ? '*'
    : origin && allowedOrigins.includes(origin)
      ? origin
      : allowedOrigins[0] || '';

  // --- CORS preflight ---
  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: {
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Methods': 'POST, GET, DELETE, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-CSRF-Token, X-SFPY-SIGNATURE, Authorization',
        'Access-Control-Max-Age': '86400',
      },
    });
  }

  // --- Worker-side per-IP rate limiting (Free-plan safe) ---
  const rl = await checkRateLimit(env, request, path);
  if (!rl.allowed) {
    return new Response(JSON.stringify({
      ok: false,
      error: 'too many requests, please try again shortly',
      code: 'rate_limited',
    }), {
      status: 429,
      headers: {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-store',
        'Retry-After': String(rl.retryAfter),
        'X-RateLimit-Limit': String(rl.limit),
        'X-RateLimit-Remaining': '0',
        'X-RateLimit-Reset': String(rl.resetAt || ''),
        'Access-Control-Allow-Origin': corsOrigin,
      },
    });
  }

  // --- Edge-style payload size guard (returns 413 before parsing JSON or hitting D1) ---
  const rawLen = Number(request.headers.get('Content-Length') || 0);
  if (Number.isFinite(rawLen) && rawLen > 0) {
    const isLargeAdminRoute =
      path === '/api/admin/media' ||
      path === '/api/admin/layout' ||
      path === '/api/admin/pages' ||
      path === '/api/admin/posts';
    const maxBytes = isLargeAdminRoute ? 4 * 1024 * 1024 : 256 * 1024;
    if (rawLen > maxBytes) {
      return new Response(JSON.stringify({
        ok: false,
        error: 'payload too large',
        code: 'payload_too_large',
      }), {
        status: 413,
        headers: {
          'Content-Type': 'application/json',
          'Cache-Control': 'no-store',
          'Access-Control-Allow-Origin': corsOrigin,
        },
      });
    }
  }

  // --- Origin validation for state-changing requests ---
  // Webhook is exempt (it's authenticated by HMAC signature, not browser
  // origin — gateway servers POST without an Origin header). The Safepay
  // signed return (/api/safepay-return) is exempt for the same reason: it's
  // a server-to-server POST authenticated by HMAC signature inside the
  // function, and it carries no Origin header or cookies.
  const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
  if (isStateChanging && !isGatewayCallback && !isAdminBearer && !allowAll) {
    if (!origin || !allowedOrigins.includes(origin)) {
      return new Response(JSON.stringify({ ok: false, error: 'origin not allowed' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin },
      });
    }
  }

  // --- CSRF protection (double-submit cookie) ---
  // Webhook, Safepay signed return, and bearer-authenticated admin endpoints
  // are exempt (authenticated by HMAC or Bearer token, not cookies).
  if (isStateChanging && !isGatewayCallback && !isAdminBearer && !allowAll) {
    const cookieHeader = request.headers.get('Cookie') || '';
    const cookieMatch = cookieHeader.match(/(?:^|;\s*)csrf_token=([^;]+)/);
    const cookieToken = cookieMatch ? cookieMatch[1] : '';
    const headerToken = request.headers.get('X-CSRF-Token') || '';
    if (!cookieToken || !headerToken || cookieToken !== headerToken) {
      return new Response(JSON.stringify({ ok: false, error: 'csrf token missing or mismatched' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': corsOrigin },
      });
    }
  }

  let response;
  try {
    response = await next();
  } catch (err) {
    console.error('[API_ERROR]', path, err && err.stack ? err.stack : err);
    return new Response(JSON.stringify({ ok: false, error: 'internal server error', code: 'internal_error' }), {
      status: 500,
      headers: {
        'Content-Type': 'application/json',
        'Access-Control-Allow-Origin': corsOrigin,
        'Access-Control-Allow-Credentials': 'true',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store, no-cache, must-revalidate',
      },
    });
  }

  // Apply CORS + security headers to all API responses (clone if immutable, e.g. asset fallback 404s)
  let out = response;
  try {
    out.headers.set('Access-Control-Allow-Origin', corsOrigin);
  } catch {
    out = new Response(response.body, response);
    out.headers.set('Access-Control-Allow-Origin', corsOrigin);
  }
  out.headers.set('Access-Control-Allow-Credentials', 'true');
  out.headers.set('X-Content-Type-Options', 'nosniff');
  out.headers.set('Referrer-Policy', 'no-referrer');
  if (rl && !rl.bypassed && rl.limit) {
    out.headers.set('X-RateLimit-Limit', String(rl.limit));
    out.headers.set('X-RateLimit-Remaining', String(rl.remaining ?? 0));
    if (rl.resetAt) out.headers.set('X-RateLimit-Reset', String(rl.resetAt));
  }
  const isPublicMedia = (method === 'GET' || method === 'HEAD') && path.startsWith('/api/media/');
  if (!isPublicMedia) {
    out.headers.set('Cache-Control', 'no-store, no-cache, must-revalidate');
  }

  return out;
}
