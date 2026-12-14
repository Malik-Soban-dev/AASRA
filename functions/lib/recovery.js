/**
 * Cart & Incomplete-Checkout Recovery Engine:
 *  - Captures abandoned bags (`abandoned_carts` table) with recovery tokens (/cart?recover=...)
 *  - Detects pending unpaid orders after configured delay (`incomplete_delay_mins`)
 *  - Sends dual-channel reminders via Email + WhatsApp with D1 idempotency
 */

import { isValidEmail, normalizePhone, sanitizeString } from './validation.js';
import { getEmailSettings } from './email-settings.js';
import {
  sendEmail,
  wrapEmail,
  incompleteOrderEmail,
  abandonedCartEmail,
} from './email.js';
import {
  getWhatsAppSettings,
  sendWhatsAppNotification,
} from './whatsapp.js';

export async function ensureAbandonedCartsTable(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS abandoned_carts (
        token TEXT PRIMARY KEY,
        session_key TEXT NOT NULL DEFAULT '',
        customer_name TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        items_json TEXT NOT NULL DEFAULT '[]',
        subtotal INTEGER NOT NULL DEFAULT 0,
        currency TEXT NOT NULL DEFAULT 'PKR',
        status TEXT NOT NULL DEFAULT 'open',
        recovered_order_id TEXT,
        reminded_count INTEGER NOT NULL DEFAULT 0,
        last_reminded_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ).run();
  } catch {}
}

function cleanCartItems(rawItems) {
  if (!Array.isArray(rawItems)) return [];
  return rawItems
    .slice(0, 25)
    .map((it) => {
      if (!it || typeof it !== 'object') return null;
      const sku = sanitizeString(it.sku || '', 64);
      const name = sanitizeString(it.name || '', 120);
      const qty = Math.min(10, Math.max(1, Math.round(Number(it.qty) || 1)));
      const price = Math.max(0, Math.round(Number(it.price ?? it.unit_price_pkr) || 0));
      const image = sanitizeString(it.image || '', 260);
      if (!sku && !name) return null;
      return { sku, name, qty, price, image };
    })
    .filter(Boolean);
}

