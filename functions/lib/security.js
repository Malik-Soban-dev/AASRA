/**
 * Security hardening utilities:
 *  - Persistent admin audit log (`admin_audit_log`)
 *  - Brute-force login lockout (5 failures -> 15 min lockout per IP)
 *  - Cryptographic CSP nonce generation & header builder
 */

import { getClientIp } from './rate-limit.js';

const LOGIN_LOCK_LIMIT = 5;
const LOGIN_LOCK_WINDOW_SEC = 900; // 15 minutes
const memoryLoginFailures = new Map();

export async function ensureAuditTable(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS admin_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'admin',
        ip TEXT NOT NULL DEFAULT '',
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
  } catch {}
}

export async function recordAuditEvent(db, request, event, detail = '') {
  if (!db) return;
  try {
    await ensureAuditTable(db);
    const ip = request ? getClientIp(request) : 'system';
    const cfUser = request?.headers?.get('Cf-Access-Authenticated-User-Email') || '';
    const actor = cfUser ? `cf:${cfUser.slice(0, 120)}` : 'admin-key';
    await db.prepare(
      `INSERT INTO admin_audit_log (event, actor, ip, detail, created_at)
       VALUES (?, ?, ?, ?, datetime('now'))`
    ).bind(String(event || 'event').slice(0, 60), actor, String(ip).slice(0, 64), String(detail || '').slice(0, 240)).run();
  } catch {}
}

export async function checkLoginLockout(env, request, nowSec = Math.floor(Date.now() / 1000)) {
  const ip = getClientIp(request);
  const key = `login_fail:${ip}`;
  if (env && env.DB) {
    try {
      const row = await env.DB.prepare(
        'SELECT count, window_start FROM rate_limits WHERE key = ?'
      ).bind(key).first();
      if (row && typeof row.count === 'number') {
        const elapsed = nowSec - Number(row.window_start || 0);
        if (elapsed < LOGIN_LOCK_WINDOW_SEC && row.count >= LOGIN_LOCK_LIMIT) {
          return { locked: true, retryAfter: Math.max(1, LOGIN_LOCK_WINDOW_SEC - elapsed), attempts: row.count };
        }
        return { locked: false, attempts: elapsed < LOGIN_LOCK_WINDOW_SEC ? row.count : 0 };
      }
    } catch {}
  }
  const mem = memoryLoginFailures.get(key);
  if (mem && nowSec - mem.windowStart < LOGIN_LOCK_WINDOW_SEC) {
    if (mem.count >= LOGIN_LOCK_LIMIT) {
      return { locked: true, retryAfter: Math.max(1, LOGIN_LOCK_WINDOW_SEC - (nowSec - mem.windowStart)), attempts: mem.count };
    }
    return { locked: false, attempts: mem.count };
  }
  return { locked: false, attempts: 0 };
}

export async function recordLoginFailure(env, request, nowSec = Math.floor(Date.now() / 1000)) {
  const ip = getClientIp(request);
  const key = `login_fail:${ip}`;
  if (env && env.DB) {
    try {
      const cutoff = nowSec - LOGIN_LOCK_WINDOW_SEC;
      const row = await env.DB.prepare(
        `INSERT INTO rate_limits (key, window_start, count)
         VALUES (?, ?, 1)
         ON CONFLICT(key) DO UPDATE SET
           count = CASE WHEN rate_limits.window_start <= ? THEN 1 ELSE rate_limits.count + 1 END,
           window_start = CASE WHEN rate_limits.window_start <= ? THEN ? ELSE rate_limits.window_start END
         RETURNING count, window_start`
      ).bind(key, nowSec, cutoff, cutoff, nowSec).first();
      if (row && typeof row.count === 'number') {
        return { count: row.count, locked: row.count >= LOGIN_LOCK_LIMIT };
      }
    } catch {}
  }
  const existing = memoryLoginFailures.get(key);
  if (!existing || nowSec - existing.windowStart >= LOGIN_LOCK_WINDOW_SEC) {
    memoryLoginFailures.set(key, { windowStart: nowSec, count: 1 });
    return { count: 1, locked: false };
  }
  existing.count += 1;
  return { count: existing.count, locked: existing.count >= LOGIN_LOCK_LIMIT };
}

export async function clearLoginFailures(env, request) {
  const ip = getClientIp(request);
  const key = `login_fail:${ip}`;
  memoryLoginFailures.delete(key);
  if (env && env.DB) {
    try {
      await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(key).run();
    } catch {}
  }
}

export function resetMemoryLoginLockoutsForTest() {
  memoryLoginFailures.clear();
}

export function generateCspNonce() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function buildStrictCsp(nonce, { isAdmin = false } = {}) {
  const analyticsScripts = isAdmin
    ? ''
    : ' https://www.googletagmanager.com https://connect.facebook.net https://analytics.tiktok.com';
  const analyticsConnect = isAdmin
    ? ''
    : ' https://www.google-analytics.com https://analytics.google.com https://www.googletagmanager.com https://www.facebook.com https://connect.facebook.net https://analytics.tiktok.com';
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com${analyticsScripts}`,
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https:",
    "media-src 'self' https:",
    `connect-src 'self' https://challenges.cloudflare.com${analyticsConnect}`,
    "frame-src 'self' https://challenges.cloudflare.com",
    `frame-ancestors ${isAdmin ? "'none'" : "'self'"}`,
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
  ].join('; ') + ';';
}
