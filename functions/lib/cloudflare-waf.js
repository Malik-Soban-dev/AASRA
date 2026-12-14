/**
 * Cloudflare Zone WAF & Rate Limiting Rulesets sync helper.
 *
 * Manages rules tagged with `ref` starting with `aasra_` inside:
 *  - Phase `http_ratelimit` (Rate Limiting rules — 1 rule on 10s window for Free plan)
 *  - Phase `http_request_firewall_custom` (Custom WAF rules — up to 5 on Free plan)
 *
 * Non-AASRA rules already in the zone are preserved untouched.
 */

import { CLOUDFLARE_WAF_BLUEPRINT } from './rate-limit.js';

const CF_API = 'https://api.cloudflare.com/client/v4';

async function cfJson(url, token, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      ...(init.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const msg = (data.errors || []).map((e) => e.message).filter(Boolean).join('; ') || `Cloudflare API HTTP ${res.status}`;
    if (res.status === 403 || /authentication|permission|unauthorized/i.test(msg)) {
      throw new Error(`${msg} (ensure CLOUDFLARE_API_TOKEN has Zone -> Zone:Read and Zone -> Firewall Services:Edit permissions)`);
    }
    throw new Error(msg);
  }
  return data.result;
}

export async function resolveCloudflareZoneId({ zoneId = '', domain = 'aasra.shop', token }) {
  if (zoneId) return zoneId;
  if (!token) throw new Error('CLOUDFLARE_API_TOKEN is required');
  const cleanHost = String(domain || 'aasra.shop')
    .replace(/^https?:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/^www\./i, '')
    .trim() || 'aasra.shop';
  const zones = await cfJson(`${CF_API}/zones?name=${encodeURIComponent(cleanHost)}&status=active`, token);
  const found = Array.isArray(zones) && zones[0]?.id ? zones[0].id : '';
  if (!found) {
    throw new Error(`Could not auto-resolve Cloudflare Zone ID for "${cleanHost}". Pass CLOUDFLARE_ZONE_ID explicitly.`);
  }
  return found;
}

async function getOrCreatePhaseRuleset(zoneId, token, phase) {
  try {
    return await cfJson(`${CF_API}/zones/${zoneId}/rulesets/phases/${phase}/entrypoint`, token);
  } catch (err) {
    if (!/not found|could not find|10003/i.test(err.message)) throw err;
    return await cfJson(`${CF_API}/zones/${zoneId}/rulesets`, token, {
      method: 'POST',
      body: JSON.stringify({
        name: `AASRA ${phase} ruleset`,
        kind: 'zone',
        phase,
        rules: [],
      }),
    });
  }
}

export async function inspectCloudflareWaf({ zoneId = '', domain = 'aasra.shop', token }) {
  const resolvedZoneId = await resolveCloudflareZoneId({ zoneId, domain, token });
  const [rlSet, customSet] = await Promise.all([
    cfJson(`${CF_API}/zones/${resolvedZoneId}/rulesets/phases/http_ratelimit/entrypoint`, token).catch(() => null),
    cfJson(`${CF_API}/zones/${resolvedZoneId}/rulesets/phases/http_request_firewall_custom/entrypoint`, token).catch(() => null),
  ]);
  return {
    zone_id: resolvedZoneId,
    rate_limit_rules: (rlSet?.rules || []).map((r) => ({ id: r.id, ref: r.ref, description: r.description, enabled: r.enabled !== false, action: r.action })),
    custom_waf_rules: (customSet?.rules || []).map((r) => ({ id: r.id, ref: r.ref, description: r.description, enabled: r.enabled !== false, action: r.action })),
  };
}

export async function syncCloudflareWaf({ zoneId = '', domain = 'aasra.shop', token, plan = 'free', includeCustomWaf = true }) {
  if (!token) {
    throw new Error('CLOUDFLARE_API_TOKEN is required');
  }
  const resolvedZoneId = await resolveCloudflareZoneId({ zoneId, domain, token });

  const targetRlRules = plan === 'pro'
    ? CLOUDFLARE_WAF_BLUEPRINT.pro_rate_limit_rules
    : [CLOUDFLARE_WAF_BLUEPRINT.free_rate_limit_rule];

  // 1. Sync http_ratelimit entrypoint
  const rlEntry = await getOrCreatePhaseRuleset(resolvedZoneId, token, 'http_ratelimit');
  const existingNonAasraRl = (rlEntry.rules || []).filter((r) => !String(r.ref || '').startsWith('aasra_'));
  const mergedRl = [
    ...existingNonAasraRl,
    ...targetRlRules.map((r) => ({
      ref: r.ref,
      description: r.description,
      expression: r.expression,
      action: r.action,
      ratelimit: r.ratelimit,
      enabled: true,
    })),
  ];

  const updatedRl = await cfJson(`${CF_API}/zones/${resolvedZoneId}/rulesets/${rlEntry.id}`, token, {
    method: 'PUT',
    body: JSON.stringify({
      name: rlEntry.name || 'default',
      description: rlEntry.description || 'AASRA WAF Rate Limiting',
      rules: mergedRl,
    }),
  });

  // 2. Sync http_request_firewall_custom entrypoint (Free plan allows up to 5 rules)
  let updatedCustom = null;
  if (includeCustomWaf) {
    const customEntry = await getOrCreatePhaseRuleset(resolvedZoneId, token, 'http_request_firewall_custom');
    const existingNonAasraCustom = (customEntry.rules || []).filter((r) => !String(r.ref || '').startsWith('aasra_'));
    const mergedCustom = [
      ...existingNonAasraCustom,
      ...CLOUDFLARE_WAF_BLUEPRINT.custom_waf_rules.map((r) => ({
        ref: r.ref,
        description: r.description,
        expression: r.expression,
        action: r.action,
        enabled: true,
      })),
    ];
    updatedCustom = await cfJson(`${CF_API}/zones/${resolvedZoneId}/rulesets/${customEntry.id}`, token, {
      method: 'PUT',
      body: JSON.stringify({
        name: customEntry.name || 'default',
        description: customEntry.description || 'AASRA Custom WAF Rules',
        rules: mergedCustom,
      }),
    });
  }

  return {
    zone_id: resolvedZoneId,
    plan,
    rate_limit_rules_count: (updatedRl?.rules || []).length,
    custom_waf_rules_count: (updatedCustom?.rules || []).length,
  };
}
