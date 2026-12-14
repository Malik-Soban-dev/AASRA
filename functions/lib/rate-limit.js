/**
 * Worker-side per-IP fixed-window rate limiting (Cloudflare Free plan friendly).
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
  'GET:/api/pages': { limit: 120, windowSec: 60 },
  'GET:/api/cart-session': { limit: 60, windowSec: 60 },
  'POST:/api/cart-session': { limit: 30, windowSec: 60 },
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
  'POST:/api/stock-alert': { limit: 10, windowSec: 60 },
  'GET:/api/admin/reviews': { limit: 60, windowSec: 60 },
  'POST:/api/admin/reviews': { limit: 30, windowSec: 60 },
  'GET:/api/admin/stock-alerts': { limit: 60, windowSec: 60 },
  'POST:/api/admin/stock-alerts': { limit: 30, windowSec: 60 },
  'GET:/api/admin/emails': { limit: 60, windowSec: 60 },
  'POST:/api/admin/emails': { limit: 30, windowSec: 60 },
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
    retryAfter: Math.max(1, windowStart + windowSec - nowSec),
    source: 'memory',
  };
}

export async function checkRateLimit(env, request, path, nowSec = Math.floor(Date.now() / 1000)) {
  const method = String(request.method || 'GET').toUpperCase();
  const rule = RATE_LIMIT_RULES[`${method}:${path}`];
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

export function resetMemoryRateLimitsForTest() {
  memoryBuckets.clear();
}
