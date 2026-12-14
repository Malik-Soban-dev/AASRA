import { taxAmount, invoiceConfig } from './invoice.js';
import { isValidEmail } from './validation.js';
import {
  DEFAULT_EMAIL_SETTINGS,
  getEmailSettings,
  getProviderKeys,
  getSentEmailByIdempotencyKey,
  normalizeEmailSettings,
  parseRecipientList,
  recordEmailLog,
  recordSentEmailIdempotency,
} from './email-settings.js';

/**
 * Transactional email layer for AASRA.
 * Dual-provider routing: Resend (primary) + Brevo (backup) with automatic quota/outage failover.
 * Never log full email bodies or full recipient addresses (they contain customer PII).
 */

export function emailConfig(env) {
  return {
    provider: env.EMAIL_PROVIDER || '',
    apiKey: env.EMAIL_PROVIDER_API_KEY || '',
    from: env.EMAIL_FROM || '', // no placeholder sender (KNOWN_ISSUES #11)
    fromName: env.EMAIL_FROM_NAME || 'AASRA',
    baseUrl: env.PUBLIC_BASE_URL || 'https://aasra.shop',
  };
}

function shouldFailover(status) {
  return status === 0 || status === 402 || status === 403 || status === 429 || status >= 500;
}

async function readProviderErrorDetail(resp) {
  try {
    const raw = await resp.text();
    if (!raw) return '';
    try {
      const parsed = JSON.parse(raw);
      const code = parsed?.code ? String(parsed.code).trim() : '';
      const msg = parsed?.message || parsed?.error?.message || parsed?.error || '';
      const combined = [code, typeof msg === 'string' ? msg.trim() : ''].filter(Boolean).join(': ');
      return combined.replace(/\s+/g, ' ').slice(0, 180);
    } catch {
      return raw.replace(/\s+/g, ' ').trim().slice(0, 180);
    }
  } catch {
    return '';
  }
}

async function sendViaResend({ apiKey, from, fromName, replyToEmail, replyToName, to, subject, html, text, idempotencyKey = '' }) {
  try {
    const payload = {
      from: `${fromName} <${from}>`,
      to: [to],
      subject,
      html,
      text: text || subject,
    };
    if (replyToEmail) {
      payload.reply_to = replyToName ? `${replyToName} <${replyToEmail}>` : replyToEmail;
    }
    const headers = {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    };
    if (idempotencyKey) {
      headers['Idempotency-Key'] = String(idempotencyKey).slice(0, 128);
    }
    const resp = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const detail = await readProviderErrorDetail(resp);
      return { ok: false, status: resp.status, error: `resend_${resp.status}`, detail };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, status: resp.status, messageId: data.id || '' };
  } catch (err) {
    return { ok: false, status: 0, error: 'resend_network_error', detail: '' };
  }
}

async function sendViaBrevo({ apiKey, from, fromName, replyToEmail, replyToName, to, subject, html, text }) {
  try {
    const payload = {
      sender: { name: fromName, email: from },
      to: [{ email: to }],
      subject,
      htmlContent: html,
      textContent: text || subject,
    };
    if (replyToEmail) {
      payload.replyTo = { email: replyToEmail, ...(replyToName ? { name: replyToName } : {}) };
    }
    const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: {
        'api-key': apiKey,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const detail = await readProviderErrorDetail(resp);
      return { ok: false, status: resp.status, error: `brevo_${resp.status}`, detail };
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, status: resp.status, messageId: data.messageId || '' };
  } catch (err) {
    return { ok: false, status: 0, error: 'brevo_network_error', detail: '' };
  }
}

export function getAdminAlertRecipients(env, settings) {
  const fromSettings = parseRecipientList(settings?.admin_recipients || '');
  if (fromSettings.length) return fromSettings;
  const fallback = parseRecipientList(env?.BUSINESS_EMAIL || env?.EMAIL_FROM || '');
  return fallback;
}

/**
 * Send a transactional email with primary -> backup automatic failover.
 * Returns { ok: boolean, provider?: string, failover?: boolean, attempted?: string[], messageId?: string, error?: string, skipped?: boolean }.
 * Logs only metadata (recipient domain, subject) — never full body/PII.
 */
