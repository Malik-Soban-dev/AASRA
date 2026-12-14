/**
 * WhatsApp Notification Control Center & Dual-Channel Dispatcher:
 *  - Supports Meta WhatsApp Cloud API (free service window + official Meta utility templates)
 *    and Brevo WhatsApp API (reusing BREVO_API_KEY)
 *  - Per-event toggles + editable Meta template names + message mode (template or text)
 *  - Configurable recovery timing (incomplete checkout & abandoned bag delays)
 *  - D1 idempotency via `notification_log` + PII-masked delivery logs in `whatsapp_logs`
 */

import { normalizePhone } from './validation.js';

export const WHATSAPP_SETTINGS_ID = 'default';

export const WHATSAPP_NOTIFICATIONS = [
  { key: 'customer_order_paid', label: 'Order confirmed / paid', recipientType: 'Customer', desc: 'Sent on WhatsApp immediately when payment is confirmed.' },
  { key: 'customer_shipped', label: 'Order shipped + tracking', recipientType: 'Customer', desc: 'Sent with courier name and tracking number when dispatched.' },
  { key: 'customer_delivered', label: 'Order delivered', recipientType: 'Customer', desc: 'Sent when an order is marked delivered.' },
  { key: 'customer_cancelled', label: 'Order cancelled', recipientType: 'Customer', desc: 'Sent if an order is cancelled with reason and refund note.' },
  { key: 'customer_refunded', label: 'Refund issued', recipientType: 'Customer', desc: 'Sent when a refund is issued in admin.' },
  { key: 'customer_incomplete_order', label: 'Complete your order reminder', recipientType: 'Customer', desc: 'Automated WhatsApp nudge when a checkout payment stays pending.' },
  { key: 'customer_abandoned_cart', label: 'Abandoned bag reminder', recipientType: 'Customer', desc: 'Automated WhatsApp reminder with a 1-click bag recovery link.' },
  { key: 'customer_balance_reminder', label: 'Balance due reminder', recipientType: 'Customer', desc: 'Automated reminder for deposit orders with remaining balance.' },
  { key: 'customer_stock_alert', label: 'Back-in-stock alert', recipientType: 'Customer', desc: 'Sent when restock notifications are dispatched from admin.' },
  { key: 'admin_new_order', label: 'New order (Admin alert)', recipientType: 'Admin', desc: 'Instant WhatsApp alert to admin phone(s) when a paid order arrives.' },
];

export const DEFAULT_WHATSAPP_SETTINGS = {
  enabled: false,
  provider: 'meta', // 'meta' | 'brevo' | 'none'
  message_mode: 'template', // 'template' | 'text'
  template_lang: 'en',
  phone_number_id: '',
  access_token: '',
  sender_number: '',
  admin_phones: '',
  recovery: {
    incomplete_enabled: true,
    incomplete_delay_mins: 30,
    cart_enabled: true,
    cart_delay_mins: 30,
  },
  notifications: {
    customer_order_paid: true,
    customer_shipped: true,
    customer_delivered: true,
    customer_cancelled: true,
    customer_refunded: true,
    customer_incomplete_order: true,
    customer_abandoned_cart: true,
    customer_balance_reminder: true,
    customer_stock_alert: true,
    admin_new_order: true,
  },
  templates: {
    customer_order_paid: 'aasra_order_confirmed',
    customer_shipped: 'aasra_order_shipped',
    customer_delivered: 'aasra_order_delivered',
    customer_cancelled: 'aasra_order_cancelled',
    customer_refunded: 'aasra_order_refunded',
    customer_incomplete_order: 'aasra_complete_order',
    customer_abandoned_cart: 'aasra_abandoned_cart',
    customer_balance_reminder: 'aasra_balance_reminder',
    customer_stock_alert: 'aasra_back_in_stock',
    admin_new_order: 'aasra_admin_new_order',
  },
};

const VALID_PROVIDERS = new Set(['meta', 'brevo', 'none']);
const VALID_MODES = new Set(['template', 'text']);

function cleanStr(val, max = 180) {
  return String(val == null ? '' : val).trim().slice(0, max);
}

