/**
 * Worker-side per-IP fixed-window rate limiting + Cloudflare WAF blueprint.
 *
 * Uses D1 (`rate_limits` table from migrations/0003_rate_limits.sql) for
 * cross-isolate enforcement, with an automatic in-isolate Map fallback if
 * `env.DB` is absent or the migration has not been applied yet.
 */

export const RATE_LIMIT_RULES = {
  'POST:/api/checkout': { limit: 10, windowSec: 60 },
  'POST:/api/pay-order': { limit: 10, windowSec: 60 },
  'POST:/api/pay-balance': { limit: 5, windowSec: 60 },
  'POST:/api/contact': { limit: 5, windowSec: 60 },
  'POST:/api/newsletter': { limit: 5, windowSec: 60 },
  'POST:/api/order-lookup': { limit: 10, windowSec: 60 },
  'GET:/api/invoice': { limit: 10, windowSec: 60 },
  'POST:/api/webhook': { limit: 60, windowSec: 60 },
  'POST:/api/safepay-return': { limit: 60, windowSec: 60 },
  'POST:/api/coupon': { limit: 20, windowSec: 60 },
  'POST:/api/admin/login': { limit: 5, windowSec: 60 },
  'POST:/api/admin/logout': { limit: 20, windowSec: 60 },
  'GET:/api/admin/login': { limit: 30, windowSec: 60 },
  'GET:/api/admin/dashboard': { limit: 60, windowSec: 60 },
  'GET:/api/admin/orders': { limit: 60, windowSec: 60 },
  'POST:/api/admin/orders': { limit: 30, windowSec: 60 },
  'GET:/api/admin/customers': { limit: 60, windowSec: 60 },
  'POST:/api/admin/fulfill': { limit: 20, windowSec: 60 },
  'GET:/api/admin/stock': { limit: 60, windowSec: 60 },
  'POST:/api/admin/stock': { limit: 30, windowSec: 60 },
  'GET:/api/admin/products': { limit: 60, windowSec: 60 },
  'POST:/api/admin/products': { limit: 30, windowSec: 60 },
  'GET:/api/admin/categories': { limit: 60, windowSec: 60 },
  'POST:/api/admin/categories': { limit: 30, windowSec: 60 },
  'GET:/api/admin/layout': { limit: 60, windowSec: 60 },
  'POST:/api/admin/layout': { limit: 30, windowSec: 60 },
  'GET:/api/admin/pages': { limit: 60, windowSec: 60 },
  'POST:/api/admin/pages': { limit: 30, windowSec: 60 },
  'GET:/api/admin/posts': { limit: 60, windowSec: 60 },
  'POST:/api/admin/posts': { limit: 30, windowSec: 60 },
  'GET:/api/admin/security': { limit: 60, windowSec: 60 },
  'POST:/api/admin/security': { limit: 20, windowSec: 60 },
  'GET:/api/admin/slip': { limit: 60, windowSec: 60 },
  'GET:/api/admin/finance': { limit: 60, windowSec: 60 },
  'POST:/api/admin/finance': { limit: 30, windowSec: 60 },
  'DELETE:/api/admin/finance': { limit: 30, windowSec: 60 },
  'GET:/api/pages': { limit: 120, windowSec: 60 },
  'GET:/api/posts': { limit: 120, windowSec: 60 },
  'GET:/api/cart-session': { limit: 60, windowSec: 60 },
  'POST:/api/cart-session': { limit: 10, windowSec: 60 },
  'GET:/api/admin/whatsapp': { limit: 60, windowSec: 60 },
  'POST:/api/admin/whatsapp': { limit: 30, windowSec: 60 },
  'GET:/api/admin/media': { limit: 60, windowSec: 60 },
  'POST:/api/admin/media': { limit: 240, windowSec: 60 },
  'DELETE:/api/admin/media': { limit: 60, windowSec: 60 },
  'GET:/api/admin/coupons': { limit: 60, windowSec: 60 },
  'POST:/api/admin/coupons': { limit: 30, windowSec: 60 },
  'GET:/api/admin/newsletter': { limit: 30, windowSec: 60 },
  'POST:/api/admin/newsletter': { limit: 15, windowSec: 60 },
  'GET:/api/reviews': { limit: 60, windowSec: 60 },
  'POST:/api/reviews': { limit: 5, windowSec: 60 },
  'GET:/api/viewers': { limit: 120, windowSec: 60 },
  'POST:/api/viewers': { limit: 120, windowSec: 60 },
  'POST:/api/stock-alert': { limit: 10, windowSec: 60 },
  'GET:/api/admin/reviews': { limit: 60, windowSec: 60 },
  'POST:/api/admin/reviews': { limit: 30, windowSec: 60 },
  'GET:/api/admin/stock-alerts': { limit: 60, windowSec: 60 },
  'POST:/api/admin/stock-alerts': { limit: 30, windowSec: 60 },
  'GET:/api/admin/emails': { limit: 60, windowSec: 60 },
  'POST:/api/admin/emails': { limit: 30, windowSec: 60 },
};

