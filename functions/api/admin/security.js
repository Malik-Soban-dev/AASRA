/**
 * Admin Security, Rate Limiting & Cloudflare WAF Control API:
 *   GET  /api/admin/security -> Worker rate-limit rules, active D1 buckets, lockouts, audit log, WAF blueprint
 *   POST /api/admin/security -> unlock_ip / prune_limits / apply_waf
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import {
  RATE_LIMIT_RULES,
  CLOUDFLARE_WAF_BLUEPRINT,
  pruneExpiredRateLimits,
} from '../../lib/rate-limit.js';
import { ensureAuditTable, recordAuditEvent } from '../../lib/security.js';
import { inspectCloudflareWaf, syncCloudflareWaf } from '../../lib/cloudflare-waf.js';

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  const nowSec = Math.floor(Date.now() / 1000);
  let activeBuckets = [];
  let lockouts = [];
  let auditLogs = [];

  if (env?.DB) {
    try {
      const rlRes = await env.DB.prepare(
        'SELECT key, window_start, count FROM rate_limits WHERE window_start >= ? ORDER BY count DESC, window_start DESC LIMIT 100'
      ).bind(nowSec - 900).all();
      const rows = (rlRes && rlRes.results) || [];
      for (const r of rows) {
        if (String(r.key || '').startsWith('login_fail:')) {
          lockouts.push({
            key: r.key,
            ip: String(r.key).replace(/^login_fail:/, ''),
            attempts: Number(r.count || 0),
            locked: Number(r.count || 0) >= 5,
            window_start: Number(r.window_start || 0),
            expires_in_sec: Math.max(0, Number(r.window_start || 0) + 900 - nowSec),
          });
        } else {
          activeBuckets.push({
            key: r.key,
            count: Number(r.count || 0),
            window_start: Number(r.window_start || 0),
          });
        }
      }
    } catch {}

    try {
      await ensureAuditTable(env.DB);
      const auRes = await env.DB.prepare(
        'SELECT id, event, actor, ip, detail, created_at FROM admin_audit_log ORDER BY id DESC LIMIT 60'
      ).all();
      auditLogs = (auRes && auRes.results) || [];
    } catch {}
  }

  const zoneId = env?.CLOUDFLARE_ZONE_ID || env?.CF_ZONE_ID || '';
  const cfToken = env?.CLOUDFLARE_API_TOKEN || env?.CF_WAF_API_TOKEN || '';
  const cfConfigured = Boolean(zoneId && cfToken);
  let cfLive = null;
  let cfError = '';
  if (cfConfigured) {
    try {
      cfLive = await inspectCloudflareWaf({ zoneId, token: cfToken });
    } catch (e) {
      cfError = e?.message || 'Unable to fetch Cloudflare WAF state';
    }
  }

  return jsonResponse({
    ok: true,
    worker_rules: Object.entries(RATE_LIMIT_RULES).map(([endpoint, cfg]) => ({
      endpoint,
      limit: cfg.limit,
      window_sec: cfg.windowSec,
    })),
    active_buckets: activeBuckets,
    lockouts,
    audit_logs: auditLogs,
    waf_blueprint: CLOUDFLARE_WAF_BLUEPRINT,
    cloudflare_waf: {
      configured: cfConfigured,
      live: cfLive,
      error: cfError,
    },
  });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400);
  }

  const action = String(body.action || '').trim();

  if (action === 'unlock_ip') {
    const ip = String(body.ip || '').trim();
    if (!ip) return errorResponse('ip required', 400);
    if (env?.DB) {
      await env.DB.prepare('DELETE FROM rate_limits WHERE key = ?').bind(`login_fail:${ip}`).run().catch(() => null);
    }
    await recordAuditEvent(env?.DB, request, 'security_unlock_ip', ip);
    return jsonResponse({ ok: true, unlocked: ip });
  }

  if (action === 'prune_limits') {
    const deleted = await pruneExpiredRateLimits(env?.DB);
    await recordAuditEvent(env?.DB, request, 'security_prune_limits', String(deleted));
    return jsonResponse({ ok: true, deleted });
  }

  if (action === 'apply_waf') {
    const zoneId = env?.CLOUDFLARE_ZONE_ID || env?.CF_ZONE_ID || '';
    const domain = env?.PUBLIC_BASE_URL || 'aasra.shop';
    const cfToken = env?.CLOUDFLARE_API_TOKEN || env?.CF_WAF_API_TOKEN || '';
    if (!cfToken) {
      return errorResponse(
        'Cloudflare WAF API token not configured on Worker (set CLOUDFLARE_API_TOKEN secret with Zone -> Firewall Services:Edit, or run scripts/setup-cloudflare-waf.mjs locally).',
        400,
        'cf_waf_not_configured'
      );
    }
    const plan = body.plan === 'pro' ? 'pro' : 'free';
    try {
      const summary = await syncCloudflareWaf({ zoneId, domain, token: cfToken, plan, includeCustomWaf: true });
      await recordAuditEvent(env?.DB, request, 'security_apply_waf', `${plan}:rl=${summary.rate_limit_rules_count}`);
      return jsonResponse({ ok: true, summary });
    } catch (err) {
      return errorResponse(err?.message || 'Cloudflare WAF sync failed', 502, 'cf_waf_sync_failed');
    }
  }

  return errorResponse('unknown action', 400);
}
