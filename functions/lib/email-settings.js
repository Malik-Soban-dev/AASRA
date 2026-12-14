/**
 * D1 persistence & normalization for Email Control Center:
 *  - Primary + Backup provider routing (Resend primary -> Brevo backup by default)
 *  - Per-notification toggles & admin alert recipients
 *  - Branded email template customization (logo, colors, font, footer)
 *  - PII-safe delivery logs (domain + provider + failover status only)
 */

export const EMAIL_SETTINGS_ID = 'default';

export const EMAIL_NOTIFICATIONS = [
  { key: 'admin_new_order', label: 'New order (Admin alert)', recipientType: 'Admin', desc: 'Sent to admin alert email(s) when an order payment is confirmed.' },
  { key: 'admin_cancelled_order', label: 'Cancelled / Stock-short order (Admin alert)', recipientType: 'Admin', desc: 'Sent to admin alert email(s) when stock runs short after payment.' },
  { key: 'customer_order_paid', label: 'Order paid / payment receipt', recipientType: 'Customer', desc: 'Itemized receipt and invoice link sent when payment completes.' },
  { key: 'customer_shipped', label: 'Order shipped', recipientType: 'Customer', desc: 'Sent when an order is marked shipped with courier & tracking number.' },
  { key: 'customer_delivered', label: 'Order delivered', recipientType: 'Customer', desc: 'Sent when an order is marked delivered.' },
  { key: 'customer_cancelled', label: 'Order cancelled', recipientType: 'Customer', desc: 'Sent when an order is cancelled with reason and refund policy link.' },
  { key: 'customer_refunded', label: 'Refunded order', recipientType: 'Customer', desc: 'Sent when a refund is issued in admin.' },
  { key: 'customer_balance_reminder', label: 'Balance reminder', recipientType: 'Customer', desc: 'Automated balance reminder for deposit orders.' },
  { key: 'customer_incomplete_order', label: 'Incomplete checkout reminder', recipientType: 'Customer', desc: 'Automated "Complete your order" email if checkout payment is still pending.' },
  { key: 'customer_abandoned_cart', label: 'Abandoned bag reminder', recipientType: 'Customer', desc: 'Automated "Left pieces in your bag" email with a 1-click bag restore link.' },
  { key: 'customer_stock_alert', label: 'Back-in-stock alert', recipientType: 'Customer', desc: 'Sent when restock emails are dispatched from Reviews & Alerts.' },
  { key: 'customer_contact_ack', label: 'Contact form auto-reply', recipientType: 'Customer', desc: 'Confirmation email sent after submitting the Contact form.' },
];

export const DEFAULT_EMAIL_SETTINGS = {
  providers: {
    primary: 'resend',
    backup: 'brevo',
    auto_failover: true,
  },
  sender: {
    from_name: '',
    from_email: '',
    reply_to_name: '',
    reply_to_email: '',
  },
  admin_recipients: '',
  notifications: {
    admin_new_order: true,
    admin_cancelled_order: true,
    customer_order_paid: true,
    customer_shipped: true,
    customer_delivered: true,
    customer_cancelled: true,
    customer_refunded: true,
    customer_balance_reminder: true,
    customer_incomplete_order: true,
    customer_abandoned_cart: true,
    customer_stock_alert: true,
    customer_contact_ack: true,
  },
  template: {
    logo_url: '',
    logo_width: 120,
    header_align: 'left',
    font_family: 'inter',
    footer_text: '{site_title} — Handwoven slowly in Pakistan.',
    accent_color: '#181615',
    email_bg: '#f3f3f3',
    card_bg: '#ffffff',
    heading_color: '#1a1a1a',
    text_color: '#1a1a1a',
    muted_color: '#666666',
  },
};

const VALID_PROVIDER = new Set(['resend', 'brevo', 'none']);
const VALID_ALIGN = new Set(['left', 'center', 'right']);
const VALID_FONT = new Set(['inter', 'serif', 'helvetica', 'georgia']);