const DEFAULT_API_READ_RULE = { limit: 120, windowSec: 60 };
const DEFAULT_API_WRITE_RULE = { limit: 30, windowSec: 60 };

/**
 * Zone-level Cloudflare WAF blueprint (matches Free + Pro Cloudflare plans).
 * Free plan allows 1 Rate Limiting rule (10s period) + 5 Custom WAF rules.
 */
export const CLOUDFLARE_WAF_BLUEPRINT = {
  free_rate_limit_rule: {
    ref: 'aasra_free_sensitive_api_burst',
    description: 'AASRA Free Plan: protect sensitive API write/lookup endpoints from per-IP bursts',
    expression:
      '(http.request.uri.path in {"/api/checkout" "/api/pay-order" "/api/pay-balance" "/api/contact" "/api/newsletter" "/api/order-lookup" "/api/admin/login" "/api/reviews" "/api/stock-alert"} and http.request.method eq "POST") or (http.request.uri.path eq "/api/invoice" and http.request.method eq "GET")',
    action: 'block',
    ratelimit: {
      characteristics: ['cf.colo.id', 'ip.src'],
      period: 10,
      requests_per_period: 10,
      mitigation_timeout: 10,
    },
  },
  pro_rate_limit_rules: [
    {
      ref: 'aasra_rl_checkout',
      description: 'POST /api/checkout (10 req / 60s per IP)',
      expression: '(http.request.uri.path eq "/api/checkout" and http.request.method eq "POST")',
      action: 'block',
      ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 60, requests_per_period: 10, mitigation_timeout: 60 },
    },
    {
      ref: 'aasra_rl_forms_and_login',
      description: 'POST /api/pay-balance, /api/contact, /api/newsletter, /api/admin/login (5 req / 60s per IP)',
      expression: '(http.request.uri.path in {"/api/pay-balance" "/api/contact" "/api/newsletter" "/api/admin/login" "/api/reviews"} and http.request.method eq "POST")',
      action: 'block',
      ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 60, requests_per_period: 5, mitigation_timeout: 60 },
    },
    {
      ref: 'aasra_rl_lookup_invoice',
      description: 'Order lookup, pay-order, stock-alert & invoice (10 req / 60s per IP)',
      expression: '(http.request.uri.path in {"/api/order-lookup" "/api/pay-order" "/api/stock-alert"} and http.request.method eq "POST") or (http.request.uri.path eq "/api/invoice" and http.request.method eq "GET")',
      action: 'block',
      ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 60, requests_per_period: 10, mitigation_timeout: 60 },
    },
    {
      ref: 'aasra_rl_webhook',
      description: 'POST /api/webhook (60 req / 60s per IP)',
      expression: '(http.request.uri.path eq "/api/webhook" and http.request.method eq "POST")',
      action: 'block',
      ratelimit: { characteristics: ['cf.colo.id', 'ip.src'], period: 60, requests_per_period: 60, mitigation_timeout: 60 },
    },
  ],
  custom_waf_rules: [
    {
      ref: 'aasra_waf_block_scanners',
      description: 'AASRA: Block common vulnerability scanners (.env, .git, wp-login, xmlrpc) at edge',
      expression: '(lower(http.request.uri.path) in {"/.env" "/.git/config" "/wp-login.php" "/xmlrpc.php" "/phpmyadmin" "/wp-admin"}) or (starts_with(lower(http.request.uri.path), "/.git/"))',
      action: 'block',
    },
    {
      ref: 'aasra_waf_protect_admin_api',
      description: 'AASRA: Block unauthenticated /api/admin/* probes lacking Cookie and Authorization headers',
      expression: '(starts_with(http.request.uri.path, "/api/admin/") and http.request.uri.path ne "/api/admin/login" and not any(http.request.headers["cookie"][*] ne "") and not any(http.request.headers["authorization"][*] ne ""))',
      action: 'block',
    },
    {
      ref: 'aasra_waf_challenge_bot_writes',
      description: 'AASRA: Managed challenge for high-threat or empty-UA POSTs on checkout/forms',
      expression: '(http.request.method eq "POST" and http.request.uri.path in {"/api/checkout" "/api/contact" "/api/newsletter" "/api/pay-order" "/api/pay-balance"} and (http.user_agent eq "" or cf.threat_score gt 20))',
      action: 'managed_challenge',
    },
  ],
};