function cleanTemplateName(val, fallback) {
  const s = String(val || '').trim().toLowerCase().replace(/[^a-z0-9_]/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  return s || fallback;
}

export function toWhatsAppRecipient(phone) {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  const pk = normalizePhone(raw);
  if (pk && /^03\d{9}$/.test(pk)) return `92${pk.slice(1)}`;
  const digits = raw.replace(/\D/g, '');
  if (digits.startsWith('00')) return digits.slice(2);
  if (digits.length >= 10 && digits.length <= 15) return digits;
  return '';
}

export function parseAdminPhones(raw) {
  return String(raw || '')
    .split(/[\n,;]+/)
    .map((s) => toWhatsAppRecipient(s))
    .filter(Boolean)
    .slice(0, 8);
}

export function maskPhone(phone) {
  const d = String(phone || '').replace(/\D/g, '');
  if (d.length <= 6) return '***';
  return `${d.slice(0, 4)}***${d.slice(-4)}`;
}

export function normalizeWhatsAppSettings(raw, existingSaved = null) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const def = DEFAULT_WHATSAPP_SETTINGS;
  const prov = VALID_PROVIDERS.has(src.provider) ? src.provider : def.provider;
  const mode = VALID_MODES.has(src.message_mode) ? src.message_mode : def.message_mode;
  const keepToken = src.access_token === '__KEEP__' || src.access_token === undefined;
  const nextToken = keepToken
    ? cleanStr(existingSaved?.access_token || '', 512)
    : cleanStr(src.access_token, 512);

  const notifications = {};
  const templates = {};
  for (const n of WHATSAPP_NOTIFICATIONS) {
    notifications[n.key] = src.notifications && Object.prototype.hasOwnProperty.call(src.notifications, n.key)
      ? Boolean(src.notifications[n.key])
      : def.notifications[n.key];
    templates[n.key] = cleanTemplateName(src.templates?.[n.key], def.templates[n.key]);
  }

  const incDelay = Number(src.recovery?.incomplete_delay_mins);
  const cartDelay = Number(src.recovery?.cart_delay_mins);

  return {
    enabled: Boolean(src.enabled),
    provider: prov,
    message_mode: mode,
    template_lang: cleanStr(src.template_lang || def.template_lang, 16) || 'en',
    phone_number_id: cleanStr(src.phone_number_id, 64),
    access_token: nextToken,
    sender_number: toWhatsAppRecipient(src.sender_number || '') || cleanStr(src.sender_number, 32),
    admin_phones: cleanStr(src.admin_phones, 300),
    recovery: {
      incomplete_enabled: src.recovery?.incomplete_enabled !== undefined ? Boolean(src.recovery.incomplete_enabled) : true,
      incomplete_delay_mins: Number.isFinite(incDelay) ? Math.min(1440, Math.max(5, Math.round(incDelay))) : 30,
      cart_enabled: src.recovery?.cart_enabled !== undefined ? Boolean(src.recovery.cart_enabled) : true,
      cart_delay_mins: Number.isFinite(cartDelay) ? Math.min(1440, Math.max(5, Math.round(cartDelay))) : 30,
    },
    notifications,
    templates,
  };
}

export function sanitizeWhatsAppSettingsForClient(settings, env = {}) {
  const s = settings || DEFAULT_WHATSAPP_SETTINGS;
  const hasSavedToken = Boolean(s.access_token);
  const hasEnvToken = Boolean(env?.WHATSAPP_ACCESS_TOKEN);
  return {
    ...s,
    access_token: '',
    has_saved_token: hasSavedToken,
    has_env_token: hasEnvToken,
  };
}

