#!/usr/bin/env node
/**
 * Cloudflare WAF & Rate Limiting provisioner for AASRA.
 *
 * Usage:
 *   node scripts/setup-cloudflare-waf.mjs                 # Dry run (prints Free + Pro rules)
 *   CLOUDFLARE_API_TOKEN=... node scripts/setup-cloudflare-waf.mjs --status
 *   CLOUDFLARE_API_TOKEN=... node scripts/setup-cloudflare-waf.mjs --apply --plan free
 *   CLOUDFLARE_ZONE_ID=... CLOUDFLARE_API_TOKEN=... node scripts/setup-cloudflare-waf.mjs --apply --plan free
 */

import { CLOUDFLARE_WAF_BLUEPRINT } from '../functions/lib/rate-limit.js';
import { inspectCloudflareWaf, syncCloudflareWaf } from '../functions/lib/cloudflare-waf.js';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const status = args.includes('--status');
const planIdx = args.indexOf('--plan');
const plan = planIdx >= 0 && args[planIdx + 1] === 'pro' ? 'pro' : 'free';

const zoneId = process.env.CLOUDFLARE_ZONE_ID || process.env.CF_ZONE_ID || '';
const domain = process.env.CLOUDFLARE_ZONE_DOMAIN || process.env.PUBLIC_BASE_URL || 'aasra.shop';
const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_WAF_API_TOKEN || '';

async function main() {
  if (!apply && !status) {
    console.log('AASRA Cloudflare WAF & Rate Limiting Blueprint (dry run)\n');
    console.log('--- Free Plan Rate Limiting Rule (10s window, 1 rule quota) ---');
    console.log(JSON.stringify(CLOUDFLARE_WAF_BLUEPRINT.free_rate_limit_rule, null, 2));
    console.log('\n--- Pro Plan Rate Limiting Rules (60s window) ---');
    console.log(JSON.stringify(CLOUDFLARE_WAF_BLUEPRINT.pro_rate_limit_rules, null, 2));
    console.log('\n--- Custom WAF Rules (Free Plan compatible: 3 of 5 rules) ---');
    console.log(JSON.stringify(CLOUDFLARE_WAF_BLUEPRINT.custom_waf_rules, null, 2));
    console.log('\nTo deploy to Cloudflare (Zone ID auto-resolved for aasra.shop if omitted):');
    console.log('  CLOUDFLARE_API_TOKEN=<token> node scripts/setup-cloudflare-waf.mjs --apply --plan free');
    return;
  }

  if (!token) {
    console.error('Error: CLOUDFLARE_API_TOKEN environment variable is required.');
    process.exit(1);
  }

  if (status) {
    const info = await inspectCloudflareWaf({ zoneId, domain, token });
    console.log(JSON.stringify(info, null, 2));
    return;
  }

  const res = await syncCloudflareWaf({ zoneId, domain, token, plan, includeCustomWaf: true });
  console.log(`Synced Cloudflare WAF on zone ${res.zone_id} (${res.plan} plan): ${res.rate_limit_rules_count} rate-limit rule(s), ${res.custom_waf_rules_count} custom WAF rule(s).`);
}

main().catch((err) => {
  console.error('WAF setup failed:', err && err.message ? err.message : err);
  process.exit(1);
});