function cleanHex(val, fallback) {
  const s = String(val || '').trim();
  return /^#[0-9a-fA-F]{3,8}$/.test(s) ? s : fallback;
}

function cleanStr(val, max = 200) {
  return String(val == null ? '' : val).trim().slice(0, max);
}

function cleanEmail(val) {
  const s = String(val || '').trim().slice(0, 160);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : '';
}

export function parseRecipientList(raw) {
  return String(raw || '')
    .split(/[\n,;]+/)
    .map((s) => cleanEmail(s))
    .filter(Boolean)
    .slice(0, 10);
}

export function normalizeEmailSettings(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const d = DEFAULT_EMAIL_SETTINGS;
  const prov = src.providers && typeof src.providers === 'object' ? src.providers : {};
  const snd = src.sender && typeof src.sender === 'object' ? src.sender : {};
  const notif = src.notifications && typeof src.notifications === 'object' ? src.notifications : {};
  const tpl = src.template && typeof src.template === 'object' ? src.template : {};

  let primary = VALID_PROVIDER.has(prov.primary) && prov.primary !== 'none' ? prov.primary : d.providers.primary;
  let backup = VALID_PROVIDER.has(prov.backup) ? prov.backup : d.providers.backup;
  if (backup === primary) backup = 'none';

  const notifications = {};
  for (const item of EMAIL_NOTIFICATIONS) {
    notifications[item.key] = typeof notif[item.key] === 'boolean' ? notif[item.key] : d.notifications[item.key];
  }

  const widthNum = Number(tpl.logo_width);
  const logoWidth = Number.isFinite(widthNum) ? Math.max(40, Math.min(360, Math.round(widthNum))) : d.template.logo_width;

  const logoRaw = cleanStr(tpl.logo_url, 400);
  const logoUrl = /^(\/|https?:\/\/)/i.test(logoRaw) ? logoRaw : '';

  return {
    providers: {
      primary,
      backup,
      auto_failover: typeof prov.auto_failover === 'boolean' ? prov.auto_failover : d.providers.auto_failover,
    },
    sender: {
      from_name: cleanStr(snd.from_name, 80),
      from_email: cleanEmail(snd.from_email),
      reply_to_name: cleanStr(snd.reply_to_name, 80),
      reply_to_email: cleanEmail(snd.reply_to_email),
    },
    admin_recipients: parseRecipientList(src.admin_recipients).join(', '),
    notifications,
    template: {
      logo_url: logoUrl,
      logo_width: logoWidth,
      header_align: VALID_ALIGN.has(tpl.header_align) ? tpl.header_align : d.template.header_align,
      font_family: VALID_FONT.has(tpl.font_family) ? tpl.font_family : d.template.font_family,
      footer_text: cleanStr(tpl.footer_text, 240) || d.template.footer_text,
      accent_color: cleanHex(tpl.accent_color, d.template.accent_color),
      email_bg: cleanHex(tpl.email_bg, d.template.email_bg),
      card_bg: cleanHex(tpl.card_bg, d.template.card_bg),
      heading_color: cleanHex(tpl.heading_color, d.template.heading_color),
      text_color: cleanHex(tpl.text_color, d.template.text_color),
      muted_color: cleanHex(tpl.muted_color, d.template.muted_color),
    },
  };
}