export async function ensureWhatsAppTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS whatsapp_settings (
        id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS whatsapp_logs (
        id TEXT PRIMARY KEY,
        event_key TEXT NOT NULL,
        provider TEXT NOT NULL,
        to_phone_masked TEXT NOT NULL,
        status TEXT NOT NULL,
        error TEXT,
        created_at TEXT NOT NULL
      )`
    ).run();
  } catch {}
}

export async function getWhatsAppSettings(db) {
  if (!db) return normalizeWhatsAppSettings({});
  try {
    await ensureWhatsAppTables(db);
    const row = await db
      .prepare('SELECT settings_json FROM whatsapp_settings WHERE id = ?')
      .bind(WHATSAPP_SETTINGS_ID)
      .first();
    if (!row || !row.settings_json) return normalizeWhatsAppSettings({});
    return normalizeWhatsAppSettings(JSON.parse(row.settings_json));
  } catch {
    return normalizeWhatsAppSettings({});
  }
}

export async function saveWhatsAppSettings(db, raw) {
  await ensureWhatsAppTables(db);
  const existing = await getWhatsAppSettings(db);
  const clean = normalizeWhatsAppSettings(raw, existing);
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO whatsapp_settings (id, settings_json, updated_at)
     VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
  ).bind(WHATSAPP_SETTINGS_ID, JSON.stringify(clean), now).run();
  return clean;
}

export async function getWhatsAppLogs(db, limit = 30) {
  if (!db) return [];
  try {
    await ensureWhatsAppTables(db);
    const res = await db
      .prepare('SELECT id, event_key, provider, to_phone_masked, status, error, created_at FROM whatsapp_logs ORDER BY created_at DESC LIMIT ?')
      .bind(Math.min(100, Math.max(1, Number(limit) || 30)))
      .all();
    return res?.results || [];
  } catch {
    return [];
  }
}

export function getWhatsAppProviderStatus(env, settings = null) {
  const hasMetaEnv = Boolean(env?.WHATSAPP_ACCESS_TOKEN && env?.WHATSAPP_PHONE_NUMBER_ID);
  const hasMetaSaved = Boolean(settings?.access_token && settings?.phone_number_id);
  const hasBrevo = Boolean(env?.BREVO_API_KEY && (settings?.sender_number || env?.WHATSAPP_SENDER_NUMBER));
  return {
    meta_configured: hasMetaEnv || hasMetaSaved,
    meta_via: hasMetaEnv ? 'worker_secret' : (hasMetaSaved ? 'admin_settings' : 'none'),
    brevo_configured: hasBrevo,
  };
}

function moneyPkr(n) {
  return `PKR ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;
}

export function buildWhatsAppMessage(eventKey, data = {}, env = {}) {
  const baseUrl = (env?.PUBLIC_BASE_URL || 'https://aasra.shop').replace(/\/$/, '');
  const order = data.order || {};
  const cart = data.cart || {};
  const name = order.customer_name || cart.customer_name || data.name || 'there';
  const orderId = order.id || data.orderId || 'AAS-ORDER';
  const total = moneyPkr(order.total || data.amount || cart.subtotal || 0);

  switch (eventKey) {
    case 'customer_order_paid':
      return {
        text: `Assalam-o-Alaikum ${name}! Thank you for your AASRA order ${orderId} (${total}). Your payment is confirmed and your handloom piece(s) are now being prepared. Track anytime: ${baseUrl}/order-lookup`,
        params: [name, orderId, total, `${baseUrl}/order-lookup`],
      };
    case 'customer_shipped': {
      const courier = order.courier || data.courier || 'TCS';
      const tracking = order.tracking_number || data.tracking || 'Pending';
      return {
        text: `Good news ${name}! Your AASRA order ${orderId} has been dispatched via ${courier}. Tracking #: ${tracking}. Lookup status: ${baseUrl}/order-lookup`,
        params: [name, orderId, courier, tracking],
      };
    }
    case 'customer_delivered':
      return {
        text: `Assalam-o-Alaikum ${name}, your AASRA order ${orderId} has been delivered! We hope you love your handloom piece(s). Returns/exchanges within 7 days: ${baseUrl}/return-policy`,
        params: [name, orderId, `${baseUrl}/return-policy`],
      };
    case 'customer_cancelled': {
      const reason = data.reason ? ` Reason: ${data.reason}.` : '';
      return {
        text: `Hello ${name}, your AASRA order ${orderId} has been cancelled.${reason} Any paid amount is refunded per ${baseUrl}/return-policy.`,
        params: [name, orderId, data.reason || 'Cancelled as requested'],
      };
    }
    case 'customer_refunded':
      return {
        text: `Hello ${name}, a refund of ${moneyPkr(data.amount || order.total)} has been issued for AASRA order ${orderId}. It will reflect on your original payment method per your bank's timeline.`,
        params: [name, moneyPkr(data.amount || order.total), orderId],
      };
    case 'customer_balance_reminder':
      return {
        text: `Reminder: Your AASRA order ${orderId} has a remaining balance of ${moneyPkr(order.balance_amount || data.amount)}. Complete payment here: ${baseUrl}/order-lookup`,
        params: [name, orderId, moneyPkr(order.balance_amount || data.amount), `${baseUrl}/order-lookup`],
      };
    case 'customer_incomplete_order':
      return {
        text: `Assalam-o-Alaikum ${name}, your AASRA order ${orderId} (${total}) is still waiting for payment. Handloom pieces are small-batch — resume anytime at ${baseUrl}/order-lookup`,
        params: [name, orderId, total, `${baseUrl}/order-lookup`],
      };
    case 'customer_abandoned_cart': {
      const recoverUrl = `${baseUrl}/cart?recover=${encodeURIComponent(cart.token || data.token || '')}`;
      return {
        text: `Assalam-o-Alaikum ${name}, you left handloom piece(s) (${total}) in your AASRA bag. Restore your bag in one tap before small-batch stock runs out: ${recoverUrl}`,
        params: [name, total, recoverUrl],
      };
    }
    case 'customer_stock_alert': {
      const prod = data.product_name || 'Your requested AASRA piece';
      const itemUrl = `${baseUrl}${data.product_url || '/shop'}`;
      return {
        text: `Back in stock at AASRA! ${prod} is now available again in limited handwoven quantities. Shop now: ${itemUrl}`,
        params: [prod, itemUrl],
      };
    }
    case 'admin_new_order':
      return {
        text: `New Paid Order ${orderId}: ${name} (${order.city || 'Pakistan'}) — ${total}. View in Admin: ${baseUrl}/admin`,
        params: [orderId, name, order.city || 'Pakistan', total],
      };
    default:
      return {
        text: `AASRA update for ${orderId}: ${baseUrl}/order-lookup`,
        params: [orderId, `${baseUrl}/order-lookup`],
      };
  }
}