function makeRecoveryToken() {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function upsertAbandonedCart(db, body = {}) {
  if (!db) return { ok: false, error: 'no_db' };
  await ensureAbandonedCartsTable(db);

  const rawEmail = sanitizeString(body.email || '', 160).toLowerCase();
  const email = isValidEmail(rawEmail) ? rawEmail : '';
  const phone = normalizePhone(body.phone || '') || '';
  const validPhone = /^03\d{9}$/.test(phone) ? phone : '';
  const customerName = sanitizeString(body.customer_name || body.name || '', 100);
  const items = cleanCartItems(body.items);

  if (!email && !validPhone) {
    return { error: 'Provide a valid email or mobile number to save your bag.' };
  }
  if (!items.length) {
    return { error: 'Your bag is empty.' };
  }

  const subtotal = items.reduce((s, it) => s + (it.price * it.qty), 0);
  const now = new Date().toISOString();
  const reqToken = sanitizeString(body.token || '', 48).replace(/[^a-z0-9_-]/gi, '');
  const sessionKey = sanitizeString(body.session_key || '', 64);

  // Reuse an existing open cart for the same token or contact if present
  let existing = null;
  if (reqToken) {
    existing = await db.prepare("SELECT token, reminded_count FROM abandoned_carts WHERE token = ? AND status = 'open' LIMIT 1").bind(reqToken).first();
  }
  if (!existing && email) {
    existing = await db.prepare("SELECT token, reminded_count FROM abandoned_carts WHERE email = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 1").bind(email).first();
  }
  if (!existing && validPhone) {
    existing = await db.prepare("SELECT token, reminded_count FROM abandoned_carts WHERE phone = ? AND status = 'open' ORDER BY updated_at DESC LIMIT 1").bind(validPhone).first();
  }

  const token = existing?.token || reqToken || makeRecoveryToken();
  await db.prepare(
    `INSERT INTO abandoned_carts (
      token, session_key, customer_name, email, phone, items_json, subtotal, currency, status, reminded_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'PKR', 'open', 0, ?, ?)
    ON CONFLICT(token) DO UPDATE SET
      session_key = COALESCE(NULLIF(excluded.session_key, ''), abandoned_carts.session_key),
      customer_name = COALESCE(NULLIF(excluded.customer_name, ''), abandoned_carts.customer_name),
      email = COALESCE(NULLIF(excluded.email, ''), abandoned_carts.email),
      phone = COALESCE(NULLIF(excluded.phone, ''), abandoned_carts.phone),
      items_json = excluded.items_json,
      subtotal = excluded.subtotal,
      status = 'open',
      updated_at = excluded.updated_at`
  ).bind(
    token,
    sessionKey,
    customerName,
    email,
    validPhone,
    JSON.stringify(items),
    subtotal,
    now,
    now
  ).run();

  return { ok: true, token, subtotal, items_count: items.length };
}

export async function getAbandonedCartByToken(db, token) {
  if (!db || !token) return null;
  await ensureAbandonedCartsTable(db);
  const cleanTok = sanitizeString(token, 48).replace(/[^a-z0-9_-]/gi, '');
  if (!cleanTok) return null;
  const row = await db
    .prepare("SELECT token, customer_name, items_json, subtotal, status, updated_at FROM abandoned_carts WHERE token = ? AND status IN ('open', 'reminded_1') LIMIT 1")
    .bind(cleanTok)
    .first();
  if (!row) return null;
  let items = [];
  try { items = JSON.parse(row.items_json || '[]'); } catch {}
  return {
    token: row.token,
    customer_name: row.customer_name || '',
    items,
    subtotal: Number(row.subtotal) || 0,
    updated_at: row.updated_at,
  };
}

export async function markAbandonedCartRecovered(db, { email = '', phone = '', orderId = '', targetStatus = 'recovered' } = {}) {
  if (!db) return;
  try {
    await ensureAbandonedCartsTable(db);
    const cleanEmail = sanitizeString(email || '', 160).toLowerCase();
    const normPh = normalizePhone(phone || '') || '';
    const now = new Date().toISOString();
    const status = targetStatus === 'converted' ? 'converted' : 'recovered';
    if (cleanEmail) {
      await db.prepare(
        "UPDATE abandoned_carts SET status = ?, recovered_order_id = ?, updated_at = ? WHERE email = ? AND status IN ('open', 'reminded_1', 'converted')"
      ).bind(status, orderId || null, now, cleanEmail).run();
    }
    if (normPh) {
      await db.prepare(
        "UPDATE abandoned_carts SET status = ?, recovered_order_id = ?, updated_at = ? WHERE phone = ? AND status IN ('open', 'reminded_1', 'converted')"
      ).bind(status, orderId || null, now, normPh).run();
    }
  } catch {}
}

/**
 * Run both Incomplete Checkout ("Complete your order") and Abandoned Cart ("Left items in bag")
 * reminders across Email + WhatsApp, guarded by D1 idempotency.
 */
export async function runRecoveryReminders(env, now = new Date()) {
  const db = env?.DB;
  if (!db) return { skipped: 'no_db' };
  await ensureAbandonedCartsTable(db);

  const [emailSettings, waSettings] = await Promise.all([
    getEmailSettings(db),
    getWhatsAppSettings(db),
  ]);

  const nowMs = now.getTime();
  const incDelayMins = Math.max(5, Number(waSettings?.recovery?.incomplete_delay_mins) || 30);
  const cartDelayMins = Math.max(5, Number(waSettings?.recovery?.cart_delay_mins) || 30);
  const incEnabled = waSettings?.recovery?.incomplete_enabled !== false;
  const cartEnabled = waSettings?.recovery?.cart_enabled !== false;

  const summary = {
    incomplete_checked: 0,
    incomplete_emailed: 0,
    incomplete_whatsapp: 0,
    carts_checked: 0,
    carts_emailed: 0,
    carts_whatsapp: 0,
  };

  // ---- 1. Incomplete Checkout Orders ("Complete your order") ----
  if (incEnabled && (emailSettings?.notifications?.customer_incomplete_order !== false || (waSettings?.enabled && waSettings?.notifications?.customer_incomplete_order !== false))) {
    const olderThan = new Date(nowMs - incDelayMins * 60 * 1000).toISOString();
    const newerThan = new Date(nowMs - 48 * 60 * 60 * 1000).toISOString();

    const pendingRes = await db.prepare(
      `SELECT * FROM orders
       WHERE status IN ('pending-payment', 'pending-deposit', 'pending')
         AND deposit_status = 'unpaid'
         AND created_at <= ?
         AND created_at >= ?
       ORDER BY created_at ASC
       LIMIT 25`
    ).bind(olderThan, newerThan).all().catch(() => null);

    const pendingOrders = pendingRes?.results || [];
    summary.incomplete_checked = pendingOrders.length;

    for (const o of pendingOrders) {
      // Skip if the customer already has a paid/shipped/delivered order placed since this pending order
      const paidAfter = await db.prepare(
        `SELECT id FROM orders
         WHERE (email = ? OR phone = ?)
           AND status IN ('paid', 'packed', 'shipped', 'delivered', 'deposit-paid')
           AND created_at >= ?
         LIMIT 1`
      ).bind(o.email || '', o.phone || '', o.created_at).first().catch(() => null);
      if (paidAfter) continue;

      if (o.email && emailSettings?.notifications?.customer_incomplete_order !== false) {
        const tpl = incompleteOrderEmail({ order: o, env });
        const wrapped = wrapEmail(env, {
          subject: tpl.subject,
          title: tpl.title,
          body: tpl.html,
          intro: tpl.intro,
          outro: tpl.outro,
          btnText: tpl.btnText,
          btnUrl: tpl.btnUrl,
          settings: emailSettings,
        });
        const er = await sendEmail(env, {
          to: o.email,
          subject: wrapped.subject,
          html: wrapped.html,
          text: wrapped.text,
          eventKey: 'customer_incomplete_order',
          settings: emailSettings,
          idempotencyKey: `order:${o.id}:incomplete_1`,
        }).catch(() => ({ ok: false }));
        if (er?.ok && !er.skipped) summary.incomplete_emailed += 1;
      }

      if (o.phone) {
        const wr = await sendWhatsAppNotification(env, {
          to: o.phone,
          eventKey: 'customer_incomplete_order',
          data: { order: o },
          settings: waSettings,
          idempotencyKey: `order:${o.id}:incomplete_1`,
        }).catch(() => ({ ok: false }));
        if (wr?.ok && !wr.skipped) summary.incomplete_whatsapp += 1;
      }
    }
  }

  // ---- 2. Abandoned Bags ("You left pieces in your bag") ----
  if (cartEnabled && (emailSettings?.notifications?.customer_abandoned_cart !== false || (waSettings?.enabled && waSettings?.notifications?.customer_abandoned_cart !== false))) {
    const olderThan = new Date(nowMs - cartDelayMins * 60 * 1000).toISOString();
    const newerThan = new Date(nowMs - 48 * 60 * 60 * 1000).toISOString();

    const cartsRes = await db.prepare(
      `SELECT * FROM abandoned_carts
       WHERE status = 'open'
         AND reminded_count = 0
         AND updated_at <= ?
         AND updated_at >= ?
       ORDER BY updated_at ASC
       LIMIT 25`
    ).bind(olderThan, newerThan).all().catch(() => null);

    const carts = cartsRes?.results || [];
    summary.carts_checked = carts.length;

    for (const cart of carts) {
      // Skip & mark recovered if shopper already placed an order after creating/updating this cart
      const existingOrder = await db.prepare(
        `SELECT id, status FROM orders
         WHERE ((email != '' AND email = ?) OR (phone != '' AND phone = ?))
           AND created_at >= ?
         LIMIT 1`
      ).bind(cart.email || '', cart.phone || '', cart.created_at).first().catch(() => null);

      if (existingOrder) {
        await db.prepare(
          "UPDATE abandoned_carts SET status = 'recovered', recovered_order_id = ?, updated_at = ? WHERE token = ?"
        ).bind(existingOrder.id, now.toISOString(), cart.token).run().catch(() => {});
        continue;
      }

      if (cart.email && emailSettings?.notifications?.customer_abandoned_cart !== false) {
        const tpl = abandonedCartEmail({ cart, env });
        const wrapped = wrapEmail(env, {
          subject: tpl.subject,
          title: tpl.title,
          body: tpl.html,
          intro: tpl.intro,
          outro: tpl.outro,
          btnText: tpl.btnText,
          btnUrl: tpl.btnUrl,
          settings: emailSettings,
        });
        const er = await sendEmail(env, {
          to: cart.email,
          subject: wrapped.subject,
          html: wrapped.html,
          text: wrapped.text,
          eventKey: 'customer_abandoned_cart',
          settings: emailSettings,
          idempotencyKey: `cart:${cart.token}:abandoned_1`,
        }).catch(() => ({ ok: false }));
        if (er?.ok && !er.skipped) summary.carts_emailed += 1;
      }

      if (cart.phone) {
        const wr = await sendWhatsAppNotification(env, {
          to: cart.phone,
          eventKey: 'customer_abandoned_cart',
          data: { cart },
          settings: waSettings,
          idempotencyKey: `cart:${cart.token}:abandoned_1`,
        }).catch(() => ({ ok: false }));
        if (wr?.ok && !wr.skipped) summary.carts_whatsapp += 1;
      }

      await db.prepare(
        "UPDATE abandoned_carts SET status = 'reminded_1', reminded_count = reminded_count + 1, last_reminded_at = ?, updated_at = ? WHERE token = ?"
      ).bind(now.toISOString(), now.toISOString(), cart.token).run().catch(() => {});
    }
  }

  return summary;
}
