/**
 * Cloudflare Zone WAF & Rate Limiting Rulesets sync helper.
 *
 * Manages rules tagged with `ref` starting with `aasra_` inside:
 *  - Phase `http_ratelimit` (Rate Limiting rules)
 *  - Phase `http_request_firewall_custom` (Custom WAF rules)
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
    throw new Error(msg);
  }
  return data.result;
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

export async function inspectCloudflareWaf({ zoneId, token }) {
  const [rlSet, customSet] = await Promise.all([
    cfJson(`${CF_API}/zones/${zoneId}/rulesets/phases/http_ratelimit/entrypoint`, token).catch(() => null),
    cfJson(`${CF_API}/zones/${zoneId}/rulesets/phases/http_request_firewall_custom/entrypoint`, token).catch(() => null),
  ]);
  return {
    rate_limit_rules: (rlSet?.rules || []).map((r) => ({ id: r.id, ref: r.ref, description: r.description, enabled: r.enabled !== false, action: r.action })),
    custom_waf_rules: (customSet?.rules || []).map((r) => ({ id: r.id, ref: r.ref, description: r.description, enabled: r.enabled !== false, action: r.action })),
  };
}

export async function syncCloudflareWaf({ zoneId, token, plan = 'free', includeCustomWaf = true }) {
  if (!zoneId || !token) {
    throw new Error('CLOUDFLARE_ZONE_ID and CLOUDFLARE_API_TOKEN are required');
  }

  const targetRlRules = plan === 'pro'
    ? CLOUDFLARE_WAF_BLUEPRINT.pro_rate_limit_rules
    : [CLOUDFLARE_WAF_BLUEPRINT.free_rate_limit_rule];

  // 1. Sync http_ratelimit entrypoint
  const rlEntry = await getOrCreatePhaseRuleset(zoneId, token, 'http_ratelimit');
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

  const updatedRl = await cfJson(`${CF_API}/zones/${zoneId}/rulesets/${rlEntry.id}`, token, {
    method: 'PUT',
    body: JSON.stringify({
      name: rlEntry.name || 'default',
      description: rlEntry.description || 'AASRA WAF Rate Limiting',
      rules: mergedRl,
    }),
  });

  // 2. Sync http_request_firewall_custom entrypoint (Free plan allows 5 rules)
  let updatedCustom = null;
  if (includeCustomWaf) {
    const customEntry = await getOrCreatePhaseRuleset(zoneId, token, 'http_request_firewall_custom');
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
    updatedCustom = await cfJson(`${CF_API}/zones/${zoneId}/rulesets/${customEntry.id}`, token, {
      method: 'PUT',
      body: JSON.stringify({
        name: customEntry.name || 'default',
        description: customEntry.description || 'AASRA Custom WAF Rules',
        rules: mergedCustom,
      }),
    });
  }

  return {
    plan,
    rate_limit_rules_count: (updatedRl?.rules || []).length,
    custom_waf_rules_count: (updatedCustom?.rules || []).length,
  };
}