async function claimWhatsAppIdempotency(db, key) {
  if (!db || !key) return true;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS notification_log (
        idempotency_key TEXT PRIMARY KEY,
        event_key TEXT NOT NULL,
        recipient_domain TEXT,
        provider TEXT,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    ).run();
    const res = await db.prepare(
      `INSERT OR IGNORE INTO notification_log (idempotency_key, event_key, recipient_domain, provider, status, created_at)
       VALUES (?, ?, ?, 'whatsapp', 'sending', ?)`
    ).bind(`wa:${key}`, 'whatsapp', 'wa', new Date().toISOString()).run();
    return Boolean(res?.meta?.changes > 0);
  } catch {
    return true;
  }
}

async function recordWhatsAppLog(db, { eventKey, provider, toPhone, status, error = '' }) {
  if (!db) return;
  try {
    await ensureWhatsAppTables(db);
    await db.prepare(
      'INSERT INTO whatsapp_logs (id, event_key, provider, to_phone_masked, status, error, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).bind(
      `wal-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      String(eventKey || 'unknown').slice(0, 64),
      String(provider || 'none').slice(0, 32),
      maskPhone(toPhone),
      String(status || 'failed').slice(0, 24),
      String(error || '').slice(0, 300),
      new Date().toISOString()
    ).run();
  } catch {}
}

export async function sendWhatsAppNotification(env, {
  to,
  eventKey,
  data = {},
  textOverride = '',
  idempotencyKey = '',
  force = false,
  settings = null,
} = {}) {
  const db = env?.DB || null;
  const s = settings || (db ? await getWhatsAppSettings(db) : normalizeWhatsAppSettings({}));

  if (!force) {
    if (!s.enabled || s.provider === 'none') {
      return { ok: false, skipped: 'whatsapp_disabled' };
    }
    if (eventKey && s.notifications && s.notifications[eventKey] === false) {
      return { ok: false, skipped: 'notification_disabled', eventKey };
    }
  }

  const recipient = toWhatsAppRecipient(to);
  if (!recipient) {
    return { ok: false, skipped: 'invalid_phone' };
  }

  if (idempotencyKey && !force) {
    const claimed = await claimWhatsAppIdempotency(db, idempotencyKey);
    if (!claimed) {
      return { ok: true, skipped: 'already_sent', eventKey };
    }
  }

  const built = buildWhatsAppMessage(eventKey, data, env);
  const textBody = textOverride || built.text;
  const provider = s.provider === 'brevo' ? 'brevo' : 'meta';

  if (provider === 'meta') {
    const token = env?.WHATSAPP_ACCESS_TOKEN || s.access_token || '';
    const phoneId = env?.WHATSAPP_PHONE_NUMBER_ID || s.phone_number_id || '';
    if (!token || !phoneId) {
      await recordWhatsAppLog(db, { eventKey, provider: 'meta', toPhone: recipient, status: 'failed', error: 'whatsapp_provider_not_configured' });
      return { ok: false, error: 'whatsapp_provider_not_configured', provider: 'meta' };
    }

    const templateName = s.templates?.[eventKey] || DEFAULT_WHATSAPP_SETTINGS.templates[eventKey] || 'aasra_update';
    const payload = s.message_mode === 'text'
      ? {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: recipient,
          type: 'text',
          text: { preview_url: true, body: textBody },
        }
      : {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: recipient,
          type: 'template',
          template: {
            name: templateName,
            language: { code: s.template_lang || 'en' },
            components: built.params.length
              ? [{
                  type: 'body',
                  parameters: built.params.map((p) => ({ type: 'text', text: String(p).slice(0, 500) })),
                }]
              : [],
          },
        };

    try {
      const res = await fetch(`https://graph.facebook.com/v21.0/${encodeURIComponent(phoneId)}/messages`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });
      const rawText = await res.text();
      if (!res.ok) {
        await recordWhatsAppLog(db, { eventKey, provider: 'meta', toPhone: recipient, status: 'failed', error: rawText });
        return { ok: false, error: 'meta_api_error', detail: rawText.slice(0, 300), provider: 'meta' };
      }
      await recordWhatsAppLog(db, { eventKey, provider: 'meta', toPhone: recipient, status: 'sent' });
      return { ok: true, provider: 'meta', recipient_masked: maskPhone(recipient) };
    } catch (err) {
      const msg = err?.message || 'network_error';
      await recordWhatsAppLog(db, { eventKey, provider: 'meta', toPhone: recipient, status: 'failed', error: msg });
      return { ok: false, error: 'meta_network_error', detail: msg, provider: 'meta' };
    }
  }

  // Brevo WhatsApp fallback
  const brevoKey = env?.BREVO_API_KEY || '';
  const senderNumber = s.sender_number || env?.WHATSAPP_SENDER_NUMBER || '';
  if (!brevoKey || !senderNumber) {
    await recordWhatsAppLog(db, { eventKey, provider: 'brevo', toPhone: recipient, status: 'failed', error: 'brevo_whatsapp_not_configured' });
    return { ok: false, error: 'whatsapp_provider_not_configured', provider: 'brevo' };
  }

  try {
    const res = await fetch('https://api.brevo.com/v3/whatsapp/sendMessage', {
      method: 'POST',
      headers: {
        'api-key': brevoKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        senderNumber,
        contactNumbers: [recipient],
        text: textBody,
      }),
    });
    const rawText = await res.text();
    if (!res.ok) {
      await recordWhatsAppLog(db, { eventKey, provider: 'brevo', toPhone: recipient, status: 'failed', error: rawText });
      return { ok: false, error: 'brevo_wa_error', detail: rawText.slice(0, 300), provider: 'brevo' };
    }
    await recordWhatsAppLog(db, { eventKey, provider: 'brevo', toPhone: recipient, status: 'sent' });
    return { ok: true, provider: 'brevo', recipient_masked: maskPhone(recipient) };
  } catch (err) {
    const msg = err?.message || 'network_error';
    await recordWhatsAppLog(db, { eventKey, provider: 'brevo', toPhone: recipient, status: 'failed', error: msg });
    return { ok: false, error: 'brevo_wa_network_error', detail: msg, provider: 'brevo' };
  }
}