const memoryBuckets = new Map();
let warnedMissingTable = false;

export function getClientIp(request) {
  const raw =
    request.headers.get('CF-Connecting-IP') ||
    request.headers.get('X-Forwarded-For') ||
    'unknown';
  return raw.split(',')[0].trim() || 'unknown';
}

export function resolveRateLimitRule(method, path) {
  const m = String(method || 'GET').toUpperCase();
  const exact = RATE_LIMIT_RULES[`${m}:${path}`];
  if (exact) return exact;
  if (path && path.startsWith('/api/') && m !== 'GET' && m !== 'HEAD' && m !== 'OPTIONS') {
    return DEFAULT_API_WRITE_RULE;
  }
  return null;
}

function checkMemoryBucket(key, windowStart, limit, windowSec, nowSec) {
  const existing = memoryBuckets.get(key);
  let count;
  if (!existing || existing.windowStart < windowStart) {
    count = 1;
    memoryBuckets.set(key, { windowStart, count });
  } else {
    count = existing.count + 1;
    existing.count = count;
  }
  if (memoryBuckets.size > 5000) {
    for (const [k, v] of memoryBuckets.entries()) {
      if (v.windowStart < windowStart) memoryBuckets.delete(k);
    }
  }
  return {
    allowed: count <= limit,
    limit,
    remaining: Math.max(0, limit - count),
    resetAt: windowStart + windowSec,
    retryAfter: Math.max(1, windowStart + windowSec - nowSec),
    source: 'memory',
  };
}

export async function checkRateLimit(env, request, path, nowSec = Math.floor(Date.now() / 1000)) {
  const method = String(request.method || 'GET').toUpperCase();
  const rule = resolveRateLimitRule(method, path);
  if (!rule) {
    return { allowed: true, bypassed: true };
  }
  if (env && env.RATE_LIMIT_ENABLED === 'false') {
    return { allowed: true, bypassed: true };
  }

  const { limit, windowSec } = rule;
  const windowStart = Math.floor(nowSec / windowSec) * windowSec;
  const ip = getClientIp(request);
  const key = `${method}:${path}:${ip}`;

  if (env && env.DB) {
    try {
      const row = await env.DB.prepare(
        `INSERT INTO rate_limits (key, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN rate_limits.window_start < ? THEN 1 ELSE rate_limits.count + 1 END,
           window_start = CASE WHEN rate_limits.window_start < ? THEN ? ELSE rate_limits.window_start END
         RETURNING count, window_start`
      ).bind(key, windowStart, windowStart, windowStart, windowStart).first();

      if (row && typeof row.count === 'number') {
        const count = row.count;
        return {
          allowed: count <= limit,
          limit,
          remaining: Math.max(0, limit - count),
          resetAt: windowStart + windowSec,
          retryAfter: Math.max(1, windowStart + windowSec - nowSec),
          source: 'd1',
        };
      }
    } catch (err) {
      const msg = err && err.message ? err.message : '';
      if (/no such table/i.test(msg)) {
        if (!warnedMissingTable) {
          warnedMissingTable = true;
          console.warn('[RATE_LIMIT] rate_limits table missing; apply migrations/0003_rate_limits.sql');
        }
      } else {
        console.warn('[RATE_LIMIT] D1 check failed, falling back to memory:', msg);
      }
    }
  }

  return checkMemoryBucket(key, windowStart, limit, windowSec, nowSec);
}

export async function pruneExpiredRateLimits(db, nowSec = Math.floor(Date.now() / 1000)) {
  if (!db) return 0;
  try {
    const cutoff = nowSec - 3600;
    const res = await db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(cutoff).run();
    return Number(res?.meta?.changes || 0);
  } catch {
    return 0;
  }
}

export function resetMemoryRateLimitsForTest() {
  memoryBuckets.clear();
}