export async function sendEmail(env, { to, subject, html, text, eventKey = '', providerOverride = '', force = false, settings = null, idempotencyKey = '' }) {
  const safeEnv = env || {};
  const cfg = emailConfig(safeEnv);
  const loadedSettings = settings
    ? normalizeEmailSettings(settings)
    : safeEnv.__emailSettings
      ? normalizeEmailSettings(safeEnv.__emailSettings)
      : safeEnv.DB
        ? await getEmailSettings(safeEnv.DB)
        : normalizeEmailSettings(DEFAULT_EMAIL_SETTINGS);

  const cleanTo = String(to || '').trim();
  const domain = cleanTo.split('@')[1] || 'unknown';
  const from = loadedSettings.sender.from_email || cfg.from;
  const fromName = loadedSettings.sender.from_name || cfg.fromName || 'AASRA';
  const replyToEmail = loadedSettings.sender.reply_to_email || '';
  const replyToName = loadedSettings.sender.reply_to_name || '';

  if (!force && eventKey && loadedSettings.notifications[eventKey] === false) {
    console.log('[EMAIL]', { to: domain, subject, eventKey, skipped: 'notification_disabled' });
    if (safeEnv.DB) {
      await recordEmailLog(safeEnv.DB, {
        eventKey,
        to: cleanTo,
        subject,
        provider: 'none',
        failover: false,
        status: 'skipped',
        error: 'notification_disabled',
      });
    }
    return { ok: true, skipped: true, reason: 'notification_disabled' };
  }

  const keys = getProviderKeys(safeEnv);
  const keyMap = { resend: keys.resendKey, brevo: keys.brevoKey };

  // Preserve strict fail-closed behavior if neither sender nor provider keys exist
  const hasExplicitEnvProvider = Boolean(cfg.provider);
  if (!from) {
    console.log('[EMAIL]', { to: domain, subject, provider: cfg.provider });
    return { ok: false, error: 'email_provider_not_configured' };
  }
  if (hasExplicitEnvProvider && cfg.provider !== 'resend' && cfg.provider !== 'brevo' && !providerOverride) {
    console.log('[EMAIL]', { to: domain, subject, provider: cfg.provider });
    return { ok: false, error: 'email_provider_not_implemented' };
  }

  let chain = [];
  if (providerOverride === 'resend' || providerOverride === 'brevo') {
    if (!keyMap[providerOverride]) {
      console.log('[EMAIL]', { to: domain, subject, provider: providerOverride });
      return { ok: false, error: 'email_provider_not_configured' };
    }
    chain = [providerOverride];
  } else {
    const primary = loadedSettings.providers.primary || (cfg.provider === 'brevo' ? 'brevo' : 'resend');
    const backup = loadedSettings.providers.backup;
    if (keyMap[primary]) chain.push(primary);
    if (
      loadedSettings.providers.auto_failover !== false &&
      backup &&
      backup !== 'none' &&
      backup !== primary &&
      keyMap[backup]
    ) {
      chain.push(backup);
    }
  }

  if (chain.length === 0) {
    console.log('[EMAIL]', { to: domain, subject, provider: cfg.provider });
    return { ok: false, error: 'email_provider_not_configured' };
  }

  // Pre-send validation: confirm recipient, subject, and body before hitting providers
  if (!isValidEmail(cleanTo)) {
    if (safeEnv.DB) {
      await recordEmailLog(safeEnv.DB, {
        eventKey: eventKey || 'transactional',
        to: cleanTo,
        subject: String(subject || ''),
        provider: 'none',
        failover: false,
        status: 'failed',
        error: 'invalid_recipient_email',
      });
    }
    return { ok: false, error: 'invalid_recipient_email' };
  }
  const cleanSubject = String(subject || '').trim();
  const hasBody = Boolean(String(html || '').trim() || String(text || '').trim());
  if (!cleanSubject || !hasBody) {
    if (safeEnv.DB) {
      await recordEmailLog(safeEnv.DB, {
        eventKey: eventKey || 'transactional',
        to: cleanTo,
        subject: cleanSubject,
        provider: 'none',
        failover: false,
        status: 'failed',
        error: 'empty_email_content',
      });
    }
    return { ok: false, error: 'empty_email_content' };
  }

  // Email Idempotency: prevent duplicate sends for the same event key on retries/races
  const cleanIdem = String(idempotencyKey || '').trim().slice(0, 160);
  if (cleanIdem && !force && safeEnv.DB) {
    const prev = await getSentEmailByIdempotencyKey(safeEnv.DB, cleanIdem);
    if (prev) {
      console.log('[EMAIL]', { to: domain, subject: cleanSubject, eventKey, skipped: 'already_sent', provider: prev.provider });
      return {
        ok: true,
        duplicate: true,
        skipped: true,
        reason: 'already_sent',
        provider: prev.provider,
        messageId: prev.message_id || '',
      };
    }
  }

  const attempted = [];
  let lastRes = { ok: false, error: 'email_provider_not_configured' };
  for (let i = 0; i < chain.length; i++) {
    const prov = chain[i];
    attempted.push(prov);
    console.log('[EMAIL]', { to: domain, subject: cleanSubject, provider: prov, failoverAttempt: i > 0 });
    const senderFn = prov === 'brevo' ? sendViaBrevo : sendViaResend;
    const res = await senderFn({
      apiKey: keyMap[prov],
      from,
      fromName,
      replyToEmail,
      replyToName,
      to: cleanTo,
      subject: cleanSubject,
      html,
      text,
      idempotencyKey: cleanIdem,
    });
    if (res.ok) {
      if (safeEnv.DB) {
        if (cleanIdem && !force) {
          await recordSentEmailIdempotency(safeEnv.DB, {
            key: cleanIdem,
            eventKey: eventKey || 'transactional',
            provider: prov,
            messageId: res.messageId,
          });
        }
        await recordEmailLog(safeEnv.DB, {
          eventKey: eventKey || 'transactional',
          to: cleanTo,
          subject: cleanSubject,
          provider: prov,
          failover: i > 0,
          status: 'sent',
          error: '',
        });
      }
      return {
        ok: true,
        provider: prov,
        failover: i > 0,
        attempted,
        messageId: res.messageId,
      };
    }
    lastRes = res;
    if (!shouldFailover(res.status)) break;
  }

  const errSummary = lastRes.detail ? `${lastRes.error || 'send_failed'}: ${lastRes.detail}` : (lastRes.error || 'send_failed');
  if (safeEnv.DB) {
    await recordEmailLog(safeEnv.DB, {
      eventKey: eventKey || 'transactional',
      to,
      subject,
      provider: attempted[attempted.length - 1] || chain[0],
      failover: attempted.length > 1,
      status: 'failed',
      error: errSummary,
    });
  }
  return {
    ok: false,
    provider: attempted[attempted.length - 1] || chain[0],
    failover: attempted.length > 1,
    attempted,
    error: lastRes.error || 'send_failed',
    detail: lastRes.detail || '',
  };
}