export async function ensureEmailTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS email_settings (
        id TEXT PRIMARY KEY,
        config_json TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS email_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        event_key TEXT NOT NULL,
        recipient_domain TEXT NOT NULL,
        subject TEXT NOT NULL,
        provider TEXT NOT NULL,
        failover INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        error TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS email_idempotency (
        key TEXT PRIMARY KEY,
        event_key TEXT NOT NULL,
        provider TEXT NOT NULL,
        message_id TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      )`
    ).run();
  } catch {}
}

export async function getSentEmailByIdempotencyKey(db, key) {
  if (!db || !key) return null;
  try {
    await ensureEmailTables(db);
    return await db.prepare(
      'SELECT key, provider, message_id FROM email_idempotency WHERE key = ?'
    ).bind(String(key).slice(0, 160)).first();
  } catch {
    return null;
  }
}

export async function recordSentEmailIdempotency(db, { key, eventKey, provider, messageId }) {
  if (!db || !key) return;
  try {
    await ensureEmailTables(db);
    await db.prepare(
      `INSERT INTO email_idempotency (key, event_key, provider, message_id, created_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(key) DO NOTHING`
    ).bind(
      String(key).slice(0, 160),
      cleanStr(eventKey || 'transactional', 60),
      cleanStr(provider || 'none', 32),
      cleanStr(messageId || '', 160)
    ).run();
  } catch {}
}

export async function getEmailSettings(db) {
  if (!db) return normalizeEmailSettings(DEFAULT_EMAIL_SETTINGS);
  try {
    const row = await db.prepare('SELECT config_json FROM email_settings WHERE id = ?').bind(EMAIL_SETTINGS_ID).first();
    if (!row?.config_json) return normalizeEmailSettings(DEFAULT_EMAIL_SETTINGS);
    return normalizeEmailSettings(JSON.parse(row.config_json));
  } catch {
    return normalizeEmailSettings(DEFAULT_EMAIL_SETTINGS);
  }
}

export async function saveEmailSettings(db, raw) {
  const normalized = normalizeEmailSettings(raw);
  if (!db) return normalized;
  await ensureEmailTables(db);
  await db.prepare(
    `INSERT INTO email_settings (id, config_json, updated_at)
     VALUES (?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET config_json = excluded.config_json, updated_at = datetime('now')`
  ).bind(EMAIL_SETTINGS_ID, JSON.stringify(normalized)).run();
  return normalized;
}

export async function recordEmailLog(db, { eventKey, to, subject, provider, failover, status, error }) {
  if (!db) return;
  try {
    await ensureEmailTables(db);
    const domain = String(to || '').split('@')[1] || 'unknown';
    await db.prepare(
      `INSERT INTO email_logs (event_key, recipient_domain, subject, provider, failover, status, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'))`
    ).bind(
      cleanStr(eventKey || 'transactional', 60),
      cleanStr(domain, 100),
      cleanStr(subject || '', 160),
      cleanStr(provider || 'none', 32),
      failover ? 1 : 0,
      cleanStr(status || 'sent', 24),
      cleanStr(error || '', 160)
    ).run();
  } catch {}
}

export async function getEmailLogs(db, limit = 30) {
  if (!db) return [];
  const cap = Math.max(1, Math.min(100, Number(limit) || 30));
  try {
    const res = await db.prepare(
      'SELECT id, event_key, recipient_domain, subject, provider, failover, status, error, created_at FROM email_logs ORDER BY id DESC LIMIT ?'
    ).bind(cap).all();
    return res.results || [];
  } catch {
    return [];
  }
}

export function getProviderKeys(env) {
  const e = env || {};
  const resendKey = String(e.RESEND_API_KEY || (e.EMAIL_PROVIDER === 'brevo' ? '' : e.EMAIL_PROVIDER_API_KEY) || '').trim();
  const brevoKey = String(e.BREVO_API_KEY || e.EMAIL_BACKUP_API_KEY || (e.EMAIL_PROVIDER === 'brevo' ? e.EMAIL_PROVIDER_API_KEY : '') || '').trim();
  return { resendKey, brevoKey };
}

export function getProviderStatus(env) {
  const { resendKey, brevoKey } = getProviderKeys(env);
  return {
    resend_configured: Boolean(resendKey),
    brevo_configured: Boolean(brevoKey),
    env_provider: env?.EMAIL_PROVIDER || 'resend',
    env_from: env?.EMAIL_FROM || '',
    env_from_name: env?.EMAIL_FROM_NAME || 'AASRA',
    env_business_email: env?.BUSINESS_EMAIL || '',
  };
}
