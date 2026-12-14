/**
 * Brevo Contacts CRM sync helper.
 * Automatically pushes newsletter subscribers to Brevo Contacts (`POST /v3/contacts`)
 * using `BREVO_API_KEY`, failing open so storefront signups never break on CRM outages.
 */

import { getProviderKeys } from './email-settings.js';
import { isValidEmail } from './validation.js';

function resolveListIds(env, listId) {
  const candidate = Number(listId || env?.BREVO_LIST_ID || 0);
  return Number.isInteger(candidate) && candidate > 0 ? [candidate] : null;
}

export async function syncBrevoContact(env, { email, source = 'website', listId = null } = {}) {
  const safeEnv = env || {};
  const { brevoKey } = getProviderKeys(safeEnv);
  if (!brevoKey) {
    return { ok: false, skipped: true, reason: 'brevo_not_configured' };
  }
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (!isValidEmail(cleanEmail)) {
    return { ok: false, error: 'invalid_email' };
  }

  const listIds = resolveListIds(safeEnv, listId);
  const payload = {
    email: cleanEmail,
    updateEnabled: true,
    attributes: {
      SOURCE: String(source || 'website').trim().slice(0, 60) || 'website',
    },
    ...(listIds ? { listIds } : {}),
  };

  try {
    const resp = await fetch('https://api.brevo.com/v3/contacts', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });

    // Brevo returns 201 on create, 204 on updateEnabled
    if (resp.ok || resp.status === 204) {
      const data = resp.status === 204 ? {} : await resp.json().catch(() => ({}));
      return { ok: true, status: resp.status, id: data?.id || null };
    }
    const errText = await resp.text().catch(() => '');
    return {
      ok: false,
      status: resp.status,
      error: `brevo_contacts_${resp.status}`,
      detail: errText.replace(/\s+/g, ' ').trim().slice(0, 160),
    };
  } catch {
    return { ok: false, status: 0, error: 'brevo_contacts_network_error' };
  }
}

export async function syncBrevoContactsBatch(env, rows = [], { listId = null } = {}) {
  const seen = new Set();
  const targets = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const email = String(typeof r === 'string' ? r : r?.email || '').trim().toLowerCase();
    if (!email || seen.has(email) || !isValidEmail(email)) continue;
    seen.add(email);
    targets.push({ email, source: typeof r === 'object' ? (r.source || 'website') : 'website' });
  }

  let synced = 0;
  let failed = 0;
  let lastError = '';
  const chunkSize = 5;

  for (let i = 0; i < targets.length; i += chunkSize) {
    const chunk = targets.slice(i, i + chunkSize);
    const results = await Promise.all(
      chunk.map((item) => syncBrevoContact(env, { email: item.email, source: item.source, listId }))
    );
    for (const r of results) {
      if (r.ok) synced++;
      else {
        failed++;
        if (r.error && !lastError) lastError = r.detail ? `${r.error}: ${r.detail}` : r.error;
      }
    }
  }

  return {
    ok: synced > 0 || targets.length === 0,
    total: targets.length,
    synced,
    failed,
    ...(lastError ? { error: lastError } : {}),
  };
}