/* ---------------------------------------------------------------- helpers */

function money(amount) {
  return new Intl.NumberFormat('en-PK', {
    style: 'currency',
    currency: 'PKR',
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(amount);
}

function invoiceLink(env, orderId, token, type) {
  return `${env.PUBLIC_BASE_URL || 'https://aasra.shop'}/api/invoice?order_id=${encodeURIComponent(orderId)}&token=${encodeURIComponent(token)}&type=${type}`;
}

function lookupLink(env) {
  return `${env.PUBLIC_BASE_URL || 'https://aasra.shop'}/order-lookup`;
}

export function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function fromEmail(env) {
  return env.EMAIL_FROM || env.BUSINESS_EMAIL || '';
}

/* ---------------------------------------------------------------- templates */

/**
 * Order received (after checkout creates the order, before payment).
 */
export function orderReceivedEmail({ order, env }) {
  const b = env.PUBLIC_BASE_URL || 'https://aasra.shop';
  const payLink =
    order.payment_type === 'deposit' && order.balance_amount > 0
      ? invoiceLink(env, order.id, order.balance_token, 'deposit')
      : null;
  return {
    subject: `Order received — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Thank you for your order <span class="hl">${escapeHtml(order.id)}</span>.</p>
      <p>Order total: <span class="hl">${money(order.total)}</span></p>
      ${order.payment_type === 'deposit'
        ? `<p>Deposit paid: <span class="hl">${money(order.deposit_amount)}</span><br/>
           Balance due: <span class="hl">${money(order.balance_amount)}</span> — pay online before shipping.</p>
           ${payLink ? `<p><a href="${payLink}">View deposit receipt</a></p>` : ''}`
        : `<p>Payment status: <span class="hl">${order.deposit_status}</span></p>`}
      <p>Track your order: <a href="${lookupLink(env)}">${lookupLink(env)}</a></p>
    `,
    intro: 'Your order has been received and is awaiting payment confirmation.',
    outro: 'No card data is stored by AASRA — payments are processed on a secure hosted gateway.',
  };
}

/**
 * Deposit payment confirmed.
 */
export function depositPaidEmail({ order, amount, env }) {
  const b = env.PUBLIC_BASE_URL || 'https://aasra.shop';
  const balanceLink =
    order.balance_amount > 0
      ? invoiceLink(env, order.id, order.balance_token, 'balance')
      : null;
  return {
    subject: `Deposit received — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Your deposit of <span class="hl">${money(amount)}</span> for order <span class="hl">${escapeHtml(order.id)}</span> has been received.</p>
      <p>Remaining balance: <span class="hl">${money(order.balance_amount)}</span> — due online before shipping.</p>
      ${balanceLink ? `<p><a href="${balanceLink}">Pay balance now</a></p>` : ''}
    `,
    intro: 'Your order is secured. The balance must be paid before we ship.',
    outro: 'You will receive another confirmation once the balance is paid in full.',
  };
}

/**
 * Balance payment confirmed / order paid in full.
 */
export function balancePaidEmail({ order, amount, env }) {
  return {
    subject: `Order paid in full — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Your balance payment of <span class="hl">${money(amount)}</span> for order <span class="hl">${escapeHtml(order.id)}</span> has been received.</p>
      <p>Your order is now <span class="hl">paid in full</span> and will be shipped shortly.</p>
      <p><a href="${invoiceLink(env, order.id, order.balance_token, 'final')}">View final invoice</a></p>
    `,
    intro: 'Thank you — your order is complete and will be dispatched.',
    outro: 'You will receive a shipping confirmation with tracking once your order is on its way.',
  };
}

/**
 * Balance reminder (cron-triggered).
 */
export function balanceReminderEmail({ order, env }) {
  return {
    subject: `Balance due for order ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Your order <span class="hl">${escapeHtml(order.id)}</span> has a remaining balance of <span class="hl">${money(order.balance_amount)}</span>.</p>
      <p>Please pay the balance before your order can be shipped. Orders unpaid after the deadline are auto-cancelled.</p>
      <p><a href="${invoiceLink(env, order.id, order.balance_token, 'balance')}">Pay balance now</a></p>
    `,
    intro: 'A balance is still outstanding on your order.',
    outro: 'If you have already paid, please disregard this email.',
  };
}

/**
 * Order shipped (with tracking).
 */
export function shippedEmail({ order, tracking, env }) {
  return {
    subject: `Order shipped — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Great news — order <span class="hl">${escapeHtml(order.id)}</span> has been shipped.</p>
      ${tracking
        ? `<p>Courier: <span class="hl">${escapeHtml(order.courier)}</span><br/>
           Tracking number: <span class="hl">${escapeHtml(tracking)}</span></p>`
        : `<p>Tracking details will follow shortly.</p>`}
    `,
    intro: 'Your order has been dispatched.',
    outro: 'You can also check status anytime at the order lookup page.',
  };
}

/**
 * Order delivered.
 */
export function deliveredEmail({ order, env }) {
  return {
    subject: `Order delivered — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Order <span class="hl">${escapeHtml(order.id)}</span> has been marked as delivered.</p>
      <p>We hope you enjoy your purchase. If anything is not right, please contact us within 7 days of delivery.</p>
    `,
    intro: 'Your order has been delivered.',
    outro: 'Thank you for shopping with AASRA.',
  };
}

/**
 * Order cancelled.
 */
export function cancelledEmail({ order, reason, env }) {
  const b = env.PUBLIC_BASE_URL || 'https://aasra.shop';
  return {
    subject: `Order cancelled — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>Order <span class="hl">${escapeHtml(order.id)}</span> has been cancelled.</p>
      ${reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ''}
      <p>Any amounts paid will be refunded per our <a href="${b}/return-policy">Return &amp; Refund Policy</a>.</p>
    `,
    intro: 'Your order has been cancelled.',
    outro: 'We are sorry to see the order go. Please contact us if you have questions.',
  };
}

/**
 * Refund issued.
 */
export function refundedEmail({ order, amount, reason, env }) {
  return {
    subject: `Refund issued — ${order.id}`,
    html: `
      <p>Hello ${escapeHtml(order.customer_name)},</p>
      <p>A refund of <span class="hl">${money(amount)}</span> has been issued for order <span class="hl">${escapeHtml(order.id)}</span>.</p>
      ${reason ? `<p>Reason: ${escapeHtml(reason)}</p>` : ''}
      <p>The refund will appear on your original payment method within the timeframe set by your bank or card issuer.</p>
    `,
    intro: 'Your refund has been processed.',
    outro: 'Thank you for your understanding.',
  };
}

/**
 * Generic payment confirmation (delegate to deposit/balance template).
 */
export function paymentPaidEmail({ order, kind, amount, env, trackerToken, paidAt }) {
  if (kind === 'full') return fullPaidEmail({ order, amount, env, trackerToken, paidAt });
  if (kind === 'balance') return balancePaidEmail({ order, amount, env });
  return depositPaidEmail({ order, amount, env });
}

/**
 * Full payment confirmed in one go (no deposit / balance split).
 * Renders a receipt: items, totals, amount paid, shipping address, payment ref.
 * Wording says "paid", never "received" or "deposit".
 * Returned fields are wrapped by the caller with wrapEmail().
 */
function parseItems(raw) {
  if (Array.isArray(raw)) return raw;
  try {
    return JSON.parse(raw || '[]');
  } catch {
    return [];
  }
}

function receiptDate(value) {
  const d = value ? new Date(value) : new Date();
  return d.toLocaleDateString('en-PK', { day: 'numeric', month: 'short', year: 'numeric' });
}

export function fullPaidEmail({ order, amount, env, trackerToken, paidAt }) {
  const items = parseItems(order.items);
  const subtotal = Number(order.subtotal) || 0;
  const discount = Number(order.discount) || 0;
  const shipping = Number(order.shipping_fee) || 0;
  const total = Number(order.total) || 0;
  const paid = amount != null ? Number(amount) : total;
  const invCfg = invoiceConfig(env);
  const tax = taxAmount(Math.max(0, subtotal - discount), invCfg.taxRatePct); // same rule as the invoice
  const balanceDue = Math.max(0, total - paid);

  const cell = 'padding:8px 0;border-bottom:1px solid #ececec;vertical-align:top;';
  const itemRows = items
    .map(
      (it) => `
      <tr>
        <td style="${cell}">${escapeHtml(it.name)}<br/><span style="color:#777;font-size:12px;">SKU ${escapeHtml(it.sku)}</span></td>
        <td style="${cell}text-align:center;">${Number(it.qty) || 1}</td>
        <td style="${cell}text-align:right;">${money(it.line_total_pkr)}</td>
      </tr>`
    )
    .join('');

  const totalRow = (label, value, strong = false) =>
    `<tr><td style="padding:5px 0;color:#555;">${label}</td><td style="padding:5px 0;text-align:right;${strong ? 'font-weight:600;color:#1a1a1a;' : ''}">${value}</td></tr>`;
  const infoRow = (label, value) =>
    `<tr><td style="padding:3px 16px 3px 0;color:#777;white-space:nowrap;">${label}</td><td style="padding:3px 0;">${value}</td></tr>`;

  const address = [order.address, order.city].filter(Boolean).map(escapeHtml).join(', ');

  const html = `
    <p>Hello ${escapeHtml(order.customer_name)},</p>
    <p>Your order <span class="hl">${escapeHtml(order.id)}</span> is <span class="hl">paid in full</span>. Your receipt is below.</p>

    <table style="width:100%;border-collapse:collapse;font-size:13px;margin:14px 0;">
      ${infoRow('Order number', escapeHtml(order.id))}
      ${infoRow('Order date', receiptDate(order.created_at))}
      ${infoRow('Payment status', '<strong>PAID</strong>')}
      ${infoRow('Paid on', receiptDate(paidAt))}
      ${infoRow('Payment method', 'Secure online payment (Safepay)')}
      ${trackerToken ? infoRow('Payment reference', escapeHtml(trackerToken)) : ''}
    </table>

    <table style="width:100%;border-collapse:collapse;font-size:13px;">
      <tr>
        <td style="padding:6px 0;border-bottom:1px solid #1a1a1a;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#555;">Item</td>
        <td style="padding:6px 0;border-bottom:1px solid #1a1a1a;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#555;text-align:center;">Qty</td>
        <td style="padding:6px 0;border-bottom:1px solid #1a1a1a;font-size:11px;letter-spacing:0.08em;text-transform:uppercase;color:#555;text-align:right;">Amount</td>
      </tr>
      ${itemRows}
    </table>

    <table style="width:100%;border-collapse:collapse;font-size:13px;margin-top:12px;">
      ${totalRow('Subtotal', money(subtotal))}
      ${discount > 0 ? totalRow('Discount' + (order.coupon_code ? ` (${escapeHtml(order.coupon_code)})` : ''), `-${money(discount)}`) : ''}
      ${totalRow('Shipping', shipping > 0 ? money(shipping) : 'Free')}
      ${invCfg.taxRatePct > 0 ? totalRow(`Sales tax (${invCfg.taxRatePct}%)`, money(tax)) : ''}
      ${totalRow('Total', money(total), true)}
      ${totalRow('Amount paid', money(paid), true)}
      ${totalRow('Balance due', money(balanceDue))}
    </table>

    <p style="margin-top:18px;"><strong>Shipping to</strong><br/>
      ${escapeHtml(order.customer_name)}<br/>
      ${address}<br/>
      ${escapeHtml(order.phone || '')}
    </p>
  `;

  return {
    subject: `Order paid in full — ${order.id}`,
    title: 'Payment receipt',
    html,
    intro: 'Thank you for your order. Your payment is confirmed and your order is paid in full.',
    outro: 'Keep this email as your receipt. We will send tracking details when your order ships.',
    btnText: order.balance_token ? 'View full invoice' : undefined,
    btnUrl: order.balance_token ? invoiceLink(env, order.id, order.balance_token, 'final') : undefined,
  };
}

/**
 * Admin alert email for a newly paid order.
 */
export function adminNewOrderEmail({ order, env }) {
  const b = env?.PUBLIC_BASE_URL || 'https://aasra.shop';
  const items = parseItems(order.items);
  const rows = items
    .map((it) => `<li>${escapeHtml(it.name)} (${escapeHtml(it.sku)}) &times; ${Number(it.qty) || 1} — ${money(it.line_total_pkr)}</li>`)
    .join('');
  return {
    subject: `[New Order] ${order.id} — ${money(order.total)}`,
    title: 'Admin Order Alert',
    html: `
      <p>A new paid order was placed by <strong>${escapeHtml(order.customer_name)}</strong>.</p>
      <p>
        <strong>Order ID:</strong> ${escapeHtml(order.id)}<br/>
        <strong>Total:</strong> ${money(order.total)}<br/>
        <strong>City:</strong> ${escapeHtml(order.city || '—')}<br/>
        <strong>Phone:</strong> ${escapeHtml(order.phone || '—')}<br/>
        <strong>Email:</strong> ${escapeHtml(order.email || '—')}
      </p>
      ${rows ? `<ul>${rows}</ul>` : ''}
    `,
    intro: 'Open Store Admin -> Orders to pack and dispatch this order.',
    outro: `Admin console: ${b}/admin`,
    btnText: 'Open Store Admin',
    btnUrl: `${b}/admin`,
  };
}

/**
 * Admin alert email when an order is cancelled / stock-short after payment.
 */
export function adminCancelledOrderEmail({ order, reason, env }) {
  const b = env?.PUBLIC_BASE_URL || 'https://aasra.shop';
  return {
    subject: `[Order Alert] ${order.id} — ${reason ? 'Action Required' : 'Cancelled'}`,
    title: 'Admin Order Alert',
    html: `
      <p>Order <strong>${escapeHtml(order.id)}</strong> (${escapeHtml(order.customer_name)}) requires attention.</p>
      <p><strong>Amount:</strong> ${money(order.total)}<br/>
         <strong>Customer Email:</strong> ${escapeHtml(order.email || '—')}<br/>
         <strong>Reason:</strong> ${escapeHtml(reason || 'Cancelled')}</p>
    `,
    intro: 'Review this order inside Store Admin -> Orders.',
    outro: `Admin console: ${b}/admin`,
    btnText: 'Review Order',
    btnUrl: `${b}/admin`,
  };
}

const FONT_STACKS = {
  inter: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
  serif: "'Playfair Display', Georgia, 'Times New Roman', serif",
  helvetica: "Helvetica, Arial, sans-serif",
  georgia: "Georgia, 'Times New Roman', serif",
};

/**
 * Shared wrapper HTML used by the webhook/email callers.
 * Returns { subject, html, text } with a consistent branded layout.
 */
export function wrapEmail(env, { subject, title, body, intro, outro, btnText, btnUrl, settings = null }) {
  const safeEnv = env || {};
  const b = safeEnv.PUBLIC_BASE_URL || 'https://aasra.shop';
  const cfg = settings
    ? normalizeEmailSettings(settings)
    : safeEnv.__emailSettings
      ? normalizeEmailSettings(safeEnv.__emailSettings)
      : normalizeEmailSettings(DEFAULT_EMAIL_SETTINGS);
  const tpl = cfg.template;
  const from = cfg.sender.from_email || fromEmail(safeEnv);
  const sender = cfg.sender.from_name || safeEnv.EMAIL_FROM_NAME || 'AASRA';
  const fontCss = FONT_STACKS[tpl.font_family] || FONT_STACKS.inter;
  const logoSrc = tpl.logo_url
    ? (tpl.logo_url.startsWith('http') ? tpl.logo_url : `${b}${tpl.logo_url.startsWith('/') ? '' : '/'}${tpl.logo_url}`)
    : '';
  const footerLine = String(tpl.footer_text || '')
    .replace(/\{site_title\}/g, sender)
    .replace(/\{year\}/g, String(new Date().getUTCFullYear()));

  return {
    subject,
    html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(subject)}</title>
<style>
  body { font-family: ${fontCss}; font-size: 14px; color: ${tpl.text_color}; line-height: 1.6; margin: 0; padding: 0; background: ${tpl.email_bg}; }
  .wrap { width: 100%; padding: 24px 12px; background: ${tpl.email_bg}; box-sizing: border-box; }
  .card { max-width: 600px; margin: 0 auto; background: ${tpl.card_bg}; border: 1px solid #e5e5e5; overflow: hidden; }
  .hdr-bar { height: 6px; background: ${tpl.accent_color}; }
  .card-in { padding: 28px 28px 32px; }
  .brand-head { text-align: ${tpl.header_align}; margin-bottom: 14px; }
  h1 { font-family: 'Playfair Display', Georgia, 'Times New Roman', serif; font-weight: 400; font-size: 24px; margin: 0 0 12px; color: ${tpl.heading_color}; }
  .kicker { font-size: 11px; text-transform: uppercase; letter-spacing: 0.16em; color: ${tpl.muted_color}; margin-bottom: 6px; }
  p { margin: 0 0 14px; color: ${tpl.text_color}; }
  a { color: ${tpl.accent_color}; text-decoration: underline; font-weight: 500; }
  .hl { font-weight: 600; }
  .btn { display: inline-block; background: ${tpl.accent_color}; color: #ffffff !important; text-decoration: none; padding: 10px 20px; font-size: 13px; text-transform: uppercase; letter-spacing: 0.12em; border: 1px solid ${tpl.accent_color}; margin: 14px 0; }
  .hr { border: none; border-top: 1px solid #e5e5e5; margin: 24px 0; }
  .footer { font-size: 11px; color: ${tpl.muted_color}; margin-top: 22px; }
  .footer p { margin: 0 0 6px; color: ${tpl.muted_color}; }
  .footer a { color: ${tpl.muted_color}; text-decoration: underline; }
  @media (max-width: 480px) { .card-in { padding: 20px 16px; } }
</style>
</head>
<body>
  <div class="wrap">
    <div class="card">
      <div class="hdr-bar"></div>
      <div class="card-in">
        <div class="brand-head">
          ${logoSrc
            ? `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(sender)}" width="${tpl.logo_width}" style="max-width:100%;height:auto;width:${tpl.logo_width}px;display:inline-block;" />`
            : `<div style="font-family:'Playfair Display',Georgia,'Times New Roman',serif;font-size:18px;letter-spacing:0.12em;color:${tpl.heading_color};">${escapeHtml(sender)}</div>`}
        </div>
        <div class="kicker">${escapeHtml(title)}</div>
        <h1>${escapeHtml(subject)}</h1>
        ${body}
        ${btnText && btnUrl ? `<a href="${escapeHtml(btnUrl)}" class="btn">${escapeHtml(btnText)}</a>` : ''}
        <div class="hr"></div>
        <div class="footer">
          ${intro ? `<p>${escapeHtml(intro)}</p>` : ''}
          ${outro ? `<p>${escapeHtml(outro)}</p>` : ''}
          ${from ? `<p>Questions? Email <a href="mailto:${escapeHtml(from)}">${escapeHtml(from)}</a>.</p>` : ''}
          <p>${escapeHtml(footerLine)} &copy; ${new Date().getUTCFullYear()} ${escapeHtml(sender)}.</p>
        </div>
      </div>
    </div>
  </div>
</body>
</html>`,
    text: subject,
  };
}

/**
 * Incomplete checkout ("Complete your order") reminder.
 */
export function incompleteOrderEmail({ order, env }) {
  const b = (env && env.PUBLIC_BASE_URL) || 'https://aasra.shop';
  const items = parseItems(order.items || order.items_json);
  const itemRows = items
    .map((it) => `<li>${escapeHtml(it.name || it.sku || 'Item')} &times; ${Number(it.qty) || 1} — ${money(it.line_total_pkr != null ? it.line_total_pkr : (Number(it.unit_price_pkr || it.price || 0) * (Number(it.qty) || 1)))}</li>`)
    .join('');
  return {
    subject: `Complete your order — ${order.id}`,
    title: 'Your pieces are waiting',
    html: `
      <p>Hello ${escapeHtml(order.customer_name || 'there')},</p>
      <p>It looks like payment for your AASRA order <span class="hl">${escapeHtml(order.id)}</span> wasn’t completed yet.</p>
      ${itemRows ? `<ul>${itemRows}</ul>` : ''}
      <p>Total: <span class="hl">${money(order.total)}</span></p>
      <p>Our handloom runs are small-batch and quantities are limited. You can resume payment anytime using your order ID (<span class="hl">${escapeHtml(order.id)}</span>) and phone number.</p>
    `,
    intro: 'Online prepaid only (no COD) — your money is our amanah.',
    outro: 'If you already completed your payment, please ignore this reminder.',
    btnText: 'Complete order',
    btnUrl: `${b}/order-lookup`,
  };
}

/**
 * Abandoned bag ("You left items in your bag") recovery email.
 */
export function abandonedCartEmail({ cart, env }) {
  const b = (env && env.PUBLIC_BASE_URL) || 'https://aasra.shop';
  const items = parseItems(cart.items_json || cart.items);
  const itemRows = items
    .map((it) => `<li>${escapeHtml(it.name || it.sku || 'Item')} &times; ${Math.max(1, Number(it.qty) || 1)} — ${money((Number(it.price) || 0) * Math.max(1, Number(it.qty) || 1))}</li>`)
    .join('');
  const recoverUrl = `${b}/cart?recover=${encodeURIComponent(cart.token || '')}`;
  return {
    subject: 'You left pieces in your AASRA bag',
    title: 'Saved in your bag',
    html: `
      <p>Hello ${escapeHtml(cart.customer_name || 'there')},</p>
      <p>You left ${items.length === 1 ? 'a handloom piece' : `${items.length} handloom pieces`} waiting in your AASRA bag:</p>
      ${itemRows ? `<ul>${itemRows}</ul>` : ''}
      ${Number(cart.subtotal) > 0 ? `<p>Bag subtotal: <span class="hl">${money(cart.subtotal)}</span></p>` : ''}
      <p>Because our pieces are woven in small batches in Pakistan, stock moves quickly. Restore your bag in one tap whenever you’re ready.</p>
    `,
    intro: 'Free delivery across Pakistan on orders over PKR 20,000.',
    outro: 'Need help with sizing or styling? Reply to this email or message us on WhatsApp.',
    btnText: 'Restore my bag',
    btnUrl: recoverUrl,
  };
}

/**
 * Render any email template with realistic sample order data for Admin Preview & Test Sends.
 */
export function buildEmailPreview(env, { templateKey = 'customer_order_paid', settings = null } = {}) {
  const safeEnv = env || {};
  const b = safeEnv.PUBLIC_BASE_URL || 'https://aasra.shop';
  const sampleOrder = {
    id: 'AAS-SAMPLE-1042',
    customer_name: 'Ayesha Khan',
    email: 'customer@example.com',
    phone: '03001234567',
    address: 'House 14, Street 6, F-7/2',
    city: 'Islamabad',
    courier: 'TCS',
    subtotal: 18500,
    discount: 0,
    shipping_fee: 0,
    total: 18500,
    created_at: new Date().toISOString(),
    balance_token: 'sample-token',
    items: JSON.stringify([
      { name: 'Handloom Silk Kaftan — Ivory (M)', sku: 'AS-W101-IVR-M', qty: 1, line_total_pkr: 18500 },
    ]),
  };

  let tpl;
  switch (templateKey) {
    case 'admin_new_order':
      tpl = adminNewOrderEmail({ order: sampleOrder, env: safeEnv });
      break;
    case 'admin_cancelled_order':
      tpl = adminCancelledOrderEmail({ order: sampleOrder, reason: 'Variant out of stock during webhook settlement', env: safeEnv });
      break;
    case 'customer_shipped':
      tpl = shippedEmail({ order: sampleOrder, tracking: 'TCS-998120341', env: safeEnv });
      break;
    case 'customer_delivered':
      tpl = deliveredEmail({ order: sampleOrder, env: safeEnv });
      break;
    case 'customer_cancelled':
      tpl = cancelledEmail({ order: sampleOrder, reason: 'Requested before dispatch', env: safeEnv });
      break;
    case 'customer_refunded':
      tpl = refundedEmail({ order: sampleOrder, amount: 18500, reason: 'Customer return approved', env: safeEnv });
      break;
    case 'customer_incomplete_order':
      tpl = incompleteOrderEmail({ order: sampleOrder, env: safeEnv });
      break;
    case 'customer_abandoned_cart':
      tpl = abandonedCartEmail({
        cart: {
          token: 'demo-recover-token',
          customer_name: 'Ayesha Khan',
          subtotal: 18500,
          items_json: JSON.stringify([
            { name: 'Handloom Silk Kaftan — Ivory (M)', qty: 1, price: 18500 },
          ]),
        },
        env: safeEnv,
      });
      break;
    case 'customer_stock_alert':
      tpl = {
        subject: 'Back in stock: Handloom Silk Kaftan — AASRA',
        title: 'Back in Stock',
        html: `<p>Good news — <strong>Handloom Silk Kaftan</strong> (Ivory / M) is back in stock at AASRA.</p><p>Handwoven quantities are small, so we recommend ordering soon.</p>`,
        intro: 'You requested an email when this piece returned.',
        outro: 'Visit aasra.shop to shop before it sells out again.',
        btnText: 'Shop now',
        btnUrl: `${b}/women/dresses`,
      };
      break;
    case 'customer_order_paid':
    default:
      tpl = fullPaidEmail({ order: sampleOrder, amount: 18500, env: safeEnv, trackerToken: 'track_demo_1042', paidAt: new Date().toISOString() });
      break;
  }

  return wrapEmail(safeEnv, {
    subject: tpl.subject,
    title: tpl.title || tpl.subject,
    body: tpl.html,
    intro: tpl.intro || '',
    outro: tpl.outro || '',
    btnText: tpl.btnText,
    btnUrl: tpl.btnUrl,
    settings,
  });
}


