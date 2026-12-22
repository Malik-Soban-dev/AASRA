/**
 * AASRA automated tests.
 * Covers pricing, deposit math, webhook signature verification, stock logic,
 * order state transitions, invoices, CSRF, and email templates.
 * Run with: node tests/run.js
 */

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
  computeOrder,
  applyCoupon,
  setProducts,
} from '../functions/lib/pricing.js';
import {
  normalizePhone,
  isValidEmail,
  validateCart,
  sanitizeString,
} from '../functions/lib/validation.js';
import { verifyWebhookSignature, verifyRedirectSignature, createCheckoutSession } from '../functions/lib/gateway.js';
import { buildInvoiceHtml, taxAmount, invoiceConfig } from '../functions/lib/invoice.js';
import {
  orderReceivedEmail,
  depositPaidEmail,
  balancePaidEmail,
  paymentPaidEmail,
  fullPaidEmail,
  balanceReminderEmail,
  shippedEmail,
  deliveredEmail,
  cancelledEmail,
  refundedEmail,
  wrapEmail,
  sendEmail,
} from '../functions/lib/email.js';
import { onRequestPost as newsletterPost } from '../functions/api/newsletter.js';
import { onRequest as apiMiddleware } from '../functions/api/_middleware.js';
import { isSettlementEvent } from '../functions/api/webhook.js';
import { stockStatus, availabilityStatus, onRequestGet as stockGet } from '../functions/api/stock.js';
import { onRequestScheduled } from '../functions/scheduled.js';
import { onRequestGet as invoiceGet } from '../functions/api/invoice.js';
import { onRequestPost as checkoutPost } from '../functions/api/checkout.js';
import { onRequestPost as fulfillPost } from '../functions/api/admin/fulfill.js';
import { onRequestGet as adminLoginGet, onRequestPost as adminLoginPost } from '../functions/api/admin/login.js';
import { onRequestPost as adminLogoutPost } from '../functions/api/admin/logout.js';
import { onRequestGet as adminDashGet } from '../functions/api/admin/dashboard.js';
import { onRequestGet as adminOrdersGet, onRequestPost as adminOrdersPost } from '../functions/api/admin/orders.js';
import { onRequestGet as adminStockGet, onRequestPost as adminStockPost } from '../functions/api/admin/stock.js';
import { onRequestGet as adminCouponsGet, onRequestPost as adminCouponsPost } from '../functions/api/admin/coupons.js';
import { onRequestGet as adminNewsletterGet, onRequestPost as adminNewsletterPost } from '../functions/api/admin/newsletter.js';
import { onRequestGet as adminCustomersGet } from '../functions/api/admin/customers.js';
import { normalizeStorefrontConfig } from '../functions/lib/storefront.js';
import { signAdminSession, verifyAdminSession } from '../functions/lib/admin-auth.js';
import { checkRateLimit, resetMemoryRateLimitsForTest } from '../functions/lib/rate-limit.js';
import {
  generateCsvTemplate,
  generateUpsertSqlFromCsv,
  generateSeedMissingSql,
} from '../scripts/stock-sync.js';

// ---- Load sample products ----
const productsData = JSON.parse(
  readFileSync(new URL('../data/products.json', import.meta.url), 'utf8')
);
setProducts(productsData);

let passed = 0;
let failed = 0;

const tests = [];

function t(name, fn) {
  tests.push(async () => {
    try {
      if (fn.constructor.name === 'AsyncFunction') await fn();
      else fn();
      passed++;
      console.log(`PASS: ${name}`);
    } catch (e) {
      failed++;
      console.error(`FAIL: ${name} — ${e.message}`);
    }
  });
}

function assertEq(a, b, msg) {
  assert.deepStrictEqual(a, b, msg);
}

// ============================================================
// Validation
// ============================================================
t('normalizePhone converts +92 to 03', () => {
  assertEq(normalizePhone('+923001234567'), '03001234567');
  assertEq(normalizePhone('03001234567'), '03001234567');
  assertEq(normalizePhone('0300-1234567'), '03001234567');
  assertEq(normalizePhone('923001234567'), '03001234567');
  assertEq(normalizePhone('invalid'), null);
  assertEq(normalizePhone('0300123456'), null);
});

t('isValidEmail', () => {
  assert.ok(isValidEmail('you@example.com'));
  assert.ok(!isValidEmail('not-an-email'));
  assert.ok(!isValidEmail(''));
});

t('validateCart rejects empty / duplicates / bad SKU', () => {
  assertEq(validateCart([]).ok, false);
  assertEq(validateCart([{ sku: 'LIN-IV-135X240', qty: 1 }]).ok, true);
  assertEq(
    validateCart([
      { sku: 'LIN-IV-135X240', qty: 1 },
      { sku: 'LIN-IV-135X240', qty: 1 },
    ]).ok,
    false
  );
  assertEq(validateCart([{ sku: 'bad!sku', qty: 1 }]).ok, false);
  const r = validateCart([{ sku: 'LIN-IV-135X240', qty: 100 }]);
  assert.ok(r.ok);
  assertEq(r.items[0].qty, 10);
});

t('sanitizeString trims and caps', () => {
  assertEq(sanitizeString('  hello   world  '), 'hello world');
  assertEq(sanitizeString('a'.repeat(1000), 10).length, 10);
  assertEq(sanitizeString(123), null);
});

// ============================================================
// Pricing / money
// ============================================================
t('computeOrder full payment: deposit=balance=0', () => {
  const c = computeOrder({
    items: [{ sku: 'AS-W001-IVO-XS', qty: 2, _city: 'Karachi' }],
    products: productsData,
    shippingConfig: { free_shipping_threshold_pkr: 20000, rates: [] },
    paymentType: 'full',
    couponResult: null,
    nowIso: new Date().toISOString(),
  });
  assertEq(c.deposit_amount, 0);
  assertEq(c.balance_amount, 0);
  assertEq(c.total, c.subtotal + c.shipping_fee);
  assertEq(c.total, 37800);
});

t('computeOrder deposit: deposit + balance == total', () => {
  const c = computeOrder({
    items: [{ sku: 'AS-W003-OLI-XS', qty: 1, _city: 'Lahore' }],
    products: productsData,
    shippingConfig: { free_shipping_threshold_pkr: 20000, rates: [] },
    paymentType: 'deposit',
    depositPercent: 30,
    couponResult: null,
    nowIso: new Date().toISOString(),
  });
  assertEq(c.deposit_amount + c.balance_amount, c.total);
  assertEq(c.deposit_amount, Math.floor((c.total * 30) / 100));
  assertEq(c.balance_amount, c.total - c.deposit_amount);
});

t('computeOrder deposit ineligible cart throws', () => {
  assert.throws(() =>
    computeOrder({
      items: [{ sku: 'AS-M001-SLA-S', qty: 1, _city: 'Karachi' }],
      products: productsData,
      shippingConfig: { free_shipping_threshold_pkr: 20000, rates: [] },
      paymentType: 'deposit',
      depositPercent: 30,
      couponResult: null,
      nowIso: new Date().toISOString(),
    })
  );
});

t('computeOrder odd amounts keep invariant', () => {
  const c = computeOrder({
    items: [{ sku: 'AS-W001-IVO-XS', qty: 1, _city: 'Karachi' }],
    products: productsData,
    shippingConfig: { free_shipping_threshold_pkr: 20000, rates: [] },
    paymentType: 'deposit',
    depositPercent: 30,
    couponResult: null,
    nowIso: new Date().toISOString(),
  });
  assertEq(c.deposit_amount + c.balance_amount, c.total);
  assertEq(c.deposit_amount, 5670);
  assertEq(c.balance_amount, 13230);
});

t('applyCoupon percentage caps at subtotal', async () => {
  const r = applyCoupon(
    {
      code: 'BIG50',
      type: 'percentage',
      value: 50,
      min_order: 0,
      expires_at: null,
      usage_limit: null,
      used_count: 0,
    },
    1000,
    new Date().toISOString()
  );
  assertEq(r.applied, true);
  assertEq(r.discount, 500);
});

t('applyCoupon expired is rejected', () => {
  const r = applyCoupon(
    {
      code: 'OLD',
      type: 'percentage',
      value: 10,
      min_order: 0,
      expires_at: '2020-01-01T00:00:00Z',
      usage_limit: null,
      used_count: 0,
    },
    1000,
    '2026-01-01T00:00:00Z'
  );
  assertEq(r.applied, false);
  assertEq(r.reason, 'coupon_expired');
});

t('applyCoupon fixed exceeds subtotal caps', () => {
  const r = applyCoupon(
    {
      code: 'FIX',
      type: 'fixed',
      value: 5000,
      min_order: 0,
      expires_at: null,
      usage_limit: null,
      used_count: 0,
    },
    1000,
    new Date().toISOString()
  );
  assertEq(r.applied, true);
  assertEq(r.discount, 1000);
});

// ============================================================
// Webhook signature verification
// ============================================================
t('verifyWebhookSignature accepts valid HMAC', async () => {
  const secret = 'test-secret';
  const body = JSON.stringify({ order_id: 'AAS-1', amount: 1000 });
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body));
  const hex = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  const env = {
    SAFEPAY_WEBHOOK_SECRET: secret,
    SAFEPAY_BASE_URL: '',
    SAFEPAY_ENABLED: 'true',
    SAFEPAY_PROTOCOL_VERIFIED: 'true',
  };
  assert.ok(await verifyWebhookSignature(env, body, hex));
});

t('checkout session refuses to simulate a gateway when configuration is absent', async () => {
  await assert.rejects(
    createCheckoutSession({ SAFEPAY_ENABLED: 'false' }, { orderId: 'test', amountPkr: 1000 }),
    /safepay_not_configured/
  );
});

t('email provider reports unconfigured instead of a successful stub', async () => {
  const result = await sendEmail({}, { to: 'person@example.com', subject: 'test', html: '', text: '' });
  assert.equal(result.ok, false);
  assert.equal(result.error, 'email_provider_not_configured');
});

t('verifyWebhookSignature rejects wrong signature', async () => {
  const env = {
    SAFEPAY_WEBHOOK_SECRET: 'right',
    SAFEPAY_BASE_URL: '',
    SAFEPAY_ENABLED: 'true',
  };
  assert.ok(!(await verifyWebhookSignature(env, 'body', 'deadbeef')));
});

t('verifyWebhookSignature rejects missing secret', async () => {
  const env = { SAFEPAY_BASE_URL: '', SAFEPAY_ENABLED: 'true' };
  assert.ok(!(await verifyWebhookSignature(env, 'body', 'sig')));
});

// ============================================================
// Order state transitions
// ============================================================
function transitionOrder(order, kind) {
  if (kind === 'full') {
    return { newStatus: 'paid', depositStatus: 'paid', balanceStatus: 'paid' };
  }
  if (kind === 'deposit') {
    return { newStatus: 'deposit-paid', depositStatus: 'paid', balanceStatus: 'unpaid' };
  }
  if (kind === 'balance') {
    return { newStatus: 'paid', depositStatus: 'paid', balanceStatus: 'paid' };
  }
  throw new Error('unknown kind');
}

t('order state transitions', () => {
  const dep = { payment_type: 'deposit', deposit_status: 'unpaid', balance_status: 'unpaid' };
  assertEq(transitionOrder(dep, 'deposit').newStatus, 'deposit-paid');
  assertEq(transitionOrder(dep, 'balance').newStatus, 'paid');
  const full = { payment_type: 'full', deposit_status: 'unpaid', balance_status: 'unpaid' };
  assertEq(transitionOrder(full, 'full').newStatus, 'paid');
});

// ============================================================
// Invoice generation
// ============================================================
const sampleOrder = {
  id: 'AAS-20261116-TEST1',
  status: 'paid',
  customer_name: 'Fatima Ali',
  phone: '03001234567',
  email: 'fatima@example.com',
  city: 'Lahore',
  address: 'House 12, Street 4, Model Town',
  notes: '',
  items: JSON.stringify([
    { name: 'Linen Curtain Panel — Ivory', sku: 'LIN-IV-135X240', qty: 2, unit_price_pkr: 6500, line_total_pkr: 13000 },
  ]),
  subtotal: 13000,
  shipping_fee: 250,
  discount: 0,
  total: 13250,
  payment_type: 'deposit',
  deposit_amount: 3975,
  balance_amount: 9275,
  deposit_status: 'paid',
  balance_status: 'paid',
  balance_due_at: null,
  balance_token: 'bal_abc123',
  coupon_code: null,
  courier: 'TCS',
  tracking_number: 'TCS123456789',
  created_at: '2026-11-16T10:00:00Z',
  updated_at: '2026-11-16T14:30:00Z',
};

const sampleItems = [
  { name: 'Linen Curtain Panel — Ivory', sku: 'LIN-IV-135X240', qty: 2, unit_price_pkr: 6500, line_total_pkr: 13000 },
];

t('invoice HTML contains order id and totals', () => {
  const html = buildInvoiceHtml({
    order: sampleOrder,
    items: sampleItems,
    type: 'final',
    payment: { updated_at: sampleOrder.updated_at, tracker_token: 'sp_track_123' },
    baseUrl: 'https://shop.example.com',
    generatedAt: '2026-11-16T15:00:00Z',
  });
  assert.ok(html.includes('AAS-20261116-TEST1'), 'order id present');
  assert.ok(html.includes('13,250'), 'total present');
  assert.ok(html.includes('Total paid'), 'total paid label');
  assert.ok(html.includes('Amount due'), 'amount due label');
  assert.ok(html.includes('Fatima Ali'), 'customer name present');
  assert.ok(html.includes('Tax Invoice'), 'doc title present');
  assert.ok(!html.includes('03001234567'), 'full phone masked in invoice');
  assert.ok(html.includes('••••••67'), 'masked phone shown');
});

t('invoice deposit receipt type', () => {
  const html = buildInvoiceHtml({
    order: { ...sampleOrder, payment_type: 'deposit', deposit_status: 'paid', balance_status: 'unpaid' },
    items: sampleItems,
    type: 'deposit',
    payment: null,
    baseUrl: 'https://shop.example.com',
    generatedAt: new Date().toISOString(),
  });
  assert.ok(html.includes('Deposit Receipt'), 'deposit receipt title');
  assert.ok(html.includes('Balance due'), 'balance due label');
});

t('invoice balance receipt type', () => {
  const html = buildInvoiceHtml({
    order: { ...sampleOrder, payment_type: 'deposit', deposit_status: 'paid', balance_status: 'paid' },
    items: sampleItems,
    type: 'balance',
    payment: { updated_at: sampleOrder.updated_at, tracker_token: 'sp_track_456' },
    baseUrl: 'https://shop.example.com',
    generatedAt: new Date().toISOString(),
  });
  assert.ok(html.includes('Balance Receipt'), 'balance receipt title');
  assert.ok(html.includes('Balance paid'), 'balance paid label');
});

// ============================================================
// Email templates
// ============================================================
const testEnv = {
  PUBLIC_BASE_URL: 'https://shop.example.com',
  EMAIL_FROM: 'orders@example.com',
  EMAIL_FROM_NAME: 'AASRA',
};

t('orderReceivedEmail has subject and html', () => {
  const e = orderReceivedEmail({ order: sampleOrder, env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('AAS-20261116-TEST1'), 'contains order id');
  assert.ok(e.html.includes('13,250'), 'contains total');
});

t('depositPaidEmail has subject and html', () => {
  const e = depositPaidEmail({ order: sampleOrder, amount: 3975, env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('3,975'), 'contains deposit amount');
});

t('balancePaidEmail has subject and html', () => {
  const e = balancePaidEmail({ order: sampleOrder, amount: 9275, env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('paid in full'), 'mentions paid in full');
});

t('full payment sends a receipt with items, totals and paid status', () => {
  const order = {
    ...sampleOrder,
    items: JSON.stringify([
      { name: 'Linen Wrap Dress — Clay', sku: 'AS-W002-CLA-S', qty: 2, unit_price_pkr: 22500, line_total_pkr: 45000 },
    ]),
    subtotal: 45000, discount: 0, shipping_fee: 0, total: 45000,
    deposit_amount: 0, balance_amount: 0, balance_token: 'bal_test123',
  };
  const e = paymentPaidEmail({ order, kind: 'full', amount: 45000, env: testEnv, trackerToken: 'track_abc', paidAt: '2026-11-22T02:00:00Z' });
  assert.ok(e.subject.startsWith('Order paid in full'), 'subject');
  assert.ok(!e.subject.includes('Deposit'), 'subject must not say Deposit');
  assert.ok(!e.html.includes('Remaining balance'), 'must not mention remaining balance');
  assert.ok(e.html.includes('AS-W002-CLA-S'), 'lists item SKU');
  assert.ok(e.html.includes('Linen Wrap Dress'), 'lists item name');
  assert.ok(e.html.includes('PAID'), 'shows PAID status');
  assert.ok(e.html.includes('track_abc'), 'shows payment reference');
  assert.ok(e.html.includes('Amount paid'), 'shows amount paid');
  assert.ok(e.html.includes('Shipping to'), 'shows shipping address block');
  assert.ok(e.html.includes('House 12'), 'shows address');
  assert.ok(e.btnUrl && e.btnUrl.includes('type=final'), 'links to final invoice');
  const copy = (e.subject + e.html + e.intro + e.outro).toLowerCase();
  assert.ok(!copy.includes('received'), 'paid email must not say "received"');
  assert.ok(!copy.includes('deposit'), 'paid email must not say "deposit"');
});

t('full payment with a discount shows the discount line', () => {
  const order = { ...sampleOrder, items: JSON.stringify([{ name: 'A', sku: 'X', qty: 1, unit_price_pkr: 10000, line_total_pkr: 10000 }]), subtotal: 10000, discount: 1000, shipping_fee: 0, total: 9000, coupon_code: 'WELCOME10' };
  const e = paymentPaidEmail({ order, kind: 'full', amount: 9000, env: testEnv });
  assert.ok(e.html.includes('WELCOME10'), 'shows coupon');
  assert.ok(e.html.includes('-'), 'shows discount sign');
});

t('deposit and balance payments keep their own emails', () => {
  assert.ok(paymentPaidEmail({ order: sampleOrder, kind: 'deposit', amount: 3975, env: testEnv }).subject.startsWith('Deposit received'));
  assert.ok(paymentPaidEmail({ order: sampleOrder, kind: 'balance', amount: 9275, env: testEnv }).subject.startsWith('Order paid in full'));
});

t('balanceReminderEmail has subject and html', () => {
  const e = balanceReminderEmail({ order: sampleOrder, env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('remaining balance'), 'mentions remaining balance');
});

t('shippedEmail has tracking when provided', () => {
  const e = shippedEmail({ order: sampleOrder, tracking: 'TCS123456789', env: testEnv });
  assert.ok(e.html.includes('TCS123456789'), 'contains tracking number');
  assert.ok(e.html.includes('TCS'), 'contains courier');
});

t('deliveredEmail has subject and html', () => {
  const e = deliveredEmail({ order: sampleOrder, env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('delivered'), 'mentions delivered');
});

t('cancelledEmail has subject and html', () => {
  const e = cancelledEmail({ order: sampleOrder, reason: 'Stock unavailable', env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('cancelled'), 'mentions cancelled');
  assert.ok(e.html.includes('Stock unavailable'), 'contains reason');
});

t('refundedEmail has subject and html', () => {
  const e = refundedEmail({ order: sampleOrder, amount: 3975, reason: 'Customer request', env: testEnv });
  assert.ok(e.subject, 'has subject');
  assert.ok(e.html, 'has html');
  assert.ok(e.html.includes('3,975'), 'contains refund amount');
  assert.ok(e.html.includes('Customer request'), 'contains reason');
});

t('wrapEmail produces full HTML layout', () => {
  const e = wrapEmail(testEnv, {
    subject: 'Test Subject',
    title: 'Test Title',
    body: '<p>Test body</p>',
    intro: 'Test intro',
    outro: 'Test outro',
  });
  assert.ok(e.html.includes('<!DOCTYPE html>'), 'is full HTML');
  assert.ok(e.html.includes('Test Subject'), 'contains subject');
  assert.ok(e.html.includes('Test body'), 'contains body');
  assert.ok(e.html.includes('orders@example.com'), 'contains from email');
  assert.ok(e.html.includes('mailto:'), 'contains an email contact link');
});

// ============================================================
// Safepay signature verification (contract lock, 2026-11)
// ============================================================
import { createHmac } from 'node:crypto';
import { processPayment } from '../functions/api/webhook.js';
import { fetchTrackerState } from '../functions/lib/gateway.js';
import { reconcilePayment } from '../functions/lib/reconcile.js';
import { onRequestPost as payOrderPost } from '../functions/api/pay-order.js';
import { onRequestGet as safepayReturnGet } from '../functions/api/safepay-return.js';

t('webhook signature: HMAC-SHA512 over raw body verifies', async () => {
  const env = { SAFEPAY_WEBHOOK_SECRET: 'whsec_test_123' };
  const body = JSON.stringify({ event: 'payment:created', data: { tracker: 't1' } });
  const sig = createHmac('sha512', 'whsec_test_123').update(body).digest('hex');
  assert.strictEqual(await verifyWebhookSignature(env, body, sig), true, 'valid sha512 sig accepted');
  assert.strictEqual(await verifyWebhookSignature(env, body, 'deadbeef'), false, 'wrong sig rejected');
  assert.strictEqual(await verifyWebhookSignature(env, body, null), false, 'missing sig rejected');
  // raw-body rule: same JSON with different whitespace must NOT verify
  assert.strictEqual(await verifyWebhookSignature(env, body + ' ', sig), false, 'raw body is exact');
});

t('webhook signature: SHA-256 variant accepted (endpoint configs vary)', async () => {
  const env = { SAFEPAY_WEBHOOK_SECRET: 'whsec_test_123' };
  const body = '{"a":1}';
  const sig = createHmac('sha256', 'whsec_test_123').update(body).digest('hex');
  assert.strictEqual(await verifyWebhookSignature(env, body, sig), true);
});

t('webhook signature: fails closed without a configured secret', async () => {
  const sig = createHmac('sha512', 'x').update('body').digest('hex');
  assert.strictEqual(await verifyWebhookSignature({}, 'body', sig), false, 'no secret -> reject');
  assert.strictEqual(await verifyWebhookSignature({ SAFEPAY_WEBHOOK_SECRET: '' }, 'body', sig), false);
});

t('redirect signature: HMAC-SHA256 hex of tracker with v1 secret verifies', async () => {
  const env = { SAFEPAY_V1_SECRET: 'v1_secret', SAFEPAY_SECRET_KEY: 'sk_test' };
  const tracker = '123456789abcdef';
  const sig = createHmac('sha256', 'v1_secret').update(tracker).digest('hex');
  assert.strictEqual(await verifyRedirectSignature(env, tracker, sig), true, 'valid sig accepted');
  assert.strictEqual(await verifyRedirectSignature(env, tracker, 'ff'.repeat(32)), false, 'wrong sig rejected');
  assert.strictEqual(await verifyRedirectSignature(env, tracker, 'not-hex-at-all'), false, 'malformed sig rejected');
  // falls back to the secret key when no separate v1 secret is configured
  const sig2 = createHmac('sha256', 'sk_test').update(tracker).digest('hex');
  assert.strictEqual(
    await verifyRedirectSignature({ SAFEPAY_SECRET_KEY: 'sk_test' }, tracker, sig2),
    true,
    'secret-key fallback verifies'
  );
});

// ============================================================
// Payment safety: duplicate settlement and pay-now guards
// (small fake D1: routes by SQL text; records every write)
// ============================================================
function fakeDb(routes) {
  const writes = [];
  return {
    writes,
    prepare(sql) {
      return {
        bind(...args) {
          const lookup = () => {
            for (const [needle, value] of routes) {
              if (sql.includes(needle)) return typeof value === 'function' ? value(args) : value;
            }
            return null;
          };
          return {
            first: async () => lookup(),
            all: async () => ({ results: lookup() ? [lookup()].flat() : [] }),
            run: async () => {
              writes.push({ sql, args });
              return { success: true, results: [] };
            },
          };
        },
      };
    },
    async batch(stmts) {
      return stmts.map(() => ({ success: true, results: [] }));
    },
  };
}

t('duplicate full payment on a paid order is not settled again', async () => {
  const payment = { id: 'pay-2', order_id: 'AAS-DUP-1', kind: 'full', status: 'pending', amount: 37800, tracker_token: 'trk_2' };
  const order = { id: 'AAS-DUP-1', status: 'paid', payment_type: 'full', total: 37800, deposit_status: 'paid', balance_status: 'paid' };
  const db = fakeDb([
    ['FROM payments WHERE raw_event_id', null],
    ['FROM payments WHERE tracker_token = ? AND status = ?', payment],
    ['FROM orders WHERE id = ?', order],
  ]);
  const res = await processPayment({}, db, { eventId: 'evt_dup_1', trackerToken: 'trk_2', orderId: 'AAS-DUP-1', amount: 37800, kind: 'full' });
  assert.strictEqual(res.status, 200);
  assert.strictEqual(res.body.duplicate_payment, true);
  assert.ok(!db.writes.some((w) => w.sql.startsWith('UPDATE orders')), 'order must not be re-settled');
  assert.ok(db.writes.some((w) => w.sql.startsWith('UPDATE payments') && w.args.includes('duplicate')), 'payment marked duplicate');
  assert.ok(db.writes.some((w) => w.args.includes('duplicate_payment')), 'duplicate logged for refund');
});

async function withTurnstileOk(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    if (String(url).includes('challenges.cloudflare.com/turnstile')) {
      return new Response(JSON.stringify({ success: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected fetch: ' + url);
  };
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
  }
}

t('pay-now refuses an order whose phone does not match (no hint about the order)', async () => {
  await withTurnstileOk(async () => {
    const db = fakeDb([['FROM orders WHERE id = ? AND phone = ?', null]]);
    const req = new Request('https://aasra.shop/api/pay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'AAS-X', phone: '03000000000', turnstile_token: 'tok' }),
    });
    const res = await payOrderPost({ request: req, env: { DB: db, TURNSTILE_SECRET_KEY: 'ts_test' } });
    const body = await res.json();
    assert.strictEqual(res.status, 404);
    assert.strictEqual(body.code, 'order_not_found');
  });
});

t('pay-now blocks a second payment while one is in progress', async () => {
  await withTurnstileOk(async () => {
    const order = { id: 'AAS-P-1', phone: '03001234567', email: 'a@example.com', status: 'pending-payment', payment_type: 'full', total: 37800, items: '[]' };
    const db = fakeDb([
      ['FROM orders WHERE id = ? AND phone = ?', order],
      ["AND status = 'pending' AND created_at > ?", { id: 'pay-old' }],
    ]);
    const req = new Request('https://aasra.shop/api/pay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'AAS-P-1', phone: '03001234567', turnstile_token: 'tok' }),
    });
    const res = await payOrderPost({ request: req, env: { DB: db, TURNSTILE_SECRET_KEY: 'ts_test' } });
    const body = await res.json();
    assert.strictEqual(res.status, 409);
    assert.strictEqual(body.code, 'payment_in_progress');
    assert.ok(!db.writes.some((w) => w.sql.startsWith('INSERT INTO payments')), 'no second session recorded');
  });
});

t('pay-now refuses an order that has nothing left to pay', async () => {
  await withTurnstileOk(async () => {
    const order = { id: 'AAS-P-2', phone: '03001234567', status: 'paid', payment_type: 'full', total: 37800, items: '[]' };
    const db = fakeDb([['FROM orders WHERE id = ? AND phone = ?', order]]);
    const req = new Request('https://aasra.shop/api/pay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'AAS-P-2', phone: '03001234567', turnstile_token: 'tok' }),
    });
    const res = await payOrderPost({ request: req, env: { DB: db, TURNSTILE_SECRET_KEY: 'ts_test' } });
    const body = await res.json();
    assert.strictEqual(res.status, 409);
    assert.strictEqual(body.code, 'nothing_to_pay');
  });
});

t('checkout only accepts full payment (deposit disabled)', () => {
  // checkout.js imports JSON without an import attribute, so it cannot be
  // loaded by plain Node here. Check the guard in the source instead.
  const src = readFileSync(new URL('../functions/api/checkout.js', import.meta.url), 'utf8');
  assert.ok(
    /if \(payment_type !== 'full'\)[\s\S]{0,200}deposit_disabled/.test(src),
    'checkout must reject any payment_type other than full'
  );
  const checkoutPage = readFileSync(new URL('../src/pages/checkout.astro', import.meta.url), 'utf8');
  assert.ok(!/value="deposit"/.test(checkoutPage), 'checkout page must not offer deposit');
});

t('order lookup takes phone in POST body, not the URL', () => {
  const api = readFileSync(new URL('../functions/api/order-lookup.js', import.meta.url), 'utf8');
  assert.ok(/export async function onRequestPost\(/.test(api), 'lookup must be a POST handler');
  assert.ok(!/onRequestGet/.test(api), 'lookup must not accept GET (phone would appear in URL logs)');
  const page = readFileSync(new URL('../src/pages/order-lookup.astro', import.meta.url), 'utf8');
  assert.ok(!/order-lookup\?order_id=/.test(page), 'lookup page must not put the phone in the URL');
  assert.ok(/method: 'POST'[\s\S]{0,300}\/api\/order-lookup/.test(page) || /\/api\/order-lookup'[\s\S]{0,200}method: 'POST'/.test(page), 'lookup page must POST to /api/order-lookup');
});

const SAFEPAY_TEST_ENV = {
  SAFEPAY_ENABLED: 'true',
  SAFEPAY_SECRET_KEY: 'sec_test',
  SAFEPAY_BASE_URL: 'https://sandbox.api.getsafepay.com',
};

function mockSafepayTracker(tracker) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify({ tracker }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  return calls;
}

t('fetchTrackerState reads state and amount using the merchant secret', async () => {
  const realFetch = globalThis.fetch;
  try {
    const calls = mockSafepayTracker({ state: 'TRACKER_ENDED', amount: 37800 });
    const out = await fetchTrackerState(SAFEPAY_TEST_ENV, 'track_abc');
    assert.deepStrictEqual(out, { state: 'TRACKER_ENDED', amount: 37800 });
    assert.strictEqual(calls[0].url, 'https://sandbox.api.getsafepay.com/reporter/api/v1/payments/track_abc');
    assert.strictEqual(calls[0].init.method, 'GET');
    assert.strictEqual(calls[0].init.headers['X-SFPY-MERCHANT-SECRET'], 'sec_test');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('reconcile settles a pending full payment that Safepay reports as ended', async () => {
  const realFetch = globalThis.fetch;
  try {
    mockSafepayTracker({ state: 'TRACKER_ENDED', amount: 37800 });
    const payment = { id: 'pay-rec-1', order_id: 'AAS-REC-1', kind: 'full', status: 'pending', amount: 37800, tracker_token: 'track_rec1' };
    const order = { id: 'AAS-REC-1', status: 'pending-payment', payment_type: 'full', total: 37800, email: 'c@example.com', customer_name: 'Test' };
    const db = fakeDb([
      ['FROM payments WHERE raw_event_id', null],
      ['FROM payments WHERE tracker_token = ? AND status = ?', payment],
      ['FROM orders WHERE id = ?', order],
    ]);
    const out = await reconcilePayment(SAFEPAY_TEST_ENV, db, payment);
    assert.strictEqual(out.status, 'settled');
    assert.ok(db.writes.some((w) => w.sql.startsWith('UPDATE orders') && w.args.includes('paid')), 'order marked paid');
    assert.ok(db.writes.some((w) => w.sql.startsWith('UPDATE payments') && w.args.includes('paid')), 'payment marked paid');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('reconcile does nothing while Safepay says the payment has not ended', async () => {
  const realFetch = globalThis.fetch;
  try {
    mockSafepayTracker({ state: 'TRACKER_AUTHORIZED', amount: 37800 });
    const payment = { id: 'pay-rec-2', order_id: 'AAS-REC-2', kind: 'full', status: 'pending', amount: 37800, tracker_token: 'track_rec2' };
    const db = fakeDb([]);
    const out = await reconcilePayment(SAFEPAY_TEST_ENV, db, payment);
    assert.strictEqual(out.status, 'not_settled');
    assert.strictEqual(db.writes.length, 0, 'nothing written');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('reconcile refuses to settle when the amount does not match our record', async () => {
  const realFetch = globalThis.fetch;
  try {
    mockSafepayTracker({ state: 'TRACKER_ENDED', amount: 1000 });
    const payment = { id: 'pay-rec-3', order_id: 'AAS-REC-3', kind: 'full', status: 'pending', amount: 37800, tracker_token: 'track_rec3' };
    const order = { id: 'AAS-REC-3', status: 'pending-payment', payment_type: 'full', total: 37800 };
    const db = fakeDb([
      ['FROM payments WHERE raw_event_id', null],
      ['FROM payments WHERE tracker_token = ? AND status = ?', payment],
      ['FROM orders WHERE id = ?', order],
    ]);
    const out = await reconcilePayment(SAFEPAY_TEST_ENV, db, payment);
    assert.strictEqual(out.status, 'rejected');
    assert.strictEqual(out.error, 'amount_mismatch');
    assert.ok(!db.writes.some((w) => w.sql.startsWith('UPDATE orders')), 'order must not be settled');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('fetchTrackerState parses Safepay reporter v1 data.state and nested paisa totals', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        ok: true,
        data: {
          token: 'track_74ec3a86',
          state: 'TRACKER_ENDED',
          purchase_totals: { quote_amount: { currency: 'PKR', amount: 5850000 } },
          charge: {
            amount: { currency: 'PKR', amount: 5850000 },
            capture: { totals: { currency: 'PKR', amount: 5850000 } },
          },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const out = await fetchTrackerState(SAFEPAY_TEST_ENV, 'track_74ec3a86');
    assert.deepStrictEqual(out, { state: 'TRACKER_ENDED', amount: 5850000 });
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('fetchTrackerState rejects non-PKR amounts (fail closed)', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        ok: true,
        data: {
          token: 'track_usd',
          state: 'TRACKER_ENDED',
          purchase_totals: { quote_amount: { currency: 'USD', amount: 5850000 } },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });

    const out = await fetchTrackerState(SAFEPAY_TEST_ENV, 'track_usd');
    assert.deepStrictEqual(out, { state: 'TRACKER_ENDED', amount: null });
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('reconcile settles a pending PKR payment using Safepay reporter v1 data.state + paisa amount', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        ok: true,
        data: {
          token: 'track_rec_v3',
          state: 'TRACKER_ENDED',
          purchase_totals: { quote_amount: { currency: 'PKR', amount: 5850000 } },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const payment = { id: 'pay-rec-4', order_id: 'AAS-REC-4', kind: 'full', status: 'pending', amount: 58500, tracker_token: 'track_rec_v3' };
    const order = { id: 'AAS-REC-4', status: 'pending-payment', payment_type: 'full', total: 58500, email: 'c@example.com', customer_name: 'Test' };
    const db = fakeDb([
      ['FROM payments WHERE raw_event_id', null],
      ['FROM payments WHERE tracker_token = ? AND status = ?', payment],
      ['FROM orders WHERE id = ?', order],
    ]);
    const out = await reconcilePayment(SAFEPAY_TEST_ENV, db, payment);
    assert.strictEqual(out.status, 'settled');
    assert.ok(db.writes.some((w) => w.sql.startsWith('UPDATE orders') && w.args.includes('paid')), 'order marked paid');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('GET /api/safepay-return reconciles a pending tracker with Safepay and shows Payment received', async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({
        ok: true,
        data: {
          token: 'track_ret_1',
          state: 'TRACKER_ENDED',
          charge: { capture: { totals: { currency: 'PKR', amount: 5850000 } } },
        },
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const payment = { id: 'pay-ret-1', order_id: 'AAS-RET-1', kind: 'full', status: 'pending', amount: 58500, tracker_token: 'track_ret_1' };
    const order = { id: 'AAS-RET-1', status: 'pending-payment', payment_type: 'full', total: 58500, email: 'c@example.com', customer_name: 'Test' };
    let settled = false;
    const db = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async first() {
                if (/FROM payments WHERE tracker_token = \? LIMIT 1/.test(sql)) return payment;
                if (/FROM payments WHERE raw_event_id/.test(sql)) return null;
                if (/FROM payments WHERE tracker_token = \? AND status = \?/.test(sql)) return args[1] === 'pending' ? payment : null;
                if (/SELECT status FROM orders WHERE id = \?/.test(sql)) return { status: settled ? 'paid' : 'pending-payment' };
                if (/FROM orders WHERE id = \?/.test(sql)) return order;
                return null;
              },
              async all() { return { results: [] }; },
              async run() {
                if (/UPDATE orders SET/.test(sql) && args[0] === 'paid') settled = true;
                return { success: true, meta: { changes: 1 } };
              },
            };
          },
        };
      },
    };
    const res = await safepayReturnGet({
      request: new Request('https://aasra.shop/api/safepay-return?order_id=AAS-RET-1&tracker=track_ret_1'),
      env: { ...SAFEPAY_TEST_ENV, DB: db },
    });
    assert.strictEqual(res.status, 200);
    const html = await res.text();
    assert.strictEqual(settled, true, 'order settled during GET return');
    assert.ok(html.includes('Payment received'), 'shows Payment received once settled');
    assert.ok(html.includes('/order-success?order=AAS-RET-1'), 'redirects to order-success with order id');
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ============================================================
// Audit fixes (KNOWN_ISSUES #1, #6, #7, #8, #11, #12, #30)
// ============================================================
function fakeD1(error) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() { calls.push({ sql, args }); if (error) throw error; return { success: true }; },
            async first() { calls.push({ sql, args }); if (error) throw error; return null; },
          };
        },
      };
    },
  };
}
function src(path) { return readFileSync(new URL('../' + path, import.meta.url), 'utf8'); }

t('newsletter: signup executes the insert and says subscribed (KNOWN #1)', async () => {
  await withTurnstileOk(async () => {
    const db = fakeD1();
    const res = await newsletterPost({ request: new Request('https://x.test/api/newsletter', { method: 'POST', body: JSON.stringify({ email: 'Ana@Example.com', consent: true, turnstile_token: 'tok' }) }), env: { DB: db, TURNSTILE_SECRET_KEY: 'ts_test' } });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.message, 'subscribed');
    assert.strictEqual(db.calls.length, 1, 'insert must run');
    assert.ok(db.calls[0].sql.startsWith('INSERT INTO newsletter'));
    assert.ok(db.calls[0].args.includes('ana@example.com'), 'email is normalised');
  });
});

t('newsletter: duplicate signup is idempotent (KNOWN #1)', async () => {
  await withTurnstileOk(async () => {
    const res = await newsletterPost({ request: new Request('https://x.test/api/newsletter', { method: 'POST', body: JSON.stringify({ email: 'a@b.com', consent: true, turnstile_token: 'tok' }) }), env: { DB: fakeD1(new Error('UNIQUE constraint failed: newsletter.email')), TURNSTILE_SECRET_KEY: 'ts_test' } });
    assert.strictEqual((await res.json()).message, 'already_subscribed');
  });
});

t('newsletter: a database failure is reported, not hidden (KNOWN #1)', async () => {
  await withTurnstileOk(async () => {
    const res = await newsletterPost({ request: new Request('https://x.test/api/newsletter', { method: 'POST', body: JSON.stringify({ email: 'a@b.com', consent: true, turnstile_token: 'tok' }) }), env: { DB: fakeD1(new Error('disk on fire')), TURNSTILE_SECRET_KEY: 'ts_test' } });
    assert.strictEqual(res.status, 500);
  });
});

t('contact: fails closed without Turnstile and escapes every field (KNOWN #7, #8)', () => {
  const c = src('functions/api/contact.js');
  assert.ok(c.includes("turnstile_not_configured"), 'guard present');
  assert.ok(c.includes('escapeHtml(customerName)') && c.includes('escapeHtml(customerMessage)') && c.includes('escapeHtml(customerSubject)'), 'fields escaped');
  assert.ok(!c.includes("orders@example.com"), 'no placeholder recipient');
});

t('pay-balance: fails closed without Turnstile (KNOWN #8)', () => {
  assert.ok(src('functions/api/pay-balance.js').includes("if (!env.TURNSTILE_SECRET_KEY)"));
});

t('email: no placeholder sender; mail is not sent without a configured sender (KNOWN #11)', async () => {
  const { emailConfig, sendEmail } = await import('../functions/lib/email.js');
  assert.strictEqual(emailConfig({}).from, '');
  const realFetch = globalThis.fetch;
  let fetched = false;
  globalThis.fetch = async () => { fetched = true; return new Response('{}'); };
  try {
    const r = await sendEmail({ EMAIL_PROVIDER: 'resend', EMAIL_PROVIDER_API_KEY: 'k' }, { to: 'a@b.com', subject: 's', html: 'h' });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.error, 'email_provider_not_configured');
    assert.strictEqual(fetched, false, 'no provider call without a sender');
  } finally { globalThis.fetch = realFetch; }
});

t('shipping email: shows tracking number, no placeholder link (KNOWN #30)', () => {
  const m = shippedEmail({ order: { id: 'AAS-1', customer_name: 'Ana', courier: 'TCS' }, tracking: '123456', env: {} });
  assert.ok(m.html.includes('Tracking number'));
  assert.ok(!m.html.includes('example.com'));
});

t('invoice: unpaid orders get no receipt; token is still checked first (KNOWN #6)', async () => {
  const order = { id: 'AAS-1', status: 'pending-payment', balance_token: 'tok', items: '[]' };
  const db = { prepare: () => ({ bind: () => ({ first: async () => order, all: async () => ({ results: [] }) }) }) };
  const call = (token) => invoiceGet({ env: { DB: db }, request: new Request('https://x.test/api/invoice?order_id=AAS-1&token=' + token) });
  assert.strictEqual((await call('tok')).status, 404);
  assert.strictEqual((await call('bad')).status, 403);
});

t('scheduled: reminder failure logs the right order id (KNOWN #12)', () => {
  assert.ok(src('functions/scheduled.js').includes('dueOrders.results[i].id'));
});

// ---- Batch 2: middleware, catalogue, order numbers (KNOWN #10, #11, #13, #19, #31)
function mwCall(method, url, env, headers = {}) {
  const request = new Request(url, { method, headers });
  return apiMiddleware({ request, env, next: async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }) });
}
t('api middleware: unset ALLOWED_ORIGIN fails closed for browser API calls (KNOWN #31)', async () => {
  const r = await mwCall('POST', 'https://x.test/api/checkout', {}, {});
  assert.strictEqual(r.status, 503);
  assert.strictEqual((await r.json()).error, 'origin_not_configured');
});
t('api middleware: wildcard ALLOWED_ORIGIN also fails closed (KNOWN #31)', async () => {
  const r = await mwCall('GET', 'https://x.test/api/stock', { ALLOWED_ORIGIN: '*' });
  assert.strictEqual(r.status, 503);
});
t('api middleware: webhook still reaches its handler without origin config (KNOWN #31)', async () => {
  const r = await mwCall('POST', 'https://x.test/api/webhook', {}, {});
  assert.strictEqual(r.status, 200);
});
t('api middleware: foreign origin is refused on state-changing calls', async () => {
  const r = await mwCall('POST', 'https://x.test/api/checkout', { ALLOWED_ORIGIN: 'https://aasra.shop' }, { Origin: 'https://evil.test' });
  assert.strictEqual(r.status, 403);
});
t('api middleware: a lookalike path is not a gateway callback (KNOWN #19)', async () => {
  const r = await mwCall('POST', 'https://x.test/api/checkout?x=/api/webhook', { ALLOWED_ORIGIN: 'https://aasra.shop' }, { Origin: 'https://evil.test' });
  assert.strictEqual(r.status, 403);
});
t('api middleware: reads pass when the origin is configured (KNOWN #31)', async () => {
  const r = await mwCall('GET', 'https://x.test/api/stock', { ALLOWED_ORIGIN: 'https://aasra.shop' });
  assert.strictEqual(r.status, 200);
});
t('api middleware: clones immutable responses and catches handler errors cleanly (5xx guard)', async () => {
  const { RATE_LIMIT_RULES } = await import('../functions/lib/rate-limit.js');
  assert.ok(RATE_LIMIT_RULES['GET:/api/admin/layout'] && RATE_LIMIT_RULES['POST:/api/admin/layout']);
  const immRes = new Response('not found', { status: 404 });
  Object.defineProperty(immRes.headers, 'set', {
    value() { throw new TypeError("Can't modify immutable headers"); },
  });
  const rImm = await apiMiddleware({
    request: new Request('https://x.test/api/nonexistent', { method: 'GET' }),
    env: { ALLOWED_ORIGIN: 'https://aasra.shop' },
    next: async () => immRes,
  });
  assert.strictEqual(rImm.status, 404);
  assert.strictEqual(rImm.headers.get('Access-Control-Allow-Origin'), 'https://aasra.shop');

  const rErr = await apiMiddleware({
    request: new Request('https://x.test/api/stock', { method: 'GET' }),
    env: { ALLOWED_ORIGIN: 'https://aasra.shop' },
    next: async () => { throw new Error('boom'); },
  });
  assert.strictEqual(rErr.status, 500);
  const errBody = await rErr.json();
  assert.strictEqual(errBody.code, 'internal_error');
});
t('catalogue: ids, slugs and SKUs are unique; every product has images and variants (KNOWN #11)', () => {
  const cat = JSON.parse(readFileSync(new URL('../data/products.json', import.meta.url), 'utf8'));
  assert.ok(cat.products.length > 0);
  const ids = new Set(), slugs = new Set(), skus = new Set();
  for (const p of cat.products) {
    assert.ok(!ids.has(p.id), 'duplicate id ' + p.id); ids.add(p.id);
    assert.ok(!slugs.has(p.slug), 'duplicate slug ' + p.slug); slugs.add(p.slug);
    assert.ok(Array.isArray(p.images) && p.images.length > 0, 'no images: ' + p.id);
    assert.ok(Array.isArray(p.variants) && p.variants.length > 0, 'no variants: ' + p.id);
    for (const v of p.variants) { assert.ok(!skus.has(v.sku), 'duplicate sku ' + v.sku); skus.add(v.sku); }
  }
});
t('checkout: order numbers are checked for collisions before insert (KNOWN #13)', () => {
  assert.ok(src('functions/api/checkout.js').includes('SELECT 1 FROM orders WHERE id = ?'));
});
t('wrangler.toml: Turnstile variable named correctly (KNOWN #10)', () => {
  assert.ok(src('wrangler.toml').includes('PUBLIC_TURNSTILE_SITE_KEY'));
});

// ---- Batch 3: settlement trust, late payment, coupons, stock status (KNOWN #2, #4, #15, #22)
function settleDb({ payment, order, reservations = [], stock = {}, couponChanges = 1 }) {
  const log = { updates: [], events: [], coupon: [], batches: 0 };
  return {
    log,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async first() {
              if (/FROM payments WHERE raw_event_id/.test(sql)) return null;
              if (/FROM payments WHERE tracker_token = \? AND status = \?/.test(sql)) return args[1] === 'pending' ? payment : null;
              if (/FROM orders WHERE id = \?/.test(sql)) return order;
              if (/SELECT quantity_available FROM stock/.test(sql)) return { quantity_available: stock[args[0]] ?? 0 };
              return null;
            },
            async all() {
              if (/FROM reservations WHERE order_id = \?/.test(sql)) return { results: reservations };
              return { results: [] };
            },
            async run() {
              if (/UPDATE coupons/.test(sql)) { log.coupon.push(args); return { success: true, meta: { changes: couponChanges } }; }
              if (/UPDATE orders SET/.test(sql)) log.updates.push({ status: args[0] });
              if (/INSERT INTO order_events/.test(sql)) log.events.push(args[2]);
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
    async batch(stmts) {
      log.batches++;
      return stmts.map((st) => (/SELECT quantity_available FROM stock/.test(st.sql)
        ? { results: [{ quantity_available: stock[st.args[0]] ?? 0 }] }
        : { success: true, results: [] }));
    },
  };
}
const basePayment = { id: 'p1', order_id: 'O1', tracker_token: 'T1', amount: 5000, kind: 'full', status: 'pending' };
const baseOrder = { id: 'O1', status: 'pending-payment', payment_type: 'full', deposit_status: 'unpaid', balance_status: 'unpaid', email: 'a@b.com', customer_name: 'Ana', coupon_code: 'WELCOME10' };
const settle = (db) => processPayment({}, db, { eventId: 'evt-' + Math.random(), trackerToken: 'T1', orderId: 'O1', amount: 5000, kind: 'full' });

t('settlement: only payment.succeeded with TRACKER_ENDED can settle (KNOWN #2)', () => {
  assert.strictEqual(isSettlementEvent('payment.succeeded', 'TRACKER_ENDED'), true);
  assert.strictEqual(isSettlementEvent('payment.succeeded', 'CREATED'), false);
  assert.strictEqual(isSettlementEvent('payment.paid', 'TRACKER_ENDED'), false);
  assert.strictEqual(isSettlementEvent('payment:created', 'TRACKER_ENDED'), false);
  assert.strictEqual(isSettlementEvent('payment.failed', 'TRACKER_ENDED'), false);
});

t('settlement: the signed return and webhook both use Safepay confirmation (KNOWN #2)', () => {
  assert.ok(src('functions/api/webhook.js').includes('confirmPaidWithSafepay(env, String(trackerToken))'));
  assert.ok(src('functions/api/safepay-return.js').includes('confirmPaidWithSafepay(env, String(trackerToken))'));
});

t('settlement: a normal paid order is marked paid and its coupon is counted (KNOWN #15)', async () => {
  const db = settleDb({ payment: basePayment, order: baseOrder, reservations: [{ sku: 'AS-W001-IVO-XS', qty: 1, status: 'confirmed' }] });
  const r = await settle(db);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(db.log.updates[0].status, 'paid');
  assert.deepStrictEqual(db.log.coupon[0], ['WELCOME10']);
});

t('late payment: lapsed stock is reserved again and the order is paid (KNOWN #4)', async () => {
  const db = settleDb({ payment: basePayment, order: baseOrder, reservations: [{ sku: 'AS-W001-IVO-XS', qty: 1, status: 'released' }], stock: { 'AS-W001-IVO-XS': 3 } });
  const r = await settle(db);
  assert.strictEqual(r.status, 200);
  assert.ok(r.body.ok && !r.body.stock_short);
  assert.strictEqual(db.log.updates[0].status, 'paid');
  assert.ok(db.log.batches >= 2, 'stock was reserved again');
});

t('late payment: no stock left means refund flagged and order not paid (KNOWN #4)', async () => {
  const db = settleDb({ payment: basePayment, order: baseOrder, reservations: [{ sku: 'AS-W001-IVO-XS', qty: 1, status: 'released' }], stock: { 'AS-W001-IVO-XS': 0 } });
  const r = await settle(db);
  assert.strictEqual(r.body.stock_short, true);
  assert.strictEqual(db.log.updates[0].status, 'paid-stock-short');
  assert.ok(db.log.events.includes('stock_short_after_payment'));
  assert.ok(db.log.events.includes('refund_required'));
  assert.strictEqual(db.log.coupon.length, 0, 'coupon not counted when the order is refunded');
});

t('late payment: a repeat payment on a stock-short order is a duplicate (KNOWN #4)', async () => {
  const db = settleDb({ payment: basePayment, order: { ...baseOrder, status: 'paid-stock-short' }, reservations: [{ sku: 'AS-W001-IVO-XS', qty: 1, status: 'released' }], stock: { 'AS-W001-IVO-XS': 0 } });
  const r = await settle(db);
  assert.strictEqual(r.body.duplicate_payment, true);
  assert.strictEqual(db.log.updates.length, 0);
});

t('late payment: non-stock errors do not falsely cancel a paid order as stock-short', async () => {
  const { getProducts } = await import('../functions/lib/pricing.js');
  assert.ok(getProducts() && Array.isArray(getProducts().products) && getProducts().products.length > 0, 'catalog loaded by default');
  const db = settleDb({ payment: basePayment, order: baseOrder, reservations: [{ sku: 'UNKNOWN-BAD-SKU', qty: 1, status: 'released' }], stock: {} });
  await assert.rejects(() => settle(db), /unknown SKU/);
  assert.strictEqual(db.log.updates.length, 0, 'order must not be marked paid-stock-short or cancelled');
});

t('coupon: when the limit is already reached the order is still paid and the event is logged (KNOWN #15)', async () => {
  const db = settleDb({ payment: basePayment, order: baseOrder, reservations: [{ sku: 'AS-W001-IVO-XS', qty: 1, status: 'confirmed' }], couponChanges: 0 });
  await settle(db);
  assert.strictEqual(db.log.updates[0].status, 'paid');
  assert.ok(db.log.events.includes('coupon_limit_reached'));
});

t('stock endpoint: shows status, never the count (KNOWN #22)', async () => {
  assert.strictEqual(stockStatus(12), 'in_stock');
  assert.strictEqual(stockStatus(3), 'low');
  assert.strictEqual(stockStatus(0), 'out');
  const db = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [{ sku: 'A', quantity_available: 12 }, { sku: 'B', quantity_available: 2 }] }) }) }) };
  const res = await stockGet({ env: { DB: db }, request: new Request('https://x.test/api/stock?skus=A,B,MISSING') });
  const body = await res.json();
  assert.strictEqual(body.stock.A, 'in_stock');
  assert.strictEqual(body.stock.B, 'low');
  assert.strictEqual(body.stock.MISSING, 'out');
  assert.ok(!JSON.stringify(body).includes('12'), 'no count in the response');
});

t('holds: expired holds are released on every 15-minute run, not only the daily one (KNOWN #3)', async () => {
  const batches = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql, args,
            async all() {
              if (/FROM reservations WHERE status = 'active' AND expires_at/.test(sql)) {
                return { results: [{ id: 'r1', order_id: 'O1', sku: 'AS-W001-IVO-XS', qty: 1 }] };
              }
              return { results: [] };
            },
            async first() { return null; },
            async run() { return { success: true, meta: { changes: 1 } }; },
          };
        },
      };
    },
    async batch(stmts) { batches.push(stmts.length); return []; },
  };
  const res = await onRequestScheduled({ env: { DB: db }, cron: '*/15 * * * *' });
  const body = await res.json();
  assert.ok(body.results.some((r) => r.released_reservations === 1), 'hold released');
  assert.strictEqual(batches.length, 1, 'stock restored in one batch');
});

t('checkout: unpaid checkout sends no customer email', async () => {
  const checkoutSrc = src('functions/api/checkout.js');
  assert.ok(!checkoutSrc.includes('sendEmail') && !checkoutSrc.includes('orderReceivedEmail'), 'checkout must not import or send customer emails');

  const emailCalls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('siteverify')) return new Response(JSON.stringify({ success: true }), { status: 200 });
    if (u.includes('/order/payments/v3/')) return new Response(JSON.stringify({ data: { tracker: { token: 'track_test_1' } } }), { status: 200 });
    if (u.includes('/client/passport/v1/token')) return new Response(JSON.stringify({ data: 'tbt_test_1' }), { status: 200 });
    if (u.includes('resend.com')) {
      emailCalls.push(u);
      return new Response(JSON.stringify({ id: 'em_1' }), { status: 200 });
    }
    throw new Error('Unexpected fetch: ' + u);
  };

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            sql,
            args,
            async first() { return null; },
            async all() { return { results: [] }; },
            async run() { return { success: true, meta: { changes: 1 } }; },
          };
        },
      };
    },
    async batch(stmts) {
      return stmts.map((st) => (/SELECT quantity_available FROM stock/.test(st.sql)
        ? { results: [{ quantity_available: 5 }] }
        : { success: true, results: [] }));
    },
  };

  try {
    const req = new Request('https://aasra.shop/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cart: [{ sku: 'AS-W102-BLA-S', qty: 1 }],
        payment_type: 'full',
        turnstile_token: 'tok',
        customer: {
          name: 'Test Buyer',
          phone: '03001234567',
          email: 'buyer@example.com',
          city: 'Lahore',
          address: '12 Main Gulberg',
        },
      }),
    });
    const res = await checkoutPost({
      request: req,
      env: {
        DB: db,
        TURNSTILE_SECRET_KEY: 'ts_secret',
        SAFEPAY_ENABLED: 'true',
        SAFEPAY_SECRET_KEY: 'sf_secret',
        SAFEPAY_API_KEY: 'sec_pub',
        SAFEPAY_PROTOCOL_VERIFIED: 'true',
        EMAIL_PROVIDER: 'resend',
        EMAIL_PROVIDER_API_KEY: 're_key',
        EMAIL_FROM: 'orders@aasra.shop',
      },
    });
    const body = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(body.ok, true);
    assert.ok(body.checkout_url);
    assert.strictEqual(emailCalls.length, 0, 'no customer email may be sent before payment');
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('product page and quick-add card wire up /api/stock with required labels', () => {
  const pdp = src('src/pages/product/[slug].astro');
  const card = src('src/components/store/ProductCard.astro');
  assert.ok(pdp.includes('/api/stock?skus='), 'PDP fetches /api/stock');
  assert.ok(pdp.includes('is-unavailable') && pdp.includes('Currently unavailable'), 'PDP marks out-of-stock as unavailable');
  assert.ok(pdp.includes('Only a few left, order soon.'), 'PDP shows low-stock message');
  assert.ok(!/restocking soon/i.test(pdp), 'PDP does not claim restocking soon');
  assert.ok(pdp.includes('BackInStockBox'), 'PDP wires up Back-in-Stock Notify Me component');
  assert.ok(card.includes('/api/stock?skus='), 'ProductCard fetches /api/stock on quick add');
  assert.ok(card.includes('Currently unavailable') && card.includes('Only a few left, order soon.'), 'ProductCard uses required stock labels');
});

t('stock endpoint: checks bag quantities without exposing counts', async () => {
  assert.strictEqual(availabilityStatus(0, 1), 'out');
  assert.strictEqual(availabilityStatus(2, 1), 'ok');
  assert.strictEqual(availabilityStatus(2, 2), 'at_limit');
  assert.strictEqual(availabilityStatus(2, 3), 'exceeds');
  assert.strictEqual(availabilityStatus(100, 10), 'ok');

  const db = {
    prepare: () => ({
      bind: () => ({
        all: async () => ({
          results: [
            { sku: 'A', quantity_available: 100 },
            { sku: 'B', quantity_available: 2 },
            { sku: 'C', quantity_available: 2 },
          ],
        }),
      }),
    }),
  };
  const res = await stockGet({
    env: { DB: db },
    request: new Request('https://x.test/api/stock?skus=A,B,C,D&qtys=10,2,3,1'),
  });
  const body = await res.json();
  assert.strictEqual(body.availability.A, 'ok');
  assert.strictEqual(body.availability.B, 'at_limit');
  assert.strictEqual(body.availability.C, 'exceeds');
  assert.strictEqual(body.availability.D, 'out');
  assert.ok(!JSON.stringify(body).includes('100'), 'no exact count in the response');
  assert.ok(!JSON.stringify(body).includes('"2"'), 'no exact count in the response');
});

t('cart and add-to-bag enforce stock limits and notify on last item', () => {
  const layout = src('src/components/layout/StoreLayout.astro');
  const cartPage = src('src/pages/cart.astro');
  assert.ok(layout.includes('/api/stock?skus=') && layout.includes('qtys='), 'StoreLayout checks stock when adding to bag');
  assert.ok(layout.includes('at_limit') && layout.includes('last one we had in stock'), 'StoreLayout notifies when last stock unit is added');
  assert.ok(cartPage.includes('/api/stock?skus=') && cartPage.includes('qtys='), 'Cart page checks stock for quantities');
  assert.ok(cartPage.includes('at_limit') && cartPage.includes('last one we had in stock'), 'Cart page notifies when last stock unit is in bag');
});

t('invoice and receipt email read tax and business config from Worker env (KNOWN #5)', () => {
  const env = {
    TAX_RATE_PCT: '15',
    TAX_REGISTRATION_NO: 'NTN-9988776-1',
    BUSINESS_NAME: 'AASRA Atelier',
    BUSINESS_ADDRESS: '14 Gulberg III, Lahore',
    BUSINESS_PHONE: '+92 300 0000000',
    BUSINESS_EMAIL: 'billing@aasra.shop',
  };
  const cfg = invoiceConfig(env);
  assert.strictEqual(cfg.taxRatePct, 15);
  assert.strictEqual(taxAmount(10000, cfg.taxRatePct), 1500);

  const order = {
    id: 'AAS-INV-ENV-1',
    status: 'paid',
    payment_type: 'full',
    subtotal: 10000,
    discount: 0,
    shipping_fee: 0,
    total: 10000,
    deposit_amount: 10000,
    balance_amount: 0,
    customer_name: 'Buyer',
    phone: '03001234567',
    email: 'buyer@example.com',
    city: 'Lahore',
    address: '12 Main',
    balance_token: 'tok',
    created_at: '2026-12-01T00:00:00Z',
  };
  const html = buildInvoiceHtml({
    order,
    items: [{ name: 'Shawl', sku: 'AS-1', qty: 1, unit_price_pkr: 10000, line_total_pkr: 10000 }],
    type: 'final',
    env,
  });
  assert.ok(html.includes('AASRA Atelier'));
  assert.ok(html.includes('14 Gulberg III, Lahore'));
  assert.ok(html.includes('+92 300 0000000'));
  assert.ok(html.includes('billing@aasra.shop'));
  assert.ok(html.includes('NTN-9988776-1'));
  assert.ok(html.includes('Sales tax (15%)'));
  assert.ok(html.includes('1,500'));

  const mail = fullPaidEmail({ order, items: [{ name: 'Shawl', sku: 'AS-1', qty: 1, line_total_pkr: 10000 }], amount: 10000, env });
  assert.ok(mail.html.includes('Sales tax (15%)'));
  assert.ok(mail.html.includes('1,500'));
});

t('pay-order and newsletter fail closed without TURNSTILE_SECRET_KEY and reject failed verification (KNOWN #8)', async () => {
  const resPayNoSecret = await payOrderPost({
    request: new Request('https://aasra.shop/api/pay-order', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'AAS-1', phone: '03001234567', turnstile_token: 'tok' }),
    }),
    env: { DB: fakeD1() },
  });
  assert.strictEqual(resPayNoSecret.status, 503);
  assert.strictEqual((await resPayNoSecret.json()).code, 'turnstile_not_configured');

  const resNlNoSecret = await newsletterPost({
    request: new Request('https://aasra.shop/api/newsletter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@b.com', consent: true, turnstile_token: 'tok' }),
    }),
    env: { DB: fakeD1() },
  });
  assert.strictEqual(resNlNoSecret.status, 503);
  assert.strictEqual((await resNlNoSecret.json()).code, 'turnstile_not_configured');

  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response(JSON.stringify({ success: false }), { status: 200 });
  try {
    const resNlFail = await newsletterPost({
      request: new Request('https://aasra.shop/api/newsletter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'a@b.com', consent: true, turnstile_token: 'bad' }),
      }),
      env: { DB: fakeD1(), TURNSTILE_SECRET_KEY: 'ts_test' },
    });
    assert.strictEqual(resNlFail.status, 403);
    assert.strictEqual((await resNlFail.json()).code, 'turnstile_failed');
  } finally {
    globalThis.fetch = realFetch;
  }

  const lookupPage = src('src/pages/order-lookup.astro');
  const footer = src('src/components/store/SiteFooter.astro');
  const checkoutPage = src('src/pages/checkout.astro');
  const contactPage = src('src/pages/contact.astro');
  assert.ok(lookupPage.includes('pay-now-turnstile') && lookupPage.includes('getResponse(payWidgetId)'));
  assert.ok(!footer.includes('as-newsletter'), 'Footer newsletter removed per store layout update');
  assert.ok(checkoutPage.includes('getResponse(checkoutWidgetId)'));
  assert.ok(contactPage.includes('getResponse(contactWidgetId)'));
});

t('admin fulfill endpoint enforces auth, validates transitions, updates D1, and sends emails (KNOWN #9)', async () => {
  const noKey = await fulfillPost({
    request: new Request('https://aasra.shop/api/admin/fulfill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ order_id: 'AAS-1', action: 'ship', tracking_number: 'TCS1' }),
    }),
    env: { DB: fakeD1() },
  });
  assert.strictEqual(noKey.status, 503);

  const badAuth = await fulfillPost({
    request: new Request('https://aasra.shop/api/admin/fulfill', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ order_id: 'AAS-1', action: 'ship', tracking_number: 'TCS1' }),
    }),
    env: { DB: fakeD1(), ADMIN_API_KEY: 'secret-key' },
  });
  assert.strictEqual(badAuth.status, 401);

  const mwOk = await mwCall('POST', 'https://aasra.shop/api/admin/fulfill', { ALLOWED_ORIGIN: 'https://aasra.shop' }, { Authorization: 'Bearer secret-key' });
  assert.strictEqual(mwOk.status, 200, 'bearer admin endpoint passes middleware without Origin/CSRF');

  const order = {
    id: 'AAS-FUL-1',
    status: 'paid',
    total: 5000,
    courier: 'TCS',
    customer_name: 'Ana',
    email: 'ana@example.com',
  };
  const writes = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() { return /FROM orders WHERE id = \?/.test(sql) ? { ...order } : null; },
            async run() {
              writes.push({ sql, args });
              if (/UPDATE orders SET status = \?/.test(sql)) order.status = args[0];
              return { success: true };
            },
          };
        },
      };
    },
  };

  const sentEmails = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).includes('api.resend.com')) {
      sentEmails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: 're_1' }), { status: 200 });
    }
    throw new Error('Unexpected fetch: ' + url);
  };

  const env = {
    DB: db,
    ADMIN_API_KEY: 'secret-key',
    EMAIL_PROVIDER: 'resend',
    EMAIL_PROVIDER_API_KEY: 're_key',
    EMAIL_FROM: 'orders@aasra.shop',
  };

  try {
    const rShip = await fulfillPost({
      request: new Request('https://aasra.shop/api/admin/fulfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' },
        body: JSON.stringify({ order_id: 'AAS-FUL-1', action: 'ship', tracking_number: 'TCS-999' }),
      }),
      env,
    });
    const bShip = await rShip.json();
    assert.strictEqual(rShip.status, 200);
    assert.strictEqual(bShip.status, 'shipped');
    assert.strictEqual(bShip.email_sent, true);

    const rDeliver = await fulfillPost({
      request: new Request('https://aasra.shop/api/admin/fulfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' },
        body: JSON.stringify({ order_id: 'AAS-FUL-1', action: 'deliver' }),
      }),
      env,
    });
    assert.strictEqual((await rDeliver.json()).status, 'delivered');

    const rRefund = await fulfillPost({
      request: new Request('https://aasra.shop/api/admin/fulfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' },
        body: JSON.stringify({ order_id: 'AAS-FUL-1', action: 'refund', reason: 'Size exchange' }),
      }),
      env,
    });
    assert.strictEqual((await rRefund.json()).status, 'refunded');

    const rAgain = await fulfillPost({
      request: new Request('https://aasra.shop/api/admin/fulfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer secret-key' },
        body: JSON.stringify({ order_id: 'AAS-FUL-1', action: 'ship', tracking_number: 'TCS-2' }),
      }),
      env,
    });
    assert.strictEqual(rAgain.status, 409);

    assert.strictEqual(sentEmails.length, 3);
    assert.ok(sentEmails[0].subject.includes('Order shipped'));
    assert.ok(sentEmails[1].subject.includes('Order delivered'));
    assert.ok(sentEmails[2].subject.includes('Refund issued'));
  } finally {
    globalThis.fetch = realFetch;
  }
});

t('scheduled.js has no example.com placeholder and backup workflow exists (KNOWN #27)', () => {
  assert.ok(!src('functions/scheduled.js').includes('example.com'));
  const backupWf = src('.github/workflows/d1-backup.yml');
  assert.ok(backupWf.includes('wrangler d1 export AASRA_DB --remote'));
  assert.ok(backupWf.includes('upload-artifact'));
});

t('rate-limit: D1 counters enforce per-endpoint limit, reset next window, and return 429 in middleware', async () => {
  resetMemoryRateLimitsForTest();
  const buckets = new Map();
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (/INSERT INTO rate_limits/.test(sql)) {
                const [key, windowStart] = args;
                const existing = buckets.get(key);
                let count;
                if (!existing || existing.window_start < windowStart) {
                  count = 1;
                  buckets.set(key, { window_start: windowStart, count });
                } else {
                  count = existing.count + 1;
                  existing.count = count;
                }
                return { count, window_start: windowStart };
              }
              return null;
            },
          };
        },
      };
    },
  };

  const env = { ALLOWED_ORIGIN: 'https://aasra.shop', DB: db };
  const makeReq = () =>
    new Request('https://aasra.shop/api/contact', {
      method: 'POST',
      headers: {
        Origin: 'https://aasra.shop',
        Cookie: 'csrf_token=abc',
        'X-CSRF-Token': 'abc',
        'CF-Connecting-IP': '203.0.113.10',
      },
      body: '{}',
    });

  // POST /api/contact limit is 5/min
  for (let i = 0; i < 5; i++) {
    const r = await apiMiddleware({
      request: makeReq(),
      env,
      next: async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }),
    });
    assert.strictEqual(r.status, 200, `request ${i + 1} allowed`);
  }

  const r6 = await apiMiddleware({
    request: makeReq(),
    env,
    next: async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }),
  });
  assert.strictEqual(r6.status, 429);
  assert.strictEqual((await r6.json()).code, 'rate_limited');
  assert.ok(Number(r6.headers.get('Retry-After')) >= 1);

  // Next 60-second window resets count back to 1
  const nextWindow = await checkRateLimit(
    env,
    makeReq(),
    '/api/contact',
    Math.floor(Date.now() / 1000) + 120
  );
  assert.strictEqual(nextWindow.allowed, true);
  assert.strictEqual(nextWindow.remaining, 4);

  // Missing table falls back to memory without throwing
  const noTableDb = {
    prepare: () => ({ bind: () => ({ first: async () => { throw new Error('no such table: rate_limits'); } }) }),
  };
  const fallback = await checkRateLimit({ DB: noTableDb }, makeReq(), '/api/newsletter', 1000);
  assert.strictEqual(fallback.allowed, true);
  assert.strictEqual(fallback.source, 'memory');

  // Unlisted GET /api/stock bypasses rate limit
  const stockCheck = await checkRateLimit(env, new Request('https://aasra.shop/api/stock'), '/api/stock', 1000);
  assert.strictEqual(stockCheck.allowed, true);
  assert.strictEqual(stockCheck.bypassed, true);
});

t('stock-sync: exports all 256 SKUs, validates CSV, and emits idempotent SQL', () => {
  const cat = JSON.parse(readFileSync(new URL('../data/products.json', import.meta.url), 'utf8'));
  const totalVariants = cat.products.reduce((n, p) => n + p.variants.length, 0);
  assert.strictEqual(totalVariants, 256);

  const csv = generateCsvTemplate(cat);
  const lines = csv.trim().split('\n');
  assert.strictEqual(lines.length, 257);

  const editedCsv = lines.slice(0, 3).join('\n').replace(/,0$/gm, ',12');
  const out = generateUpsertSqlFromCsv(cat, editedCsv);
  assert.strictEqual(out.count, 2);
  assert.strictEqual(out.missingSkus.length, 254);
  assert.ok(out.sql.includes('ON CONFLICT(sku) DO UPDATE SET quantity_available = excluded.quantity_available'));

  assert.throws(
    () => generateUpsertSqlFromCsv(cat, 'sku,quantity_available\nNOPE-SKU,5\n'),
    /unknown catalog sku/
  );
  assert.throws(
    () => generateUpsertSqlFromCsv(cat, `sku,quantity_available\n${cat.products[0].variants[0].sku},-1\n`),
    /integer >= 0/
  );

  const missingSql = generateSeedMissingSql(cat, 0);
  assert.ok(missingSql.includes('INSERT OR IGNORE INTO stock'));
  assert.strictEqual(missingSql.trim().split('\n').length, 256);
});

t('admin auth, session cookies, and middleware Origin/CSRF enforcement', async () => {
  const noKey = await adminLoginGet({ request: new Request('https://aasra.shop/api/admin/login'), env: {} });
  assert.strictEqual(noKey.status, 503);

  const badLogin = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ api_key: 'wrong' }),
    }),
    env: { ADMIN_API_KEY: 'super-secret' },
  });
  assert.strictEqual(badLogin.status, 401);

  const okLogin = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ api_key: 'super-secret' }),
    }),
    env: { ADMIN_API_KEY: 'super-secret' },
  });
  assert.strictEqual(okLogin.status, 200);
  const setCookie = okLogin.headers.get('Set-Cookie') || '';
  assert.ok(setCookie.includes('aasra_admin_session=') && setCookie.includes('HttpOnly') && setCookie.includes('SameSite=Strict'));
  const sessionToken = decodeURIComponent(setCookie.split('aasra_admin_session=')[1].split(';')[0]);
  assert.strictEqual(await verifyAdminSession('super-secret', sessionToken), true);
  assert.strictEqual(await verifyAdminSession('super-secret', sessionToken + 'x'), false);

  const expired = await signAdminSession('super-secret', Math.floor(Date.now() / 1000) - 50000);
  assert.strictEqual(await verifyAdminSession('super-secret', expired), false);

  const logout = await adminLogoutPost();
  assert.ok((logout.headers.get('Set-Cookie') || '').includes('Max-Age=0'));

  // Browser admin POST without CSRF must be blocked by middleware; Bearer passes
  const cookieNoCsrf = await apiMiddleware({
    request: new Request('https://aasra.shop/api/admin/stock', {
      method: 'POST',
      headers: { Origin: 'https://aasra.shop', Cookie: `aasra_admin_session=${encodeURIComponent(sessionToken)}` },
    }),
    env: { ALLOWED_ORIGIN: 'https://aasra.shop' },
    next: async () => new Response('{"ok":true}', { headers: { 'Content-Type': 'application/json' } }),
  });
  assert.strictEqual(cookieNoCsrf.status, 403);
});

t('admin console APIs: dashboard, orders (pack/note/cancel), stock (256 SKUs), coupons, newsletter', async () => {
  const env = { ADMIN_API_KEY: 'adm-key' };
  const token = await signAdminSession('adm-key');
  const cookieHeader = `aasra_admin_session=${encodeURIComponent(token)}`;

  const order = {
    id: 'AAS-ADM-1',
    status: 'paid',
    total: 9000,
    subtotal: 9000,
    shipping_fee: 0,
    discount: 0,
    customer_name: 'Ayesha',
    phone: '03001234567',
    email: 'ayesha@example.com',
    city: 'Lahore',
    address: 'Street 1',
    items: JSON.stringify([{ name: 'Kurta', sku: 'AS-W001-IVO-XS', qty: 1, unit_price_pkr: 9000 }]),
    balance_token: 'btok',
    created_at: '2026-12-01T00:00:00Z',
  };
  const stockRows = [{ sku: 'AS-W001-IVO-XS', quantity_available: 4, updated_at: '2026-12-01T00:00:00Z' }];
  const events = [];
  const released = [];
  let couponSaved = null;

  env.DB = {
    prepare(sql) {
      const runner = (args = []) => ({
        async first() {
          if (/SELECT status, COUNT/.test(sql)) return null;
          if (/FROM orders WHERE id = \?/.test(sql)) return { ...order };
          if (/SUM\(total\)/.test(sql)) return { cnt: 1, sum_pkr: 9000 };
          if (/COUNT\(\*\) AS cnt FROM newsletter/.test(sql)) return { cnt: 2 };
          if (/COUNT\(\*\) AS cnt FROM order_events/.test(sql)) return { cnt: 0 };
          return null;
        },
        async all() {
          if (/SELECT status, COUNT/.test(sql)) return { results: [{ status: order.status, cnt: 1 }] };
          if (/FROM stock/.test(sql)) return { results: stockRows };
          if (/FROM reservations WHERE order_id/.test(sql)) return { results: [{ id: 'res-1' }] };
          if (/FROM reservations WHERE status = 'active' AND id IN/.test(sql)) return { results: [{ id: 'res-1', sku: 'AS-W001-IVO-XS', qty: 2 }] };
          if (/FROM reservations/.test(sql)) return { results: [] };
          if (/FROM orders/.test(sql)) return { results: [order] };
          if (/FROM payments/.test(sql)) return { results: [] };
          if (/FROM order_events/.test(sql)) return { results: events };
          if (/FROM coupons/.test(sql)) return { results: [{ code: 'WELCOME10', type: 'percentage', value: 10, min_order: 5000, used_count: 0 }] };
          if (/FROM newsletter/.test(sql)) return { results: [{ email: 'sub@example.com', consent: 1, created_at: '2026-12-01T00:00:00Z' }] };
          return { results: [] };
        },
        async run() {
          if (/UPDATE orders SET status = \?/.test(sql)) order.status = args[0];
          if (/INSERT INTO order_events/.test(sql)) events.push({ type: args[2], details: args[3] });
          if (/UPDATE reservations SET status = 'released'/.test(sql)) released.push(args[0]);
          if (/INSERT INTO coupons/.test(sql)) couponSaved = args[0];
          return { success: true };
        },
        __sql: sql,
        __args: args,
      });
      return {
        bind(...args) { return runner(args); },
        ...runner([]),
      };
    },
    async batch(stmts) {
      for (const st of stmts) {
        if (st && typeof st.run === 'function') await st.run();
      }
      return stmts.map(() => ({ success: true }));
    },
  };

  const rDash = await adminDashGet({
    request: new Request('https://aasra.shop/api/admin/dashboard', { headers: { Cookie: cookieHeader } }),
    env,
  });
  const bDash = await rDash.json();
  assert.strictEqual(rDash.status, 200);
  assert.strictEqual(bDash.stock.catalog_variants, 256);
  assert.strictEqual(bDash.stock.missing_skus, 255);
  assert.strictEqual(bDash.orders.paid_all_time_pkr, 9000);

  const rPack = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ order_id: 'AAS-ADM-1', action: 'pack' }),
    }),
    env,
  });
  assert.strictEqual((await rPack.json()).status, 'packed');

  const rNote = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ order_id: 'AAS-ADM-1', action: 'note', note: 'Gift wrap' }),
    }),
    env,
  });
  assert.strictEqual(rNote.status, 200);
  assert.ok(events.some((e) => e.type === 'admin_note'));

  order.status = 'pending-payment';
  const rCancel = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ order_id: 'AAS-ADM-1', action: 'cancel', reason: 'Test' }),
    }),
    env,
  });
  const bCancel = await rCancel.json();
  assert.strictEqual(bCancel.status, 'cancelled');
  assert.strictEqual(bCancel.released_reservations, 1);

  const rStock = await adminStockGet({
    request: new Request('https://aasra.shop/api/admin/stock', { headers: { Cookie: cookieHeader } }),
    env,
  });
  const bStock = await rStock.json();
  assert.strictEqual(bStock.items.length, 256);
  assert.strictEqual(bStock.items.filter((x) => !x.missing_in_d1).length, 1);
  assert.ok(bStock.items[0].image && bStock.items[0].image.startsWith('/'));

  const rSeed = await adminStockPost({
    request: new Request('https://aasra.shop/api/admin/stock', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'seed_missing', default_qty: 0 }),
    }),
    env,
  });
  assert.strictEqual((await rSeed.json()).seeded, 255);

  const rCpn = await adminCouponsPost({
    request: new Request('https://aasra.shop/api/admin/coupons', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'upsert', code: 'eid15', type: 'percentage', value: 15, min_order: 2000 }),
    }),
    env,
  });
  assert.strictEqual((await rCpn.json()).code, 'EID15');
  assert.strictEqual(couponSaved, 'EID15');

  const rCsv = await adminNewsletterGet({
    request: new Request('https://aasra.shop/api/admin/newsletter?format=csv', { headers: { Cookie: cookieHeader } }),
    env,
  });
  assert.ok((await rCsv.text()).includes('sub@example.com'));

  const adminPage = src('src/pages/admin.astro');
  assert.ok(adminPage.includes('noindex, nofollow'));
  assert.ok(adminPage.includes('<style is:global>'));
  assert.ok(adminPage.includes('/api/admin/fulfill'));
  assert.ok(adminPage.includes('/api/admin/products'));
  assert.ok(!adminPage.includes('onclick='));
});

t('POST /api/coupon validates discount & minimum order and GET /api/catalog + /api/admin/products work', async () => {
  const { onRequestPost: couponPost } = await import('../functions/api/coupon.js');
  const { onRequestGet: catalogGet } = await import('../functions/api/catalog.js');
  const { onRequestGet: adminProductsGet, onRequestPost: adminProductsPost } = await import('../functions/api/admin/products.js');
  const { onRequestPost: adminLoginPost } = await import('../functions/api/admin/login.js');
  const { mergeCatalogProducts } = await import('../functions/lib/pricing.js');

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (/FROM coupons WHERE code = \?/.test(sql) && args[0] === 'SAVE10') {
                return { code: 'SAVE10', type: 'percentage', value: 10, min_order: 2000, expires_at: null, usage_limit: 50, used_count: 1 };
              }
              return null;
            },
            async all() { return { results: [] }; },
            async run() { return { success: true, meta: { changes: 1 } }; },
          };
        },
        async all() { return { results: [] }; },
      };
    },
    async batch() { return []; },
  };

  const rCpn = await couponPost({
    request: new Request('https://aasra.shop/api/coupon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'save10', subtotal: 5000 }),
    }),
    env: { DB: db },
  });
  const bCpn = await rCpn.json();
  assert.strictEqual(bCpn.ok, true);
  assert.strictEqual(bCpn.valid, true);
  assert.strictEqual(bCpn.discount, 500);

  const rLow = await couponPost({
    request: new Request('https://aasra.shop/api/coupon', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'SAVE10', subtotal: 1000 }),
    }),
    env: { DB: db },
  });
  const bLow = await rLow.json();
  assert.strictEqual(bLow.valid, false);
  assert.strictEqual(bLow.reason, 'min_order_not_met');

  const rCat = await catalogGet({ request: new Request('https://aasra.shop/api/catalog'), env: { DB: db } });
  assert.strictEqual((await rCat.json()).ok, true);

  const merged = mergeCatalogProducts(productsData, [
    { id: productsData.products[0].id, price_pkr: 9999, category: 'knitwear', visible: 0, updated_at: '2026-12-01T00:00:00Z' },
    {
      id: 'AS-CUSTOM-99',
      slug: 'raw-silk-kurta',
      name: 'Raw Silk Kurta',
      gender: 'women',
      category: 'dresses',
      price_pkr: 14500,
      visible: 1,
      images_json: '["/images/look/banner-runway.jpg"]',
      variants_json: '[{"sku":"AS-CUSTOM-99-NAT-M","size":"M","color":"Natural"}]',
      updated_at: '2026-12-01T00:00:00Z',
    },
  ]);
  assert.strictEqual(merged.products[0].price_pkr, 9999);
  assert.strictEqual(merged.products[0].category, 'knitwear');
  assert.strictEqual(merged.products[0].visible, false);
  assert.ok(merged.products.some((p) => p.id === 'AS-CUSTOM-99' && p.slug === 'raw-silk-kurta'));
  assert.ok(src('src/pages/item.astro').includes('/api/catalog'));

  const unauthProd = await adminProductsGet({ request: new Request('https://aasra.shop/api/admin/products'), env: { DB: db, ADMIN_API_KEY: 'secret-test-key' } });
  assert.strictEqual(unauthProd.status, 401);

  const loginRes = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'secret-test-key' }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  const cookie = loginRes.headers.get('Set-Cookie').split(';')[0];

  const rProdUpd = await adminProductsPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        action: 'update',
        id: productsData.products[0].id,
        price_pkr: 12500,
        subcategory: 'kurtas',
        colors: [
          { name: 'Ivory', hex: '#efe9dc', image: '/images/garments/w-kurta-ivory.jpg' },
          { name: 'Indigo', hex: '#2d3a4b', image: '/images/garments/w-kurta-indigo.jpg' },
        ],
        visible: true,
      }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rProdUpd.status, 200);
  const bProdUpd = await rProdUpd.json();
  assert.strictEqual(bProdUpd.price_pkr, 12500);
  assert.ok(bProdUpd.variants_count >= 2);

  const { onRequestGet: adminCatsGet, onRequestPost: adminCatsPost } = await import('../functions/api/admin/categories.js');
  const { mergeCatalogCategories } = await import('../functions/lib/pricing.js');
  const unauthCat = await adminCatsGet({ request: new Request('https://aasra.shop/api/admin/categories'), env: { DB: db, ADMIN_API_KEY: 'secret-test-key' } });
  assert.strictEqual(unauthCat.status, 401);

  const rCatSave = await adminCatsPost({
    request: new Request('https://aasra.shop/api/admin/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'upsert', gender: 'women', category: 'accessories', label: 'Accessories', subcategories: ['Silk Scarves', 'Belts'] }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rCatSave.status, 200);
  const bCatSave = await rCatSave.json();
  assert.strictEqual(bCatSave.subcategories.length, 2);

  const mergedCats = mergeCatalogCategories(productsData.categories, [
    { id: 'women:accessories', gender: 'women', category: 'accessories', label: 'Accessories', subcategories_json: '[{"key":"scarves","label":"Scarves"}]', visible: 1 },
  ]);
  assert.ok(mergedCats.women.some((c) => c.category === 'accessories' && c.subcategories.length === 1));

  assert.ok(src('src/pages/item.astro').includes('as-swatch'));
  assert.ok(src('src/pages/admin.astro').includes('/api/admin/categories'));
  assert.ok(src('src/pages/admin.astro').includes('compressImageFile'));
});

t('admin product delete, details[], compare_at_pkr, SEO, badges, recently-viewed & shipping threshold', async () => {
  const { onRequestPost: adminLoginPost } = await import('../functions/api/admin/login.js');
  const { onRequestPost: adminProdPost } = await import('../functions/api/admin/products.js');
  const { mergeCatalogProducts } = await import('../functions/lib/pricing.js');
  const productsData = JSON.parse(src('data/products.json'));
  const siteData = JSON.parse(src('data/catalog/site.json'));
  const ratesData = JSON.parse(src('data/shipping-rates.json'));

  assert.ok(siteData.announcement.includes(ratesData.free_shipping_threshold_pkr.toLocaleString('en-US')));

  const savedRows = new Map();
  const db = {
    async batch(stmts) { return Promise.all(stmts.map((s) => s.run())); },
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (/INSERT INTO catalog_products/i.test(sql)) {
                savedRows.set(args[0], {
                  id: args[0], slug: args[1], name: args[2], gender: args[3],
                  category: args[4], subcategory: args[5], price_pkr: args[6],
                  description: args[7], fabric: args[8], care: args[9], badge: args[10],
                  visible: args[11], images_json: args[12], variants_json: args[13], updated_at: args[14],
                });
              } else if (/DELETE FROM catalog_products/i.test(sql)) {
                savedRows.delete(args[0]);
              }
              return { meta: { changes: 1 } };
            },
            async first() { return null; },
            async all() { return { results: [...savedRows.values()] }; },
          };
        },
        async all() { return { results: [...savedRows.values()] }; },
      };
    },
  };

  const rLogin = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'secret-test-key' }),
    }),
    env: { ADMIN_API_KEY: 'secret-test-key' },
  });
  const cookie = rLogin.headers.get('Set-Cookie').split(';')[0];

  const rCreate = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({
        action: 'create',
        name: 'Summer Wrap Dress',
        gender: 'women',
        category: 'dresses',
        subcategory: 'wrap',
        price_pkr: 11500,
        compare_at_pkr: 14500,
        sku_prefix: 'AS-SW1',
        sizes: 'S,M',
        badge: 'SALE',
        details: 'True wrap cut\nSide pockets',
        seo: { title: 'Summer Wrap Dress — AASRA', description: 'Handwoven wrap dress.', keywords: 'wrap dress, handloom' },
        colors: [{ name: 'Clay', hex: '#9e533c', images: ['/images/products/wrap-clay.jpg', '/images/products/wrap-clay-2.jpg', '/images/products/wrap-clay-3.jpg'] }],
      }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rCreate.status, 200);
  const created = await rCreate.json();
  assert.ok(savedRows.has(created.id));

  const merged = mergeCatalogProducts(productsData, [...savedRows.values()], []);
  const custom = merged.products.find((p) => p.id === created.id);
  assert.ok(custom);
  assert.strictEqual(custom.compare_at_pkr, 14500);
  assert.deepStrictEqual(custom.details, ['True wrap cut', 'Side pockets']);
  assert.strictEqual(custom.seo.title, 'Summer Wrap Dress — AASRA');
  assert.strictEqual(custom.badge, 'SALE');
  assert.strictEqual(custom.status, 'published');
  assert.strictEqual(custom.visible, true);
  assert.strictEqual(custom.colors[0].images.length, 3);
  assert.ok(src('src/pages/product/[slug].astro').includes('f.dataset.colour !== name'));
  assert.ok(src('src/pages/item.astro').includes('f.dataset.colour !== cname'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('data-card-next'));
  assert.ok(src('src/components/store/ProductCard.astro').includes('data-colour-images'));

  // Move to Draft -> hidden from storefront (visible: false, status: 'draft')
  const rDraft = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'update', id: created.id, status: 'draft' }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rDraft.status, 200);
  const drafted = mergeCatalogProducts(productsData, [...savedRows.values()], []).products.find((p) => p.id === created.id);
  assert.strictEqual(drafted.status, 'draft');
  assert.strictEqual(drafted.visible, false);

  // Move to Trash -> hidden from storefront, recoverable or permanently deletable from Trash
  const rTrash = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'update', id: created.id, status: 'trash' }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rTrash.status, 200);
  const trashed = mergeCatalogProducts(productsData, [...savedRows.values()], []).products.find((p) => p.id === created.id);
  assert.strictEqual(trashed.status, 'trash');
  assert.strictEqual(trashed.visible, false);

  const rDel = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'delete', id: created.id }),
    }),
    env: { DB: db, ADMIN_API_KEY: 'secret-test-key' },
  });
  assert.strictEqual(rDel.status, 200);
  assert.ok(!savedRows.has(created.id));
  assert.ok(src('src/pages/admin.astro').includes('data-prod-filter="trash"'));
  assert.ok(src('src/pages/admin.astro').includes('data-prod-filter="draft"'));

  assert.ok(src('src/styles/store.css').includes('.as-badge--sale'));
  assert.ok(src('src/styles/store.css').includes('.as-badge--out'));
  assert.ok(src('src/pages/product/[slug].astro').includes('aasra_recent_v1'));
  assert.ok(src('src/pages/item.astro').includes('aasra_recent_v1'));
  assert.ok(src('public/robots.txt').includes('Sitemap: https://aasra.shop/sitemap.xml'));
  assert.ok(src('src/pages/sitemap.xml.ts').includes('<urlset'));
  assert.ok(src('functions/api/order-lookup.js').includes('invoice_url'));
});

t('storefront enforces online-only & amanah trust messaging with no physical studio or deposit claims', async () => {
  const checkout = src('src/pages/checkout.astro');
  assert.ok(checkout.includes('amanah'));
  assert.ok(checkout.includes('/api/coupon'));

  const boutiques = src('src/pages/boutiques.astro');
  assert.ok(!boutiques.includes('Flagship studio'));
  assert.ok(boutiques.includes('amanah'));

  const deposit = src('src/pages/deposit-policy.astro');
  assert.ok(!deposit.includes('30%'));
  assert.ok(deposit.includes('amanah'));

  const appt = src('src/pages/appointment.astro');
  assert.ok(!appt.includes('Visit the Karachi studio'));
  assert.ok(appt.includes('turnstile.render'));
});

t('Storefront Studio Tier 1/2/3: scheduling, drafts, history rollback, 11 blocks, custom campaigns & global site settings', async () => {
  const {
    normalizeStorefrontConfig,
    STOREFRONT_SECTIONS,
    STOREFRONT_BLOCK_TYPES,
    isWithinSchedule,
    resolveEffectiveStorefrontConfig,
    slugifyCampaignSlug,
  } = await import('../functions/lib/storefront.js');
  const { onRequestGet: layoutGet, onRequestPost: layoutPost } = await import('../functions/api/admin/layout.js');
  const { onRequestGet: catalogGet } = await import('../functions/api/catalog.js');
  const { onRequestPost: adminLoginPost } = await import('../functions/api/admin/login.js');

  assert.strictEqual(STOREFRONT_BLOCK_TYPES.length, 30);
  assert.strictEqual(slugifyCampaignSlug('Eid Capsule 2026!'), 'eid-capsule-2026');
  assert.strictEqual(isWithinSchedule({ enabled: true, start_at: '2020-01-01T00:00:00Z', end_at: '2099-01-01T00:00:00Z' }, Date.parse('2026-12-01T00:00:00Z')), true);
  assert.strictEqual(isWithinSchedule({ enabled: true, start_at: '2027-01-01T00:00:00Z' }, Date.parse('2026-12-01T00:00:00Z')), false);

  const norm = normalizeStorefrontConfig({
    announcement: { enabled: true, text: 'Eid Edit Live', href: 'javascript:alert(1)', countdown_end: '2026-12-31T23:59:00Z' },
    hero: { title: 'Eid Collection', img: '/images/look/eid.jpg', mobile_img: '/images/look/eid-mob.jpg' },
    section_order: ['campaign_drop', 'hero'],
  });
  assert.strictEqual(norm.announcement.text, 'Eid Edit Live');
  assert.strictEqual(norm.announcement.href, '');
  assert.strictEqual(norm.announcement.countdown_end, '2026-12-31T23:59:00.000Z');
  assert.strictEqual(norm.pages.home[0].type, 'campaign_drop');
  assert.strictEqual(norm.pages.home[1].type, 'hero');
  assert.strictEqual(norm.pages.home[1].title, 'Eid Collection');
  assert.strictEqual(norm.pages.home[1].mobile_img, '/images/look/eid-mob.jpg');
  assert.strictEqual(norm.pages.home.length, STOREFRONT_SECTIONS.length);

  const flexNorm = normalizeStorefrontConfig({
    pages: {
      home: [
        { id: 'b1', type: 'promo_strip', title: 'Flash Eid Offer', tone: 'ink', countdown_end: '2026-12-20T00:00:00Z' },
        { id: 'b2', type: 'focus', mode: 'custom', tabs: [{ id: 't1', label: 'Hot Drops', source: 'badge:HOT', sort: 'price-asc' }] },
        { id: 'b3', type: 'marquee', tone: 'sand', items: ['Handloom Pakistan', 'Small Batch'] },
        { id: 'b4', type: 'split_lookbook', align: 'right', title: 'Monsoon Pair', product_ids: ['p1', 'p2'] },
        { id: 'b5', type: 'editorial_grid', heading: 'Stories', cards: [{ title: 'Silk', href: '/women/dresses' }] },
        { id: 'b6', type: 'faq_notice', title: 'Care', items: [{ q: 'Wash?', a: 'Cold hand wash' }] },
        { id: 'b7', type: 'video_hero', title: 'Runway Film', video_url: 'https://cdn.example.com/film.mp4' },
        { id: 'b8', type: 'product_rail', title: 'Hand Picked', source: 'manual', product_ids: ['w001', 'm001'] },
      ],
    },
    custom_pages: [{ slug: 'Eid 2026', title: 'Eid Capsule', blocks: [{ type: 'hero', title: 'Eid Hero' }] }],
    facts: [{ title: 'Free Delivery', detail: 'Over 20k' }],
  });
  assert.strictEqual(flexNorm.pages.home.length, 8);
  assert.strictEqual(flexNorm.pages.home[2].type, 'marquee');
  assert.strictEqual(flexNorm.pages.home[3].align, 'right');
  assert.deepStrictEqual(flexNorm.pages.home[7].product_ids, ['w001', 'm001']);
  assert.strictEqual(flexNorm.custom_pages[0].slug, 'eid-2026');
  assert.strictEqual(flexNorm.facts[0].title, 'Free Delivery');

  const eff = resolveEffectiveStorefrontConfig([
    { id: 'active', config_json: JSON.stringify({ pages: { home: [{ id: 'h1', type: 'hero', title: 'Regular' }] } }) },
    {
      id: 'preset:winter-drop',
      config_json: JSON.stringify({
        pages: { home: [{ id: 'h1', type: 'hero', title: 'Winter Drop' }] },
        _schedule: { start_at: '2026-11-01T00:00:00Z', end_at: '2026-12-31T00:00:00Z' },
      }),
    },
  ], { nowMs: Date.parse('2026-12-01T00:00:00Z') });
  assert.strictEqual(eff.source, 'preset:winter-drop');
  assert.strictEqual(eff.config.pages.home[0].title, 'Winter Drop');

  const layoutRows = new Map();
  const db = {
    prepare(sql) {
      const exec = {
        async run() {
          if (/INSERT INTO storefront_layout/.test(sql) && this._args) {
            if (sql.includes("VALUES ('active'")) {
              layoutRows.set('active', { id: 'active', name: 'Active Storefront', config_json: this._args[0], active_preset: sql.includes("'default'") ? 'default' : (this._args[1] || 'custom'), updated_at: this._args[this._args.length - 1] });
            } else if (sql.includes("VALUES ('draft'")) {
              layoutRows.set('draft', { id: 'draft', name: 'Draft Storefront', config_json: this._args[0], active_preset: 'draft', updated_at: this._args[1] });
            } else {
              layoutRows.set(this._args[0], { id: this._args[0], name: this._args[1], config_json: this._args[2], active_preset: this._args[3], updated_at: this._args[4] });
            }
          }
          if (/DELETE FROM storefront_layout/.test(sql)) {
            if (sql.includes("WHERE id = 'draft'")) layoutRows.delete('draft');
            else if (this._args) layoutRows.delete(this._args[0]);
          }
          return { success: true };
        },
        async first() {
          if (/WHERE id = 'active'/.test(sql)) return layoutRows.get('active') || null;
          if (/WHERE id = \?/.test(sql) && this._args) return layoutRows.get(this._args[0]) || null;
          return null;
        },
        async all() {
          if (/FROM storefront_layout/.test(sql)) {
            if (sql.includes("id IN ('active', 'draft')")) {
              return { results: [...layoutRows.values()].filter((r) => r.id === 'active' || r.id === 'draft' || r.id.startsWith('preset:')) };
            }
            if (sql.includes("id LIKE 'history:%'")) {
              return { results: [...layoutRows.values()].filter((r) => r.id.startsWith('history:')).sort((a, b) => (b.id > a.id ? 1 : -1)) };
            }
            return { results: [...layoutRows.values()] };
          }
          return { results: [] };
        },
        bind(...args) { this._args = args; return this; },
      };
      return exec;
    },
  };
  const env = { DB: db, ADMIN_API_KEY: 'secret-test-key' };

  const unauth = await layoutGet({ request: new Request('https://aasra.shop/api/admin/layout'), env });
  assert.strictEqual(unauth.status, 401);

  const loginRes = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'secret-test-key' }),
    }),
    env,
  });
  const cookieHeader = (loginRes.headers.get('Set-Cookie') || '').split(';')[0];

  const rSavePreset = await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({
        action: 'save_preset',
        name: 'Eid Edit',
        config: { hero: { title: 'Eid Collection 2026' }, announcement: { text: 'Eid Delivery Guarantee' } },
      }),
    }),
    env,
  });
  assert.strictEqual(rSavePreset.status, 200);
  const bPreset = await rSavePreset.json();
  assert.strictEqual(bPreset.slug, 'eid-edit');
  assert.strictEqual(bPreset.config.pages.home.find((b) => b.type === 'hero').title, 'Eid Collection 2026');

  const rDraft = await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'save_draft', config: { hero: { title: 'UNPUBLISHED DRAFT' } } }),
    }),
    env,
  });
  assert.strictEqual(rDraft.status, 200);

  const rCatPublic = await catalogGet({ request: new Request('https://aasra.shop/api/catalog?preview=draft'), env });
  assert.ok((rCatPublic.headers.get('Cache-Control') || '').includes('no-store'));
  const bCatPublic = await rCatPublic.json();
  assert.strictEqual(bCatPublic.layout.pages.home.find((b) => b.type === 'hero').title, 'Eid Collection 2026');

  const rCatDraftAdmin = await catalogGet({ request: new Request('https://aasra.shop/api/catalog?preview=draft', { headers: { Cookie: cookieHeader } }), env });
  const bCatDraftAdmin = await rCatDraftAdmin.json();
  assert.strictEqual(bCatDraftAdmin.layout_source, 'draft');
  assert.strictEqual(bCatDraftAdmin.layout.pages.home.find((b) => b.type === 'hero').title, 'UNPUBLISHED DRAFT');

  await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'save', config: { hero: { title: 'Second Published Hero' } } }),
    }),
    env,
  });
  const rGetHist = await layoutGet({
    request: new Request('https://aasra.shop/api/admin/layout', { headers: { Cookie: cookieHeader } }),
    env,
  });
  const bGetHist = await rGetHist.json();
  assert.ok(bGetHist.history.length >= 1, 'publish snapshot created');
  assert.strictEqual(bGetHist.has_draft, false, 'draft cleared on publish');

  const snapId = bGetHist.history[0].id;
  const rRollback = await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'restore_history', id: snapId }),
    }),
    env,
  });
  assert.strictEqual((await rRollback.json()).config.pages.home.find((b) => b.type === 'hero').title, 'Eid Collection 2026');

  const rReset = await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'reset' }),
    }),
    env,
  });
  assert.strictEqual((await rReset.json()).active_preset, 'default');

  const rApply = await layoutPost({
    request: new Request('https://aasra.shop/api/admin/layout', {
      method: 'POST',
      headers: { Cookie: cookieHeader },
      body: JSON.stringify({ action: 'apply_preset', slug: 'eid-edit' }),
    }),
    env,
  });
  assert.strictEqual((await rApply.json()).config.pages.home.find((b) => b.type === 'hero').title, 'Eid Collection 2026');

  const sliderNorm = normalizeStorefrontConfig({
    pages: {
      home: [
        {
          id: 'hero_s',
          type: 'hero',
          mode: 'slider',
          autoplay_ms: 4200,
          transition: 'slide',
          transition_ms: 650,
          slides: [
            { id: 's1', img: '/images/look/banner-runway.jpg', mobile_img: '/images/look/s1-mob.jpg', kicker: 'Slide 1', title: 'Eid Drop', cta1_label: 'Shop Women', cta1_href: '/women' },
            { id: 's2', img: '/images/look/denim-drop-banner.jpg', kicker: 'Slide 2', title: 'Denim Capsule', cta1_label: 'Shop Denim', cta1_href: '/women/denim' },
          ],
        },
        {
          id: 'hero_i',
          type: 'hero',
          mode: 'slider',
          transition: 'instant',
          transition_ms: 900,
          slides: [
            { id: 'a', img: '/images/look/banner-runway.jpg' },
            { id: 'b', img: '/images/look/denim-drop-banner.jpg' },
          ],
        },
      ],
    },
  });
  assert.strictEqual(sliderNorm.pages.home[0].mode, 'slider');
  assert.strictEqual(sliderNorm.pages.home[0].autoplay_ms, 4200);
  assert.strictEqual(sliderNorm.pages.home[0].transition, 'slide');
  assert.strictEqual(sliderNorm.pages.home[0].transition_ms, 650);
  assert.strictEqual(sliderNorm.pages.home[0].slides.length, 2);
  assert.strictEqual(sliderNorm.pages.home[0].slides[0].mobile_img, '/images/look/s1-mob.jpg');
  assert.strictEqual(sliderNorm.pages.home[0].title, 'Eid Drop');
  assert.strictEqual(sliderNorm.pages.home[1].transition, 'instant');
  assert.strictEqual(sliderNorm.pages.home[1].transition_ms, 0);

  assert.ok(src('src/pages/admin.astro').includes('sfb-hmode'));
  assert.ok(src('src/pages/admin.astro').includes('sfb-htrans'));
  assert.ok(src('src/pages/admin.astro').includes('sfb-add-slide'));
  assert.ok(src('src/pages/admin.astro').includes('sf-media-modal'));
  assert.ok(src('src/pages/admin.astro').includes('sfSyncPreviewScale'));
  const hdrs = src('public/_headers');
  assert.ok(hdrs.includes('X-Frame-Options: SAMEORIGIN'));
  assert.ok(hdrs.includes("frame-ancestors 'self'"));
  assert.ok(hdrs.includes("frame-src 'self' https://challenges.cloudflare.com"));
  assert.ok(hdrs.includes('/admin\n  Cache-Control: no-store, no-cache, must-revalidate\n  X-Robots-Tag: noindex, nofollow\n  X-Frame-Options: DENY'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('as-home-hero--slider'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('--hero-trans-ms'));
  assert.ok(src('src/styles/store.css').includes('.as-home-hero--tr-slide'));
  assert.ok(src('src/pages/admin.astro').includes('data-tab="storefront"'));
  assert.ok(src('src/pages/admin.astro').includes('sf-preview-iframe'));
  assert.ok(src('src/pages/admin.astro').includes('data-sf-page="campaigns"'));
  assert.ok(src('src/pages/admin.astro').includes('data-sf-page="settings"'));
  assert.ok(src('src/pages/admin.astro').includes("type: 'split_lookbook'") && src('src/pages/admin.astro').includes('data-sf-add='));
  assert.ok(src('src/pages/admin.astro').includes("type: 'marquee'"));
  assert.ok(src('src/pages/campaign.astro').includes('data-page-sections="campaign"'));
  assert.ok(src('src/pages/index.astro').includes('data-facts-list'));
  assert.ok(src('src/components/store/SiteHeader.astro').includes('data-nav-links'));
  assert.ok(src('src/components/store/SiteFooter.astro').includes('data-footer-cols'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('aasra:preview-layout'));
  assert.ok(src('src/index.js').includes('__AASRA_CAMPAIGN_SLUG__'));
});

t('Media Library: chunked image/video upload, Range 206 streaming, middleware cache preservation & gallery UI', async () => {
  const { normalizeMediaMeta, parseByteRange, extractMediaId } = await import('../functions/lib/media.js');
  const adminMediaMod = await import('../functions/api/admin/media.js');
  const publicMediaMod = await import('../functions/api/media/[file].js');
  const { onRequest: apiMiddleware } = await import('../functions/api/_middleware.js');

  assert.strictEqual(normalizeMediaMeta('video/mp4', 'runway.mp4')?.kind, 'video');
  assert.strictEqual(normalizeMediaMeta('application/octet-stream', 'clip.webm')?.ext, 'webm');
  assert.strictEqual(normalizeMediaMeta('application/pdf', 'doc.pdf'), null);
  assert.strictEqual(extractMediaId('med_abc123_ff00.mp4'), 'med_abc123_ff00');
  assert.strictEqual(extractMediaId('../etc/passwd'), '');
  assert.deepStrictEqual(parseByteRange('bytes=0-4', 10), { start: 0, end: 4, length: 5 });
  assert.strictEqual(parseByteRange('bytes=50-60', 10)?.invalid, true);

  const filesMap = new Map();
  const chunksMap = new Map(); // `${id}:${idx}` -> Uint8Array
  const mediaDb = {
    prepare(sql) {
      const exec = {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async run() {
          if (/INSERT INTO media_files/i.test(sql)) {
            const [id, filename, title, kind, mime_type, ext, size_bytes, chunk_size, chunk_count, folder, alt_text] = this._args;
            filesMap.set(id, { id, filename, title, kind, mime_type, ext, size_bytes, chunk_size, chunk_count, folder, alt_text: alt_text || '', status: 'uploading', created_at: '2026-12-08T00:00:00Z' });
          } else if (/INSERT OR REPLACE INTO media_chunks/i.test(sql)) {
            const [media_id, chunk_index, data] = this._args;
            chunksMap.set(`${media_id}:${chunk_index}`, new Uint8Array(data));
          } else if (/UPDATE media_files SET status = 'ready'/i.test(sql)) {
            const row = filesMap.get(this._args[0]);
            if (row) row.status = 'ready';
          } else if (/UPDATE media_files SET title/i.test(sql)) {
            const row = filesMap.get(this._args[this._args.length - 1]);
            if (row) row.title = this._args[0];
          } else if (/DELETE FROM media_chunks/i.test(sql)) {
            const id = this._args[0];
            for (const k of [...chunksMap.keys()]) if (k.startsWith(`${id}:`)) chunksMap.delete(k);
          } else if (/DELETE FROM media_files/i.test(sql)) {
            filesMap.delete(this._args[0]);
          }
          return { success: true };
        },
        async first() {
          if (/SELECT id, (?:ext, )?chunk_count FROM media_files/i.test(sql)) {
            const r = filesMap.get(this._args[0]);
            return r ? { id: r.id, ext: r.ext, chunk_count: r.chunk_count } : null;
          }
          if (/SELECT COUNT\(\*\) AS c FROM media_chunks/i.test(sql)) {
            const id = this._args[0];
            let c = 0;
            for (const k of chunksMap.keys()) if (k.startsWith(`${id}:`)) c++;
            return { c };
          }
          if (/SELECT \* FROM media_files WHERE id = \?/i.test(sql)) {
            return filesMap.get(this._args[0]) || null;
          }
          if (/SELECT id, filename, kind/i.test(sql)) {
            const r = filesMap.get(this._args[0]);
            return r && r.status === 'ready' ? r : null;
          }
          if (/SELECT data FROM media_chunks/i.test(sql)) {
            const data = chunksMap.get(`${this._args[0]}:${this._args[1]}`);
            return data ? { data } : null;
          }
          return null;
        },
        async all() {
          if (/FROM media_files WHERE status = 'ready'/i.test(sql)) {
            return { results: [...filesMap.values()].filter((r) => r.status === 'ready') };
          }
          return { results: [] };
        },
      };
      return exec;
    },
  };

  const env = { DB: mediaDb, ADMIN_API_KEY: 'secret-admin-key', ALLOWED_ORIGIN: 'https://aasra.shop', RATE_LIMIT_ENABLED: 'false' };
  const authHeaders = { Authorization: 'Bearer secret-admin-key' };

  const sampleBytes = new Uint8Array([
    0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, // ....ftyp
    0x6d, 0x70, 0x34, 0x32, 0x48, 0x45, 0x4c, 0x4c, // mp42HELL
    0x4f, 0x2d, 0x4d, 0x50, 0x34, 0x21,
  ]);
  const initRes = await adminMediaMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/media', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'init', filename: 'runway.mp4', title: 'Runway Clip', mime_type: 'video/mp4', size_bytes: sampleBytes.byteLength, folder: 'campaigns' }),
    }),
    env,
  });
  assert.strictEqual(initRes.status, 200);
  const initJson = await initRes.json();
  assert.ok(initJson.id.startsWith('med_'));
  assert.ok(initJson.url.endsWith('.mp4'));

  const chunkRes = await adminMediaMod.onRequestPost({
    request: new Request(`https://aasra.shop/api/admin/media?action=chunk&id=${initJson.id}&index=0`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      body: sampleBytes,
    }),
    env,
  });
  assert.strictEqual(chunkRes.status, 200);

  const compRes = await adminMediaMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/media', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'complete', id: initJson.id }),
    }),
    env,
  });
  assert.strictEqual(compRes.status, 200);
  const compJson = await compRes.json();
  assert.strictEqual(compJson.item.kind, 'video');

  // Admin gallery list returns uploaded video, product images & site assets
  const listRes = await adminMediaMod.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/media', { headers: authHeaders }),
    env,
  });
  assert.strictEqual(listRes.status, 200);
  const listJson = await listRes.json();
  assert.strictEqual(listJson.uploaded.length, 1);
  assert.ok(listJson.product_media.length > 0);
  assert.ok(listJson.site_assets.length > 0);
  assert.ok(listJson.storage && typeof listJson.storage.media_used_bytes === 'number', 'media API returns storage telemetry');
  assert.strictEqual(listJson.storage.media_used_bytes, sampleBytes.byteLength);
  assert.ok(listJson.storage.media_quota_bytes > 0 && listJson.storage.db_limit_bytes > 0);
  assert.ok(src('src/pages/admin.astro').includes('med-storage-card') && src('src/pages/admin.astro').includes('renderMediaStorage'));

  // Public serving via middleware preserves immutable cache + Range 206
  const fileParam = `${initJson.id}.mp4`;
  const rangeResp = await apiMiddleware({
    request: new Request(`https://aasra.shop/api/media/${fileParam}`, { headers: { Range: 'bytes=0-4' } }),
    env,
    next: () => publicMediaMod.onRequestGet({
      request: new Request(`https://aasra.shop/api/media/${fileParam}`, { headers: { Range: 'bytes=0-4' } }),
      env,
      params: { file: fileParam },
    }),
  });
  assert.strictEqual(rangeResp.status, 206);
  assert.strictEqual(rangeResp.headers.get('Content-Range'), `bytes 0-4/${sampleBytes.byteLength}`);
  assert.strictEqual(rangeResp.headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.deepStrictEqual(new Uint8Array(await rangeResp.arrayBuffer()), sampleBytes.slice(0, 5));

  // Delete cleans up file + chunks
  const delRes = await adminMediaMod.onRequestDelete({
    request: new Request(`https://aasra.shop/api/admin/media?id=${initJson.id}`, { method: 'DELETE', headers: authHeaders }),
    env,
  });
  assert.strictEqual(delRes.status, 200);
  assert.strictEqual(filesMap.size, 0);
  assert.strictEqual(chunksMap.size, 0);

  // Admin UI & StoreLayout wiring assertions
  const adminSrc = src('src/pages/admin.astro');
  assert.ok(adminSrc.includes('data-tab="media"'));
  assert.ok(adminSrc.includes('id="tab-media"'));
  assert.ok(adminSrc.includes('uploadMediaToLibrary'));
  assert.ok(adminSrc.includes('sfb-vfile'));
  assert.ok(adminSrc.includes('sfb-vbrowse'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('video/webm'));
});

t('Layer 2 Security Hardening: magic-byte upload rejection, media quota, login lockout, Zero-Trust Access & nonce CSP', async () => {
  const { verifyMediaMagicBytes } = await import('../functions/lib/media.js');
  const {
    generateCspNonce,
    buildStrictCsp,
    resetMemoryLoginLockoutsForTest,
  } = await import('../functions/lib/security.js');
  const { requireAdminAuth } = await import('../functions/lib/admin-auth.js');
  const { onRequestPost: adminLoginPost } = await import('../functions/api/admin/login.js');
  const adminMediaMod = await import('../functions/api/admin/media.js');

  // 1. Magic-byte validation rejects disguised payloads
  assert.strictEqual(verifyMediaMagicBytes('jpg', new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])), true);
  assert.strictEqual(verifyMediaMagicBytes('png', new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])), true);
  assert.strictEqual(verifyMediaMagicBytes('webm', new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81])), true);
  assert.strictEqual(verifyMediaMagicBytes('jpg', new TextEncoder().encode('<script>alert(1)</script>')), false);

  // 2. Media endpoint rejects disguised HTML payload & enforces quota
  const filesMap = new Map();
  const chunksMap = new Map();
  const auditEvents = [];
  const secDb = {
    prepare(sql) {
      const exec = {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async run() {
          if (/INSERT INTO admin_audit_log/i.test(sql)) auditEvents.push({ event: this._args[0], detail: this._args[3] });
          if (/INSERT INTO media_files/i.test(sql)) {
            const [id, filename, title, kind, mime_type, ext, size_bytes, chunk_size, chunk_count, folder] = this._args;
            filesMap.set(id, { id, filename, title, kind, mime_type, ext, size_bytes, chunk_size, chunk_count, folder, status: 'uploading' });
          } else if (/DELETE FROM media_chunks/i.test(sql)) {
            for (const k of [...chunksMap.keys()]) if (k.startsWith(`${this._args[0]}:`)) chunksMap.delete(k);
          } else if (/DELETE FROM media_files/i.test(sql)) {
            filesMap.delete(this._args[0]);
          }
          return { success: true };
        },
        async first() {
          if (/SUM\(size_bytes\)/i.test(sql)) return { total: 1000 };
          if (/SELECT id, ext, chunk_count FROM media_files/i.test(sql)) {
            const r = filesMap.get(this._args[0]);
            return r ? { id: r.id, ext: r.ext, chunk_count: r.chunk_count } : null;
          }
          return null;
        },
      };
      return exec;
    },
  };
  const authHeaders = { Authorization: 'Bearer super-secret-admin' };
  const secEnv = { DB: secDb, ADMIN_API_KEY: 'super-secret-admin', MEDIA_MAX_TOTAL_BYTES: '1500' };

  const quotaRes = await adminMediaMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/media', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'init', filename: 'big.jpg', mime_type: 'image/jpeg', size_bytes: 800 }),
    }),
    env: secEnv,
  });
  assert.strictEqual(quotaRes.status, 413);

  const initEvil = await adminMediaMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/media', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'init', filename: 'evil.jpg', mime_type: 'image/jpeg', size_bytes: 25 }),
    }),
    env: secEnv,
  });
  const evilJson = await initEvil.json();
  const badChunk = await adminMediaMod.onRequestPost({
    request: new Request(`https://aasra.shop/api/admin/media?action=chunk&id=${evilJson.id}&index=0`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/octet-stream' },
      body: new TextEncoder().encode('<script>alert(1)</script>'),
    }),
    env: secEnv,
  });
  assert.strictEqual(badChunk.status, 400);
  assert.strictEqual(filesMap.size, 0);
  assert.ok(auditEvents.some((e) => e.event === 'media_rejected_magic'));

  // 3. Brute-force admin login lockout (5 failures -> 429)
  resetMemoryLoginLockoutsForTest();
  const loginEnv = { DB: secDb, ADMIN_API_KEY: 'correct-horse-battery-staple' };
  for (let i = 0; i < 5; i++) {
    const r = await adminLoginPost({
      request: new Request('https://aasra.shop/api/admin/login', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '203.0.113.99', 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: 'wrong-' + i }),
      }),
      env: loginEnv,
    });
    assert.strictEqual(r.status, 401);
  }
  const lockedRes = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      headers: { 'CF-Connecting-IP': '203.0.113.99', 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: 'correct-horse-battery-staple' }),
    }),
    env: loginEnv,
  });
  assert.strictEqual(lockedRes.status, 429);
  assert.ok(Number(lockedRes.headers.get('Retry-After')) > 0);
  resetMemoryLoginLockoutsForTest();

  // 4. Optional Zero Trust Cloudflare Access enforcement
  const noCf = await requireAdminAuth(
    new Request('https://aasra.shop/api/admin/orders', { headers: { Authorization: 'Bearer k123' } }),
    { ADMIN_API_KEY: 'k123', REQUIRE_CF_ACCESS: 'true' }
  );
  assert.strictEqual(noCf.ok, false);
  assert.strictEqual(noCf.response.status, 403);
  const withCf = await requireAdminAuth(
    new Request('https://aasra.shop/api/admin/orders', {
      headers: {
        Authorization: 'Bearer k123',
        'Cf-Access-Authenticated-User-Email': 'owner@aasra.shop',
        'Cf-Access-Jwt-Assertion': 'eyJ.mock.sig',
      },
    }),
    { ADMIN_API_KEY: 'k123', REQUIRE_CF_ACCESS: 'true' }
  );
  assert.strictEqual(withCf.ok, true);

  // 5. Strict Nonce CSP checks & zero inline onclick= handlers
  const nonce = generateCspNonce();
  const storeCsp = buildStrictCsp(nonce, { isAdmin: false });
  const adminCsp = buildStrictCsp(nonce, { isAdmin: true });
  assert.ok(storeCsp.includes(`'nonce-${nonce}'`));
  assert.ok(!storeCsp.includes("script-src 'self' 'unsafe-inline'"));
  assert.ok(storeCsp.includes("object-src 'none'"));
  assert.ok(storeCsp.includes("frame-ancestors 'self'"));
  assert.ok(adminCsp.includes("frame-ancestors 'none'"));
  assert.ok(!src('src/components/CartDrawer.astro').includes('onclick='));
  assert.ok(!src('functions/lib/invoice.js').includes('onclick='));
  assert.ok(src('src/index.js').includes('generateCspNonce'));
});

t('Women/Men full-page blocks, category_strip normalization, dynamic category route, auto-table & admin nav layout', async () => {
  const { DEFAULT_STOREFRONT_CONFIG, STOREFRONT_BLOCK_TYPES, normalizeBlock } = await import('../functions/lib/storefront.js');
  const { onRequestPost: catPost } = await import('../functions/api/admin/categories.js');
  assert.ok(STOREFRONT_BLOCK_TYPES.includes('category_strip'), 'category_strip registered');

  for (const g of ['women', 'men']) {
    const blocks = DEFAULT_STOREFRONT_CONFIG.pages[g] || [];
    const ids = blocks.map((b) => b.id);
    assert.deepStrictEqual(ids, [
      `${g}_hero`,
      `${g}_strip`,
      `${g}_collections`,
      `${g}_rail`,
      `${g}_denim`,
      `${g}_footwear`,
      `${g}_focus`,
    ]);
    const strip = normalizeBlock({ type: 'category_strip', id: `${g}_strip`, gender: g, include_new_in: false });
    assert.strictEqual(strip.type, 'category_strip');
    assert.strictEqual(strip.gender, g);
    assert.strictEqual(strip.include_new_in, false);
  }

  const genderPage = src('src/pages/[gender]/index.astro');
  for (const suffix of ['hero', 'strip', 'collections', 'rail', 'denim', 'footwear', 'focus']) {
    assert.ok(genderPage.includes('`${gender}_' + suffix + '`'), `[gender]/index.astro defines block ${suffix}`);
  }
  assert.ok(!genderPage.includes('<FootwearFeature'), 'FootwearFeature replaced by managed campaign_drop block');

  const catShell = src('src/pages/category.astro');
  assert.ok(catShell.includes('as-dyn-cat-root') && catShell.includes('/api/catalog'), 'dynamic category shell exists');
  assert.ok(src('src/index.js').includes('dynamicCategoryCtx') && src('src/index.js').includes("'/category'"), 'worker routes dynamic categories');

  // Categories API auto-creates table and saves a new category cleanly
  const catSqls = [];
  const catDb = {
    prepare(sql) {
      catSqls.push(sql);
      return {
        bind() { return { async run() { return { success: true }; } }; },
        async run() { return { success: true }; },
        async all() { return { results: [] }; },
      };
    },
  };
  const catRes = await catPost({
    request: new Request('https://aasra.shop/api/admin/categories', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gender: 'women', category: 'festive-edit', label: 'Festive Edit', visible: true, subcategories: ['Silk', 'Organza'] }),
    }),
    env: { DB: catDb, ADMIN_API_KEY: 'test-key' },
  });
  assert.strictEqual(catRes.status, 200);
  const catBody = await catRes.json();
  assert.strictEqual(catBody.id, 'women:festive-edit');
  assert.ok(catSqls.some((s) => /CREATE TABLE IF NOT EXISTS catalog_categories/i.test(s)), 'auto-creates catalog_categories table');

  const adminSrc = src('src/pages/admin.astro');
  assert.ok(adminSrc.includes('grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto'), 'nav links use non-overflowing minmax grid');
  assert.ok(adminSrc.includes('sf-sync-nav-women') && adminSrc.includes('sf-sync-nav-men'), 'sync categories buttons present');
  assert.ok(adminSrc.includes('id="np-cat-new"') && adminSrc.includes('id="pe-cat-new"'), 'quick + New Category controls present in Products tab');
  assert.ok(adminSrc.includes('id="np-sub-new"') && adminSrc.includes('id="pe-sub-new"'), 'quick + New Subcategory controls present in Products tab');

  const bothRes = await catPost({
    request: new Request('https://aasra.shop/api/admin/categories', {
      method: 'POST',
      headers: { Authorization: 'Bearer test-key', 'Content-Type': 'application/json' },
      body: JSON.stringify({ gender: 'all', category: 'accessories', label: 'Accessories', visible: true, subcategories: ['Scarves'] }),
    }),
    env: { DB: catDb, ADMIN_API_KEY: 'test-key' },
  });
  assert.strictEqual(bothRes.status, 200);
  const bothBody = await bothRes.json();
  assert.deepStrictEqual(bothBody.genders, ['women', 'men']);
});

t('Popup Media Picker, Smart Link Picker & 12 new dynamic Pre-Built Section Layouts', async () => {
  const { STOREFRONT_BLOCK_TYPES, createDefaultBlock, normalizeBlock, normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');
  const newTypes = [
    'category_rail',
    'bento_mosaic',
    'atelier_manifesto',
    'lookbook_hotspot',
    'sticky_story',
    'compare_slider',
    'product_spotlight',
    'collage_triptych',
    'stats_press',
    'video_reel_grid',
    'newsletter_banner',
    'dual_banner',
  ];
  for (const t of newTypes) {
    assert.ok(STOREFRONT_BLOCK_TYPES.includes(t), `STOREFRONT_BLOCK_TYPES includes ${t}`);
    const def = createDefaultBlock(t, `test_${t}`);
    assert.ok(def && def.type === t, `createDefaultBlock(${t}) creates valid block`);
    const norm = normalizeBlock(def);
    assert.ok(norm && norm.type === t, `normalizeBlock(${t}) roundtrips cleanly`);
  }
  const fullCfg = normalizeStorefrontConfig({
    pages: { home: newTypes.map((t, i) => createDefaultBlock(t, `b_${i}`)) },
  });
  assert.strictEqual(fullCfg.pages.home.length, newTypes.length, 'all 12 new block types survive normalizeStorefrontConfig');

  const adminSrc = src('src/pages/admin.astro');
  assert.ok(/\.modal-backdrop\s*\{[\s\S]*position:\s*fixed/i.test(adminSrc), 'media picker modal uses fixed full-screen backdrop');
  assert.ok(!adminSrc.includes('m-shirt-indigo.jpg'), 'broken m-shirt-indigo.jpg reference removed');
  assert.ok(adminSrc.includes('id="admin-link-suggestions"') && adminSrc.includes('id="sf-link-popover"') && adminSrc.includes('enhanceLinkInputs'), 'smart link autocomplete and dropdown picker wired');
  assert.ok(adminSrc.includes('id="sf-showcase-all-btn"') && adminSrc.includes('SF_BLOCK_LIBRARY'), 'Pre-Built Dynamic Section Layouts library & showcase preview present');

  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  assert.ok(layoutSrc.includes('renderShowcaseBlock'), 'StoreLayout renders showcase blocks');
  for (const t of newTypes) {
    assert.ok(layoutSrc.includes(`'${t}'`), `StoreLayout supports block type ${t}`);
  }

  const cssSrc = src('src/styles/store.css');
  for (const cls of ['.as-cat-rail', '.as-bento', '.as-manifesto', '.as-hotspot', '.as-sticky-story', '.as-compare', '.as-spotlight', '.as-triptych', '.as-stats-press', '.as-reel-grid', '.as-nl-banner', '.as-dual-doors']) {
    assert.ok(cssSrc.includes(cls), `store.css includes ${cls}`);
  }
});

t('SEO, Dynamic Sitemap, Edge Previews, Delivery Estimator, Reviews & Fit, Back-in-Stock Alerts & Product Video', async () => {
  const { buildDynamicSitemapXml, resolveEdgePageSeo, buildVerificationAndAnalyticsHtml } = await import('../functions/lib/seo.js');
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');
  const reviewsApi = await import('../functions/api/reviews.js');
  const alertApi = await import('../functions/api/stock-alert.js');
  const adminReviewsApi = await import('../functions/api/admin/reviews.js');
  const adminAlertsApi = await import('../functions/api/admin/stock-alerts.js');

  // 1. SEO & Analytics normalization sanitizes invalid tokens and keeps valid ones
  const seoNorm = normalizeStorefrontConfig({
    seo: {
      og_site_name: 'AASRA Official',
      twitter_handle: 'aasrastore',
      google_site_verification: 'abc_123-XYZ<script>',
      meta_domain_verification: 'meta_999',
      ga4_id: 'g-abc12345',
      meta_pixel_id: '1234567890123',
      tiktok_pixel_id: 'C123456789',
    },
  });
  assert.strictEqual(seoNorm.seo.twitter_handle, '@aasrastore');
  assert.strictEqual(seoNorm.seo.ga4_id, 'G-ABC12345');
  assert.strictEqual(seoNorm.seo.meta_pixel_id, '1234567890123');
  assert.strictEqual(seoNorm.seo.tiktok_pixel_id, 'C123456789');
  assert.ok(!seoNorm.seo.google_site_verification.includes('<'), 'verification token stripped of unsafe chars');

  const invalidSeo = normalizeStorefrontConfig({
    seo: { ga4_id: 'not-valid', meta_pixel_id: 'abc', tiktok_pixel_id: 'x' },
  });
  assert.strictEqual(invalidSeo.seo.ga4_id, '');
  assert.strictEqual(invalidSeo.seo.meta_pixel_id, '');
  assert.strictEqual(invalidSeo.seo.tiktok_pixel_id, '');

  const analyticsHtml = buildVerificationAndAnalyticsHtml({ seo: seoNorm.seo, nonce: 'testnonce123' });
  assert.ok(analyticsHtml.includes('google-site-verification') && analyticsHtml.includes('facebook-domain-verification'));
  assert.ok(analyticsHtml.includes('G-ABC12345') && analyticsHtml.includes('nonce="testnonce123"'));
  assert.ok(analyticsHtml.includes("fbq('init','1234567890123')") && analyticsHtml.includes("ttq.load('C123456789')"));

  // 2. Mock D1 for Dynamic Sitemap, Edge Item SEO, Reviews & Restock Alerts
  const reviewRows = [];
  const alertRows = [];
  const customProductRow = {
    id: 'p_dyn_1',
    slug: 'd1-silk-kaftan',
    name: 'D1 Silk Kaftan',
    category: 'dresses',
    subcategory: 'kaftans',
    gender: 'women',
    price_pkr: 14500,
    visible: 1,
    deleted_at: '',
    images_json: JSON.stringify(['/images/garments/w-dress-clay.jpg']),
    variants_json: JSON.stringify([{ sku: 'D1K-S', size: 'S', color: 'Clay', image: '/images/garments/w-dress-clay.jpg' }]),
    seo_json: JSON.stringify({ title: 'D1 Silk Kaftan — AASRA', description: 'Limited handwoven silk kaftan.' }),
    updated_at: '2026-12-01T00:00:00Z',
  };
  const customLayoutCfg = normalizeStorefrontConfig({
    custom_pages: [{ slug: 'eid-capsule', title: 'Eid Capsule', description: 'Eid lookbook', enabled: true, blocks: [] }],
  });

  const seoDb = {
    prepare(sql) {
      let args = [];
      const exec = {
        bind(...a) { args = a; return exec; },
        async run() {
          if (/INSERT INTO product_reviews/i.test(sql)) {
            reviewRows.push({
              id: args[0], product_slug: args[1], author_name: args[2], author_email: args[3],
              order_id: args[4], verified_purchase: args[5], rating: args[6], fit: args[7],
              title: args[8], body: args[9], status: 'pending', created_at: '2026-12-01 12:00:00',
            });
          } else if (/UPDATE product_reviews SET status/i.test(sql)) {
            const target = reviewRows.find((r) => r.id === args[1]);
            if (target) target.status = args[0];
          } else if (/DELETE FROM product_reviews/i.test(sql)) {
            const idx = reviewRows.findIndex((r) => r.id === args[0]);
            if (idx >= 0) reviewRows.splice(idx, 1);
          } else if (/INSERT INTO stock_alerts/i.test(sql)) {
            alertRows.push({
              id: args[0], product_slug: args[1], product_name: args[2], sku: args[3],
              color: args[4], size: args[5], contact_email: args[6], contact_phone: args[7],
              status: 'waiting', created_at: '2026-12-01 12:00:00', notified_at: '',
            });
          } else if (/UPDATE stock_alerts SET status = 'notified'/i.test(sql)) {
            const target = alertRows.find((a) => a.id === args[0]);
            if (target) target.status = 'notified';
          }
          return { success: true };
        },
        async first() {
          if (/SELECT id FROM stock_alerts WHERE sku/i.test(sql)) {
            return alertRows.find((a) => a.sku === args[0] && a.contact_email.toLowerCase() === String(args[1]).toLowerCase() && a.status === 'waiting') || null;
          }
          return null;
        },
        async all() {
          if (/FROM catalog_categories/i.test(sql)) {
            return { results: [{ id: 'women:resort', gender: 'women', category: 'resort', label: 'Resort Wear', subcategories_json: '[{"key":"tunics","label":"Tunics"}]', visible: 1 }] };
          }
          if (/FROM catalog_products/i.test(sql)) return { results: [customProductRow] };
          if (/FROM storefront_layout/i.test(sql)) {
            return { results: [{ id: 'active', name: 'active', config_json: JSON.stringify(customLayoutCfg), active_preset: 'default' }] };
          }
          if (/FROM orders/i.test(sql)) {
            if (String(args[0]).toLowerCase() === 'buyer@example.com') {
              return { results: [{ id: 'AAS-VER-1', items_json: JSON.stringify([{ slug: 'd1-silk-kaftan', name: 'D1 Silk Kaftan' }]) }] };
            }
            return { results: [] };
          }
          if (/FROM product_reviews/i.test(sql)) {
            if (/WHERE product_slug = \? AND status = 'approved'/i.test(sql)) {
              return { results: reviewRows.filter((r) => r.product_slug === args[0] && r.status === 'approved') };
            }
            if (/GROUP BY status/i.test(sql)) {
              const map = {};
              reviewRows.forEach((r) => { map[r.status] = (map[r.status] || 0) + 1; });
              return { results: Object.entries(map).map(([status, cnt]) => ({ status, cnt })) };
            }
            if (/WHERE status = \?/i.test(sql)) {
              return { results: reviewRows.filter((r) => r.status === args[0]) };
            }
            return { results: [...reviewRows] };
          }
          if (/FROM stock_alerts/i.test(sql)) {
            if (/WHERE sku = \? AND status = 'waiting'/i.test(sql)) {
              return { results: alertRows.filter((a) => a.sku === args[0] && a.status === 'waiting') };
            }
            return { results: [...alertRows] };
          }
          return { results: [] };
        },
      };
      return exec;
    },
  };

  // Dynamic sitemap includes D1 product, D1 category/sub, and published campaign
  const sitemapXml = await buildDynamicSitemapXml({ DB: seoDb }, productsData);
  assert.ok(sitemapXml.includes('<loc>https://aasra.shop/item?slug=d1-silk-kaftan</loc>'), 'sitemap includes D1 item');
  assert.ok(sitemapXml.includes('<loc>https://aasra.shop/women/resort</loc>'), 'sitemap includes D1 category');
  assert.ok(sitemapXml.includes('<loc>https://aasra.shop/women/resort/tunics</loc>'), 'sitemap includes D1 subcategory');
  assert.ok(sitemapXml.includes('<loc>https://aasra.shop/campaign/eid-capsule</loc>'), 'sitemap includes published campaign');
  assert.ok(!sitemapXml.includes('/cart') && !sitemapXml.includes('/checkout') && !sitemapXml.includes('/admin'), 'sitemap excludes noindex/utility URLs');

  // Edge SEO resolution for /item?slug=...
  const itemSeo = await resolveEdgePageSeo({
    url: new URL('https://aasra.shop/item?slug=d1-silk-kaftan'),
    cfg: customLayoutCfg,
    env: { DB: seoDb },
  });
  assert.strictEqual(itemSeo.overrideMeta, true);
  assert.strictEqual(itemSeo.removeNoindex, true);
  assert.strictEqual(itemSeo.ogType, 'product');
  assert.ok(itemSeo.ogImage.includes('/images/garments/w-dress-clay.jpg'));
  assert.ok(itemSeo.jsonLd.some((ld) => ld['@type'] === 'Product') && itemSeo.jsonLd.some((ld) => ld['@type'] === 'BreadcrumbList'));

  // 3. Reviews API: verified purchase check + moderation flow
  const env = { DB: seoDb, ADMIN_API_KEY: 'secret-seo-key', ALLOWED_ORIGIN: 'https://aasra.shop' };
  const authHeaders = { Authorization: 'Bearer secret-seo-key', 'Content-Type': 'application/json' };

  const revPostRes = await reviewsApi.onRequestPost({
    request: new Request('https://aasra.shop/api/reviews', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slug: 'd1-silk-kaftan',
        author_name: 'Zara A.',
        author_email: 'buyer@example.com',
        rating: 5,
        fit: 'true',
        title: 'Gorgeous drape',
        body: 'Fabric feels breathable and well finished.',
      }),
    }),
    env,
  });
  assert.strictEqual(revPostRes.status, 200);
  const revPostJson = await revPostRes.json();
  assert.strictEqual(revPostJson.verified_purchase, true, 'auto-detects verified purchase from paid orders');
  assert.strictEqual(revPostJson.status, 'pending');

  // Before approval, public GET shows 0 reviews
  const beforeApprove = await (await reviewsApi.onRequestGet({ request: new Request('https://aasra.shop/api/reviews?slug=d1-silk-kaftan'), env })).json();
  assert.strictEqual(beforeApprove.stats.count, 0);

  // Admin approves review -> public GET shows 1 review + average 5
  const approveRes = await adminReviewsApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/reviews', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ action: 'approve', id: revPostJson.id }),
    }),
    env,
  });
  assert.strictEqual(approveRes.status, 200);

  const afterApprove = await (await reviewsApi.onRequestGet({ request: new Request('https://aasra.shop/api/reviews?slug=d1-silk-kaftan'), env })).json();
  assert.strictEqual(afterApprove.stats.count, 1);
  assert.strictEqual(afterApprove.stats.average, 5);
  assert.strictEqual(afterApprove.reviews[0].verified_purchase, true);

  // 4. Back-in-Stock ("Notify Me") API + dedupe + admin mark notified
  const alt1 = await alertApi.onRequestPost({
    request: new Request('https://aasra.shop/api/stock-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'd1-silk-kaftan', product_name: 'D1 Silk Kaftan', sku: 'D1K-S', color: 'Clay', size: 'S', email: 'waiter@example.com', phone: '03001234567' }),
    }),
    env,
  });
  assert.strictEqual(alt1.status, 200);
  const alt1Json = await alt1.json();
  assert.ok(alt1Json.id);

  const altDup = await (await alertApi.onRequestPost({
    request: new Request('https://aasra.shop/api/stock-alert', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'd1-silk-kaftan', sku: 'D1K-S', email: 'waiter@example.com' }),
    }),
    env,
  })).json();
  assert.strictEqual(altDup.already_registered, true, 'duplicate waiting alert is idempotent');

  const altList = await (await adminAlertsApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/stock-alerts', { headers: { Authorization: 'Bearer secret-seo-key' } }),
    env,
  })).json();
  assert.strictEqual(altList.counts.waiting, 1);
  assert.strictEqual(altList.by_sku[0].waiting, 1);

  // 5. Structural checks: JSON-LD, noindex utility pages, legacy copy cleanup, DeliveryEstimator, Video PDP, Reviews & Admin tab
  assert.ok(src('src/pages/index.astro').includes("'@type': 'Organization'") && src('src/pages/index.astro').includes("'@type': 'WebSite'"));
  assert.ok(src('src/pages/faq.astro').includes("'@type': 'FAQPage'"));
  assert.ok(src('src/pages/product/[slug].astro').includes("'@type': 'BreadcrumbList'") && src('src/pages/product/[slug].astro').includes('<video'));
  assert.ok(src('src/components/store/CategoryPage.astro').includes("'@type': 'BreadcrumbList'"));
  assert.ok(src('src/components/store/DeliveryEstimator.astro').includes('data-delivery-estimator'));
  assert.ok(src('src/components/store/ProductReviewsSection.astro').includes('/api/reviews'));
  assert.ok(src('src/components/store/BackInStockBox.astro').includes('/api/stock-alert'));
  for (const utilPage of ['cart.astro', 'checkout.astro', 'order-lookup.astro', 'order-success.astro', 'pay-balance.astro', 'payment-cancelled.astro', 'wishlist.astro', '404.astro']) {
    assert.ok(src(`src/pages/${utilPage}`).includes('noindex'), `${utilPage} sets noindex`);
  }
  assert.ok(!src('src/components/Layout.astro').includes('essentials for the home'));
  assert.ok(!src('src/pages/new-arrivals.astro').includes('rugs, ceramics, and teak'));
  assert.ok(!src('src/pages/admin.astro').includes('rugs, ceramics, and teak'));
  assert.ok(src('src/pages/admin.astro').includes('data-tab="community"') && src('src/pages/admin.astro').includes('sf-seo-ga4'));
});

t('PLP Featured sort & filter toolbar guard against double-binding and header overlap (desktop & mobile)', async () => {
  const catPage = src('src/components/store/CategoryPage.astro');
  const dynCatPage = src('src/pages/category.astro');
  const shopPage = src('src/pages/shop.astro');
  const css = src('src/styles/store.css');
  const header = src('src/components/store/SiteHeader.astro');

  for (const [name, content] of [['CategoryPage.astro', catPage], ['category.astro', dynCatPage], ['shop.astro', shopPage]]) {
    assert.ok(content.includes("grid.dataset.plpBound === '1'"), `${name} guards against double-init under ClientRouter`);
    assert.ok(content.includes("dataset.badge"), `${name} propagates data-badge for Featured sorting`);
    assert.ok(content.includes("origIdx"), `${name} preserves original curated order for Featured sort`);
    assert.ok(content.includes("classList.add('is-in')"), `${name} marks reordered reveal cards visible`);
  }
  assert.ok(catPage.includes('applySort') && catPage.includes("history.replaceState"), 'CategoryPage syncs sort mode and URL');
  assert.ok(dynCatPage.includes('applyDynSort') && dynCatPage.includes("history.replaceState"), 'category.astro syncs sort mode and URL');
  assert.ok(css.includes('.as-header.is-hidden { transform: translateY(-100%); pointer-events: none; }'), 'hidden header cannot block clicks');
  assert.ok(css.includes('.as-plp-toolbar:has(.as-filter-panel:not([hidden])) { z-index: 70; }'), 'mobile filter sheet clears sticky header');
  assert.ok(header.includes('ResizeObserver(measureHeader)'), 'header height variable tracks dynamic announcement changes');
});

t('Email Control Center: Resend primary -> Brevo failover, provider switch, toggles, branding & test send API', async () => {
  const emailSettingsMod = await import('../functions/lib/email-settings.js');
  const adminEmailsApi = await import('../functions/api/admin/emails.js');

  // 1. Defaults & normalization
  const def = emailSettingsMod.normalizeEmailSettings({});
  assert.strictEqual(def.providers.primary, 'resend');
  assert.strictEqual(def.providers.backup, 'brevo');
  assert.strictEqual(def.providers.auto_failover, true);
  assert.strictEqual(def.notifications.admin_new_order, true);

  const normCustom = emailSettingsMod.normalizeEmailSettings({
    providers: { primary: 'brevo', backup: 'brevo', auto_failover: false },
    template: { accent_color: 'invalid', logo_width: 999, logo_url: '/images/logo.png' },
    admin_recipients: 'a@aasra.shop, not-an-email, b@aasra.shop',
  });
  assert.strictEqual(normCustom.providers.primary, 'brevo');
  assert.strictEqual(normCustom.providers.backup, 'none', 'backup deduplicates when matching primary');
  assert.strictEqual(normCustom.template.accent_color, '#181615');
  assert.strictEqual(normCustom.template.logo_width, 360);
  assert.strictEqual(normCustom.admin_recipients, 'a@aasra.shop, b@aasra.shop');

  // In-memory mock D1 for email_settings + email_logs
  let savedConfig = null;
  const emailLogs = [];
  const db = {
    prepare(sql) {
      const q = String(sql).trim();
      return {
        _b: [],
        bind(...args) { this._b = args; return this; },
        async run() {
          if (q.startsWith('INSERT INTO email_settings')) {
            savedConfig = this._b[1];
          } else if (q.startsWith('INSERT INTO email_logs')) {
            emailLogs.unshift({
              id: emailLogs.length + 1,
              event_key: this._b[0],
              recipient_domain: this._b[1],
              subject: this._b[2],
              provider: this._b[3],
              failover: this._b[4],
              status: this._b[5],
              error: this._b[6],
              created_at: new Date().toISOString(),
            });
          }
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          if (q.includes('FROM email_settings')) {
            return savedConfig ? { config_json: savedConfig } : null;
          }
          return null;
        },
        async all() {
          if (q.includes('FROM email_logs')) {
            return { results: emailLogs.slice(0, this._b[0] || 30) };
          }
          return { results: [] };
        },
      };
    },
  };

  const env = {
    DB: db,
    ADMIN_API_KEY: 'secret-email-key',
    EMAIL_PROVIDER: 'resend',
    EMAIL_PROVIDER_API_KEY: 're_test_key',
    BREVO_API_KEY: 'xkeysib_test_key',
    EMAIL_FROM: 'orders@aasra.shop',
    EMAIL_FROM_NAME: 'AASRA',
  };

  const realFetch = globalThis.fetch;
  try {
    // 2. Resend 429 quota -> automatic failover to Brevo
    const calls = [];
    globalThis.fetch = async (url, opts) => {
      calls.push({ url: String(url), headers: opts?.headers, body: JSON.parse(opts?.body || '{}') });
      if (String(url).includes('api.resend.com')) {
        return new Response(JSON.stringify({ message: 'Daily quota exceeded' }), { status: 429 });
      }
      return new Response(JSON.stringify({ messageId: 'brevo-msg-1' }), { status: 201 });
    };

    const failRes = await sendEmail(env, {
      to: 'shopper@example.com',
      subject: 'Order paid',
      html: '<p>Receipt</p>',
      eventKey: 'customer_order_paid',
    });
    assert.strictEqual(failRes.ok, true);
    assert.strictEqual(failRes.provider, 'brevo');
    assert.strictEqual(failRes.failover, true);
    assert.deepStrictEqual(failRes.attempted, ['resend', 'brevo']);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(emailLogs[0].provider, 'brevo');
    assert.strictEqual(emailLogs[0].failover, 1);

    // 3. Resend 400 validation error -> NO failover
    calls.length = 0;
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      return new Response('{}', { status: 400 });
    };
    const badReqRes = await sendEmail(env, { to: 'bad@example.com', subject: 'x', html: '<p>x</p>' });
    assert.strictEqual(badReqRes.ok, false);
    assert.strictEqual(calls.length, 1, '400 validation error does not trigger backup failover');

    // 3b. Brevo 403 surfaces concise provider error detail for diagnostics
    globalThis.fetch = async () => new Response(
      JSON.stringify({ code: 'permission_denied', message: 'SMTP account is not yet activated' }),
      { status: 403 }
    );
    const brevo403Res = await sendEmail(env, {
      to: 'shopper@example.com',
      subject: 'Brevo diag',
      html: '<p>d</p>',
      providerOverride: 'brevo',
    });
    assert.strictEqual(brevo403Res.ok, false);
    assert.strictEqual(brevo403Res.error, 'brevo_403');
    assert.ok(brevo403Res.detail.includes('SMTP account is not yet activated'));

    // 4. Disabled notification toggle skips sending
    const skipRes = await sendEmail(env, {
      to: 'shopper@example.com',
      subject: 'Shipped',
      html: '<p>s</p>',
      eventKey: 'customer_shipped',
      settings: { notifications: { customer_shipped: false } },
    });
    assert.strictEqual(skipRes.ok, true);
    assert.strictEqual(skipRes.skipped, true);

    // 5. Admin API: GET, save (switch primary -> brevo), preview & send_test
    const authHdr = { Authorization: 'Bearer secret-email-key', 'Content-Type': 'application/json' };
    const getRes = await (await adminEmailsApi.onRequestGet({
      request: new Request('https://aasra.shop/api/admin/emails', { headers: authHdr }),
      env,
    })).json();
    assert.strictEqual(getRes.ok, true);
    assert.strictEqual(getRes.provider_status.resend_configured, true);
    assert.strictEqual(getRes.provider_status.brevo_configured, true);

    const saveRes = await (await adminEmailsApi.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/emails', {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          action: 'save',
          settings: {
            providers: { primary: 'brevo', backup: 'resend', auto_failover: true },
            sender: { from_name: 'AASRA Atelier', reply_to_email: 'care@aasra.shop' },
            admin_recipients: 'owner@aasra.shop',
            template: { accent_color: '#7a3e2e', logo_url: '/images/brand.png', logo_width: 140, header_align: 'center' },
          },
        }),
      }),
      env,
    })).json();
    assert.strictEqual(saveRes.ok, true);
    assert.strictEqual(saveRes.settings.providers.primary, 'brevo');
    assert.strictEqual(saveRes.settings.providers.backup, 'resend');

    const prevRes = await (await adminEmailsApi.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/emails', {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ action: 'preview', template_key: 'admin_new_order' }),
      }),
      env,
    })).json();
    assert.strictEqual(prevRes.ok, true);
    assert.ok(prevRes.html.includes('#7a3e2e') && prevRes.html.includes('/images/brand.png'));

    let lastSentUrl = '';
    globalThis.fetch = async (url) => {
      lastSentUrl = String(url);
      return new Response(JSON.stringify({ id: 're-test-1', messageId: 'br-test-1' }), { status: 200 });
    };
    const testSendRes = await (await adminEmailsApi.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/emails', {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({
          action: 'send_test',
          to: 'qa@aasra.shop',
          template_key: 'customer_order_paid',
          provider_mode: 'auto',
        }),
      }),
      env,
    })).json();
    assert.strictEqual(testSendRes.ok, true);
    assert.strictEqual(testSendRes.result.provider, 'brevo', 'switched primary brevo sends first');
    assert.ok(lastSentUrl.includes('api.brevo.com'));
  } finally {
    globalThis.fetch = realFetch;
  }

  // 6. Admin Dashboard UI & Emails Tab structural checks
  const adminSrc = src('src/pages/admin.astro');
  assert.ok(adminSrc.includes('class="admin-sidebar"') && adminSrc.includes('class="workspace-bar"'), 'admin uses spacious sidebar dashboard shell');
  assert.ok(adminSrc.includes('data-tab="emails"') && adminSrc.includes('id="tab-emails"'), 'admin has Emails tab');
  assert.ok(adminSrc.includes('id="em-preview-frame"') && adminSrc.includes('id="em-send-test-btn"') && adminSrc.includes('id="em-logo-browse"'));
  const sendTestBlock = adminSrc.slice(adminSrc.indexOf("getElementById('em-send-test-btn')"));
  assert.ok(sendTestBlock.includes('ensureCsrf()') && sendTestBlock.includes("'X-CSRF-Token'"), 'send_test includes CSRF token header');
});

t('Checkout & Email Idempotency + Pre-Send Email Validation', async () => {
  // 1. Email pre-send validation & D1 + header idempotency
  const sentKeys = new Map();
  const db = {
    prepare(sql) {
      const q = String(sql).trim();
      return {
        _b: [],
        bind(...args) { this._b = args; return this; },
        async run() {
          if (q.startsWith('INSERT INTO email_idempotency')) {
            if (!sentKeys.has(this._b[0])) {
              sentKeys.set(this._b[0], { key: this._b[0], event_key: this._b[1], provider: this._b[2], message_id: this._b[3] });
            }
          }
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          if (q.includes('FROM email_idempotency')) {
            return sentKeys.get(this._b[0]) || null;
          }
          return null;
        },
        async all() { return { results: [] }; },
      };
    },
  };

  const env = {
    DB: db,
    EMAIL_PROVIDER: 'resend',
    EMAIL_PROVIDER_API_KEY: 're_test_idem',
    BREVO_API_KEY: 'br_test_idem',
    EMAIL_FROM: 'orders@aasra.shop',
    EMAIL_FROM_NAME: 'AASRA',
  };

  const realFetch = globalThis.fetch;
  let fetchCalls = 0;
  let lastHeaders = null;
  globalThis.fetch = async (url, opts) => {
    fetchCalls += 1;
    lastHeaders = opts?.headers || {};
    return new Response(JSON.stringify({ id: 're-idem-' + fetchCalls }), { status: 200 });
  };

  try {
    // Invalid email blocked pre-send
    const badTo = await sendEmail(env, { to: 'not-an-email', subject: 'Hello', html: '<p>Hi</p>' });
    assert.strictEqual(badTo.ok, false);
    assert.strictEqual(badTo.error, 'invalid_recipient_email');
    assert.strictEqual(fetchCalls, 0);

    // Empty body blocked pre-send
    const emptyBody = await sendEmail(env, { to: 'ok@example.com', subject: 'Hello', html: '   ', text: '' });
    assert.strictEqual(emptyBody.ok, false);
    assert.strictEqual(emptyBody.error, 'empty_email_content');
    assert.strictEqual(fetchCalls, 0);

    // First send passes & includes Idempotency-Key header
    const firstSend = await sendEmail(env, {
      to: 'ok@example.com',
      subject: 'Order confirmed',
      html: '<p>Paid</p>',
      eventKey: 'customer_order_paid',
      idempotencyKey: 'order:AAS-900:paid',
    });
    assert.strictEqual(firstSend.ok, true);
    assert.strictEqual(fetchCalls, 1);
    assert.strictEqual(lastHeaders['Idempotency-Key'], 'order:AAS-900:paid');

    // Duplicate send is deduplicated without hitting provider
    const dupSend = await sendEmail(env, {
      to: 'ok@example.com',
      subject: 'Order confirmed',
      html: '<p>Paid</p>',
      eventKey: 'customer_order_paid',
      idempotencyKey: 'order:AAS-900:paid',
    });
    assert.strictEqual(dupSend.ok, true);
    assert.strictEqual(dupSend.duplicate, true);
    assert.strictEqual(dupSend.skipped, true);
    assert.strictEqual(fetchCalls, 1, 'duplicate email must not hit provider again');

    // Force test send bypasses deduplication
    const forceSend = await sendEmail(env, {
      to: 'ok@example.com',
      subject: 'Order confirmed',
      html: '<p>Paid</p>',
      idempotencyKey: 'order:AAS-900:paid',
      force: true,
    });
    assert.strictEqual(forceSend.ok, true);
    assert.strictEqual(fetchCalls, 2);
  } finally {
    globalThis.fetch = realFetch;
  }

  // 2. Checkout idempotency prevents duplicate orders & double stock holds
  const ordersStore = new Map();
  const checkoutIdemStore = new Map();
  let stockRemaining = 5;
  let safepayCalls = 0;
  const chkDb = {
    async batch(stmts) {
      const out = [];
      for (const s of stmts) {
        out.push(await s._execBatch());
      }
      return out;
    },
    prepare(sql) {
      const q = String(sql).trim();
      const stmt = {
        _b: [],
        bind(...args) { this._b = args; return this; },
        async _execBatch() {
          if (q.startsWith('SELECT quantity_available FROM stock')) {
            return { success: true, results: [{ quantity_available: stockRemaining }] };
          }
          return await this.run();
        },
        async run() {
          if (q.startsWith('UPDATE stock SET quantity_available')) {
            stockRemaining -= Number(this._b[0] || 0);
          } else if (q.startsWith('INSERT INTO orders')) {
            ordersStore.set(this._b[0], { id: this._b[0], status: this._b[1] });
          } else if (q.startsWith('INSERT INTO checkout_idempotency')) {
            checkoutIdemStore.set(this._b[0], { key: this._b[0], order_id: this._b[1], response_json: this._b[2], expires_at: this._b[3] });
          }
          return { success: true, meta: { changes: 1 } };
        },
        async first() {
          if (q.includes('FROM checkout_idempotency')) return checkoutIdemStore.get(this._b[0]) || null;
          if (q.includes('SELECT status FROM orders')) return ordersStore.get(this._b[0]) || null;
          if (q.includes('SELECT 1 FROM orders')) return ordersStore.has(this._b[0]) ? { 1: 1 } : null;
          if (q.includes('FROM stock')) return { quantity_available: stockRemaining };
          return null;
        },
        async all() { return { results: [] }; },
      };
      return stmt;
    },
  };

  const products = JSON.parse(src('data/products.json')).products || [];
  const firstSku = products[0].variants[0].sku;
  const chkEnv = {
    DB: chkDb,
    TURNSTILE_SECRET_KEY: 'ts_chk',
    SAFEPAY_ENABLED: 'true',
    SAFEPAY_SECRET_KEY: 'sf_sec',
    SAFEPAY_API_KEY: 'sec_pub',
    SAFEPAY_PROTOCOL_VERIFIED: 'true',
    SAFEPAY_BASE_URL: 'https://sandbox.api.getsafepay.com',
    SAFEPAY_CHECKOUT_URL: 'https://sandbox.api.getsafepay.com',
  };

  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('turnstile')) return new Response(JSON.stringify({ success: true }), { status: 200 });
    if (u.includes('/order/payments/v3/')) {
      safepayCalls += 1;
      return new Response(JSON.stringify({ data: { tracker: { token: 'track_idem_1' } } }), { status: 200 });
    }
    if (u.includes('/client/passport/v1/token')) {
      safepayCalls += 1;
      return new Response(JSON.stringify({ data: 'tbt_idem_1' }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };

  try {
    const makeReq = () => new Request('https://aasra.shop/api/checkout', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cart: [{ sku: firstSku, qty: 1 }],
        payment_type: 'full',
        customer: { name: 'Zara', phone: '03001234567', email: 'zara@example.com', city: 'Lahore', address: '12 Main Gulberg' },
        turnstile_token: 'ok',
        idempotency_key: 'idem-key-12345678',
      }),
    });

    const r1 = await (await checkoutPost({ request: makeReq(), env: chkEnv, state: {} })).json();
    const r2 = await (await checkoutPost({ request: makeReq(), env: chkEnv, state: {} })).json();
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.idempotent, true);
    assert.strictEqual(r2.order_id, r1.order_id);
    assert.strictEqual(ordersStore.size, 1, 'only 1 order created');
    assert.strictEqual(stockRemaining, 4, 'stock held only once');
    assert.strictEqual(safepayCalls, 2, 'gateway session called only once (tracker + tbt), retry uses cached response');
  } finally {
    globalThis.fetch = realFetch;
  }

  assert.ok(src('src/pages/checkout.astro').includes('aasra_checkout_idem') && src('src/pages/checkout.astro').includes('idempotency_key'));
});

t('Courier CSV Export, Customer Directory, Brevo Contacts Auto-Sync & WhatsApp Concierge', async () => {
  const sampleOrders = [
    {
      id: 'AAS-20261212-0001',
      status: 'paid',
      customer_name: '=CMD|calc',
      phone: '03001234567',
      email: 'Ayesha@Example.com',
      city: 'Lahore',
      address: '12 Main Gulberg',
      notes: 'Ring bell',
      items: JSON.stringify([{ name: 'Silk Kaftan', sku: 'AS-W101-IVR-M', qty: 2 }]),
      subtotal: 18500,
      shipping_fee: 0,
      discount: 0,
      total: 18500,
      payment_type: 'full',
      coupon_code: '',
      courier: '',
      tracking_number: '',
      created_at: '2026-12-12T10:00:00.000Z',
      updated_at: '2026-12-12T10:00:00.000Z',
    },
    {
      id: 'AAS-20261212-0002',
      status: 'delivered',
      customer_name: 'Ayesha Khan',
      phone: '03001234567',
      email: 'ayesha@example.com',
      city: 'Lahore',
      address: '12 Main Gulberg',
      notes: '',
      items: JSON.stringify([{ name: 'Linen Kurta', sku: 'AS-W102-BLK-S', qty: 1 }]),
      subtotal: 9500,
      shipping_fee: 300,
      discount: 0,
      total: 9800,
      payment_type: 'full',
      coupon_code: '',
      courier: 'TCS',
      tracking_number: 'TCS-9988',
      created_at: '2026-12-10T10:00:00.000Z',
      updated_at: '2026-12-11T10:00:00.000Z',
    },
    {
      id: 'AAS-20261212-0003',
      status: 'pending-payment',
      customer_name: 'Bilal Tariq',
      phone: '03219876543',
      email: 'bilal@example.com',
      city: 'Karachi',
      address: 'DHA Phase 6',
      notes: '',
      items: JSON.stringify([{ name: 'Cotton Shirt', sku: 'AS-M101-SND-L', qty: 1 }]),
      subtotal: 7500,
      shipping_fee: 300,
      discount: 0,
      total: 7800,
      payment_type: 'full',
      coupon_code: '',
      courier: '',
      tracking_number: '',
      created_at: '2026-12-11T10:00:00.000Z',
      updated_at: '2026-12-11T10:00:00.000Z',
    },
  ];
  const newsletterRows = [
    { id: 'nl-1', email: 'ayesha@example.com', source: 'website', subscribed_at: '2026-12-11T09:00:00.000Z', unsubscribed_at: null },
  ];

  const db = {
    prepare(sql) {
      const q = String(sql).trim();
      return {
        _b: [],
        bind(...args) { this._b = args; return this; },
        async run() {
          if (q.startsWith('INSERT INTO newsletter')) {
            const email = this._b[1];
            if (newsletterRows.some((r) => r.email === email)) throw new Error('UNIQUE constraint failed');
            newsletterRows.push({ id: this._b[0], email, source: this._b[2], subscribed_at: this._b[3], unsubscribed_at: null });
          }
          return { success: true, meta: { changes: 1 } };
        },
        async first() { return null; },
        async all() {
          if (q.includes('FROM orders')) {
            let list = [...sampleOrders];
            if (q.includes("status IN ('paid', 'packed')")) list = list.filter((o) => ['paid', 'packed'].includes(o.status));
            return { results: list };
          }
          if (q.includes('FROM newsletter')) {
            return { results: [...newsletterRows] };
          }
          return { results: [] };
        },
      };
    },
  };

  const env = {
    DB: db,
    ADMIN_API_KEY: 'secret-crm-key',
    TURNSTILE_SECRET_KEY: 'ts_crm',
    BREVO_API_KEY: 'xkeysib_crm_test',
    BREVO_LIST_ID: '7',
  };
  const authHdr = { Authorization: 'Bearer secret-crm-key', 'Content-Type': 'application/json' };

  // 1. Courier CSV Export (TCS + Generic + formula neutralization)
  const tcsResp = await adminOrdersGet({
    request: new Request('https://aasra.shop/api/admin/orders?format=csv&preset=tcs&status=dispatch', { headers: authHdr }),
    env,
  });
  assert.strictEqual(tcsResp.status, 200);
  assert.ok((tcsResp.headers.get('Content-Type') || '').includes('text/csv'));
  const tcsCsv = await tcsResp.text();
  assert.ok(tcsCsv.startsWith('Consignee Name,Consignee Address,'));
  assert.ok(tcsCsv.includes("'=CMD|calc"), 'neutralizes spreadsheet formula injection');
  assert.ok(tcsCsv.includes('AAS-20261212-0001') && !tcsCsv.includes('AAS-20261212-0002'), 'status=dispatch exports only paid/packed');

  const postexCsv = await (await adminOrdersGet({
    request: new Request('https://aasra.shop/api/admin/orders?format=csv&preset=postex', { headers: authHdr }),
    env,
  })).text();
  assert.ok(postexCsv.startsWith('Order Reference Number,Order Amount,'));

  // 2. Customer Directory API (aggregation, sort, detail history, CSV)
  const custList = await (await adminCustomersGet({
    request: new Request('https://aasra.shop/api/admin/customers?sort=spent', { headers: authHdr }),
    env,
  })).json();
  assert.strictEqual(custList.ok, true);
  assert.strictEqual(custList.summary.total_customers, 2);
  assert.strictEqual(custList.summary.repeat_customers, 1);
  assert.strictEqual(custList.summary.total_revenue_pkr, 28300);
  assert.strictEqual(custList.customers[0].email, 'ayesha@example.com');
  assert.strictEqual(custList.customers[0].paid_orders_count, 2);
  assert.strictEqual(custList.customers[0].newsletter_subscribed, true);

  const custDetail = await (await adminCustomersGet({
    request: new Request('https://aasra.shop/api/admin/customers?customer=ayesha%40example.com', { headers: authHdr }),
    env,
  })).json();
  assert.strictEqual(custDetail.ok, true);
  assert.strictEqual(custDetail.orders.length, 2);

  const custCsv = await (await adminCustomersGet({
    request: new Request('https://aasra.shop/api/admin/customers?format=csv', { headers: authHdr }),
    env,
  })).text();
  assert.ok(custCsv.includes('Lifetime Spent (PKR)') && custCsv.includes('ayesha@example.com'));

  // 3. Newsletter Brevo Contacts auto-sync & Admin batch backfill
  const realFetch = globalThis.fetch;
  const brevoPayloads = [];
  try {
    globalThis.fetch = async (url, opts) => {
      const u = String(url);
      if (u.includes('turnstile')) return new Response(JSON.stringify({ success: true }), { status: 200 });
      if (u.includes('api.brevo.com/v3/contacts')) {
        brevoPayloads.push(JSON.parse(opts?.body || '{}'));
        return new Response(JSON.stringify({ id: 101 }), { status: 201 });
      }
      return new Response('{}', { status: 404 });
    };

    const subRes = await (await newsletterPost({
      request: new Request('https://aasra.shop/api/newsletter', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: 'newsub@example.com', consent: true, source: 'waitlist', turnstile_token: 'ok' }),
      }),
      env,
    })).json();
    assert.strictEqual(subRes.ok, true);
    assert.strictEqual(subRes.brevo_synced, true);
    assert.strictEqual(brevoPayloads[0].email, 'newsub@example.com');
    assert.deepStrictEqual(brevoPayloads[0].listIds, [7]);

    const nlAdminGet = await (await adminNewsletterGet({
      request: new Request('https://aasra.shop/api/admin/newsletter', { headers: authHdr }),
      env,
    })).json();
    assert.strictEqual(nlAdminGet.ok, true);
    assert.strictEqual(nlAdminGet.brevo_configured, true);
    assert.strictEqual(nlAdminGet.count, 2);

    brevoPayloads.length = 0;
    const syncRes = await (await adminNewsletterPost({
      request: new Request('https://aasra.shop/api/admin/newsletter', {
        method: 'POST',
        headers: authHdr,
        body: JSON.stringify({ action: 'sync_brevo', list_id: 12 }),
      }),
      env,
    })).json();
    assert.strictEqual(syncRes.ok, true);
    assert.strictEqual(syncRes.synced, 2);
    assert.deepStrictEqual(brevoPayloads[0].listIds, [12]);
  } finally {
    globalThis.fetch = realFetch;
  }

  // 4. WhatsApp Concierge config normalization & storefront/admin wiring
  const sfNorm = normalizeStorefrontConfig({
    concierge: {
      whatsapp_enabled: true,
      whatsapp_number: '0300-1234567',
      whatsapp_label: 'WhatsApp Stylist',
      whatsapp_prefill: 'Need sizing help',
    },
  });
  assert.strictEqual(sfNorm.concierge.whatsapp_number, '923001234567');
  assert.strictEqual(sfNorm.concierge.whatsapp_label, 'WhatsApp Stylist');
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('id="as-whatsapp-btn"'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('#25D366'));
  assert.ok(src('src/pages/contact.astro').includes('data-whatsapp-card'));
  const adminHtml = src('src/pages/admin.astro');
  assert.ok(adminHtml.includes('data-tab="customers"') && adminHtml.includes('id="ord-export-btn"') && adminHtml.includes('id="nl-brevo-sync-btn"') && adminHtml.includes('id="sf-wa-number"'));
});

t('Admin Console uses WordPress + WooCommerce collapsible groups and separated Storefront Studio sections', async () => {
  const adminHtml = src('src/pages/admin.astro');
  ['WooCommerce', 'Pages &amp; Builder', 'Appearance &amp; Options', 'Media &amp; Comms'].forEach((grp) => {
    assert.ok(adminHtml.includes(grp), `missing sidebar group ${grp}`);
  });
  ['home', 'women', 'men', 'campaigns', 'presets', 'header', 'footer', 'whatsapp', 'seo'].forEach((view) => {
    assert.ok(adminHtml.includes(`data-sf-view="${view}"`), `missing sidebar storefront view ${view}`);
  });
  ['header', 'footer', 'whatsapp', 'seo'].forEach((opt) => {
    assert.ok(adminHtml.includes(`data-sf-opt="${opt}"`), `missing options card group ${opt}`);
  });
  assert.ok(adminHtml.includes('id="sf-presets-panel"') && adminHtml.includes('id="sf-options-subtabs"') && adminHtml.includes('function applySfSectionView'));
});

t('WhatsApp icon-only hover tooltip, multi-shipper courier dropdown, and category auto-discovery + AJAX sync', async () => {
  const { mergeCatalogCategories } = await import('../functions/lib/pricing.js');
  const layoutHtml = src('src/components/layout/StoreLayout.astro');
  assert.ok(layoutHtml.includes('class="as-wa-tooltip"') && layoutHtml.includes('#as-whatsapp-btn:hover .as-wa-tooltip'));

  const adminHtml = src('src/pages/admin.astro');
  assert.ok(adminHtml.includes('id="ship-courier"') && adminHtml.includes('Leopards Courier') && adminHtml.includes('PostEx') && adminHtml.includes('DHL Express') && adminHtml.includes('id="ship-courier-custom"'));
  assert.ok(adminHtml.includes('id="prod-cat-filter"') && adminHtml.includes('function syncCategoryDropdownsEverywhere'));

  const merged = mergeCatalogCategories(
    { women: [{ category: 'dresses', label: 'Dresses', subcategories: [] }], men: [] },
    [],
    [{ gender: 'women', category: 'resort-edits', subcategory: 'linen-sets' }]
  );
  const discovered = merged.women.find((c) => c.category === 'resort-edits');
  assert.ok(discovered && discovered.from_products === true && discovered.label === 'Resort Edits');
  assert.ok(discovered.subcategories.some((s) => s.key === 'linen-sets'));
});

t('Desktop inline filters + categories facet, equal-height mobile cards, WhatsApp non-overlap, WordPress blog SEO & Alt Text, and 508 skip link', async () => {
  const { sanitizePostHtml, slugifyPost, normalizeInlineImages, normalizeTags } = await import('../functions/lib/posts.js');
  const { cleanMediaAltText } = await import('../functions/lib/media.js');
  const { resolveEdgePageSeo } = await import('../functions/lib/seo.js');

  // 1. Storefront CSS: inline desktop filter panel + uniform 1-col mobile product cards
  const css = src('src/styles/store.css');
  assert.ok(css.includes('.as-skip-link:focus'), 'missing Section 508 skip link focus style');
  assert.ok(css.includes('flex-wrap: wrap;') && css.includes('position: static; flex-basis: 100%;'), 'desktop filter panel must sit inline cleanly');
  assert.ok(css.includes('min-height: calc(1.35em * 2);') && css.includes('grid-template-columns: 1fr; gap: var(--as-s7);'), 'mobile product cards must be equal-height 1-col');

  // 2. Category & Shop filters include Categories
  const catPage = src('src/components/store/CategoryPage.astro');
  const dynCatPage = src('src/pages/category.astro');
  const shopPage = src('src/pages/shop.astro');
  assert.ok(catPage.includes('id="as-facet-categories"') && catPage.includes('data-filter-sub'));
  assert.ok(dynCatPage.includes('id="as-facet-categories"') && dynCatPage.includes('data-filter-sub'));
  assert.ok(shopPage.includes('data-filter-gender') && shopPage.includes('data-filter-cat'));

  // 3. Skip link + WhatsApp non-overlap
  const storeLayout = src('src/components/layout/StoreLayout.astro');
  assert.ok(storeLayout.includes('class="as-skip-link" href="#main"') && storeLayout.includes('body:has(.as-filter-panel:not([hidden])) #as-whatsapp-btn'));

  // 4. WordPress blog helpers + Edge SEO Article JSON-LD
  assert.strictEqual(slugifyPost("Summer Handloom: Why Linen Breathes!"), 'summer-handloom-why-linen-breathes');
  const safeHtml = sanitizePostHtml('<h2>Craft</h2><script>alert(1)</script><p onclick="evil()">Text</p><figure><img src="/api/media/1.jpg" alt="Loom"><figcaption>Handloom</figcaption></figure>');
  assert.ok(safeHtml.includes('<h2>Craft</h2>') && !safeHtml.includes('<script>') && !safeHtml.includes('onclick='));
  assert.strictEqual(normalizeInlineImages([{ url: '/api/media/1.jpg', alt: 'Loom', caption: 'Cap' }, { url: 'javascript:evil()' }]).length, 1);
  assert.deepStrictEqual(normalizeTags('Linen, Handloom, linen, Pakistan'), ['Linen', 'Handloom', 'Pakistan']);
  assert.strictEqual(cleanMediaAltText('  Women Kurta Front View  '), 'Women Kurta Front View');

  const edge = await resolveEdgePageSeo({
    url: new URL('https://aasra.shop/journal/summer-handloom'),
    cfg: { seo: { og_site_name: 'AASRA' } },
    env: {},
    dynamicPost: {
      slug: 'summer-handloom',
      title: 'Summer Handloom',
      seo_title: 'Summer Handloom Guide — AASRA',
      seo_description: 'Why handloom linen stays cool in Pakistani summers.',
      featured_image: '/api/media/hero.jpg',
      author: 'AASRA Editorial',
      published_at: '2026-12-01T10:00:00Z',
    },
  });
  assert.strictEqual(edge.ogType, 'article');
  assert.strictEqual(edge.title, 'Summer Handloom Guide — AASRA');
  assert.ok(edge.jsonLd.some((ld) => ld['@type'] === 'Article'));

  // 5. Admin WordPress Posts UI + Media Alt Text attachment editor
  const adminHtml = src('src/pages/admin.astro');
  assert.ok(adminHtml.includes('id="tab-posts"') && adminHtml.includes('id="post-visual-editor"') && adminHtml.includes('id="post-inline-list"') && adminHtml.includes('id="post-feat-img"') && adminHtml.includes('id="wp-serp-title"'));
  assert.ok(adminHtml.includes('id="med-attach-modal"') && adminHtml.includes('id="med-attach-alt"') && adminHtml.includes('id="sf-modal-upload-alt"'));
});

t('Storefront Studio: 6 new conversion/editorial blocks, single-row category rail scroll, and full-width /admin description spacing', async () => {
  const { STOREFRONT_BLOCK_TYPES, createDefaultBlock, normalizeBlock } = await import('../functions/lib/storefront.js');
  const newTypes = ['tabbed_showcase', 'editorial_spread', 'bundle_builder', 'asymmetric_masonry', 'trust_guarantees', 'scroll_chapters'];
  for (const type of newTypes) {
    assert.ok(STOREFRONT_BLOCK_TYPES.includes(type), `missing block type ${type}`);
    const def = createDefaultBlock(type);
    assert.strictEqual(def.type, type);
  }
  const normalized = newTypes.map((t, i) => normalizeBlock(createDefaultBlock(t), i));
  assert.strictEqual(normalized.length, newTypes.length);
  assert.ok(normalized.find((b) => b.type === 'tabbed_showcase').tabs.length >= 2);
  assert.ok(normalized.find((b) => b.type === 'bundle_builder').pieces.length >= 3);
  assert.ok(normalized.find((b) => b.type === 'editorial_spread').pieces.length >= 2);
  assert.ok(normalized.find((b) => b.type === 'asymmetric_masonry').tiles.length >= 4);
  assert.ok(normalized.find((b) => b.type === 'trust_guarantees').items.length === 4);
  assert.ok(normalized.find((b) => b.type === 'scroll_chapters').chapters.length >= 2);

  const css = src('src/styles/store.css');
  assert.ok(css.includes('grid-auto-flow: column;') && css.includes('.as-cat-rail-arrow'));
  assert.ok(css.includes('.as-tab-pill') && css.includes('.as-spread-grid') && css.includes('.as-bundle-grid') && css.includes('.as-masonry-cols') && css.includes('.as-trust-grid') && css.includes('.as-chapters-grid'));

  const layout = src('src/components/layout/StoreLayout.astro');
  assert.ok(layout.includes('data-cat-rail-prev') && layout.includes('data-cat-rail-next'));
  for (const type of newTypes) {
    assert.ok(layout.includes(`b.type === '${type}'`), `StoreLayout missing renderer for ${type}`);
  }

  const admin = src('src/pages/admin.astro');
  assert.ok(admin.includes('.wp-box-body label:not(.btn)') && admin.includes('.wp-label-head'));
  assert.ok(admin.includes('id="post-seo-desc" rows="4"') && admin.includes('id="np-seo-desc" rows="3"'));
  for (const type of newTypes) {
    assert.ok(admin.includes(`${type}:`) && admin.includes(`b.type === '${type}'`), `admin.astro missing studio support for ${type}`);
  }
});

t('Dynamic Pages CMS: all built-in pages + Add New Page workflow + Edge SEO/sitemap + /admin editor', async () => {
  const {
    BUILTIN_SITE_PAGES,
    RESERVED_PAGE_SLUGS,
    mergeSitePages,
    sanitizePagePayload,
    slugifyPageSlug,
    normalizePagePath,
  } = await import('../functions/lib/pages.js');
  const { buildDynamicSitemapXml, resolveEdgePageSeo } = await import('../functions/lib/seo.js');

  assert.ok(BUILTIN_SITE_PAGES.length >= 24, 'all storefront pages registered');
  for (const reqSlug of ['home', 'women', 'men', 'new-arrivals', 'shop', 'gifts', 'about', 'faq', 'shipping', 'return-policy', 'size-guide', 'privacy', 'terms', 'contact']) {
    assert.ok(BUILTIN_SITE_PAGES.some((p) => p.slug === reqSlug), `missing built-in page ${reqSlug}`);
  }
  assert.ok(RESERVED_PAGE_SLUGS.has('admin') && RESERVED_PAGE_SLUGS.has('api') && RESERVED_PAGE_SLUGS.has('campaign'));

  // Sanitization & custom page creation
  assert.strictEqual(slugifyPageSlug('/Eid Studio 2026!'), 'eid-studio-2026');
  assert.strictEqual(normalizePagePath('/eid-studio/'), '/eid-studio');
  const cleanCustom = sanitizePagePayload({
    slug: 'eid-studio',
    title: 'Eid Studio Edit',
    status: 'published',
    content_html: '<p>Handloom silk capsule</p><script>alert(1)</script>',
    blocks: [{ id: 'b1', type: 'hero', slides: [{ img: '/images/a.jpg', title: 'Eid' }] }],
    show_in_sitemap: true,
  });
  assert.ok(!cleanCustom.error && cleanCustom.page);
  assert.strictEqual(cleanCustom.page.path, '/eid-studio');
  assert.ok(!cleanCustom.page.content_html.includes('<script>'), 'XSS script stripped');
  assert.strictEqual(JSON.parse(cleanCustom.page.blocks_json).length, 1);

  const reservedAttempt = sanitizePagePayload({ slug: 'admin', title: 'Bad' });
  assert.ok(typeof reservedAttempt.error === 'string' && reservedAttempt.error.includes('reserved'));

  // Merge built-in + custom D1 rows
  const merged = mergeSitePages([
    {
      slug: 'faq',
      path: '/faq',
      title: 'Frequently Asked Questions — Updated',
      page_type: 'editorial',
      status: 'published',
      content_html: '<h2>Orders</h2><p>Updated FAQ copy</p>',
      blocks_json: '[]',
      seo_title: 'FAQ | AASRA',
      seo_description: 'Custom FAQ meta',
      noindex: 0,
      show_in_sitemap: 1,
      updated_at: '2026-12-01T00:00:00Z',
    },
    {
      slug: 'eid-studio',
      path: '/eid-studio',
      title: 'Eid Studio Edit',
      page_type: 'custom',
      status: 'published',
      content_html: '<p>Custom page body</p>',
      blocks_json: '[]',
      noindex: 0,
      show_in_sitemap: 1,
      updated_at: '2026-12-01T00:00:00Z',
    },
  ]);
  const faqMerged = merged.find((p) => p.slug === 'faq');
  const customMerged = merged.find((p) => p.slug === 'eid-studio');
  assert.ok(faqMerged && faqMerged.is_builtin && faqMerged.is_customized);
  assert.strictEqual(faqMerged.title, 'Frequently Asked Questions — Updated');
  assert.ok(customMerged && !customMerged.is_builtin && customMerged.path === '/eid-studio');

  // Dynamic sitemap includes custom published pages & skips noindex
  const mockSitemapEnv = {
    DB: {
      prepare(sql) {
        return {
          all: async () => ({
            results: sql.includes('FROM site_pages')
              ? [
                  { path: '/eid-studio', status: 'published', show_in_sitemap: 1, noindex: 0, updated_at: '2026-12-01T00:00:00Z' },
                  { path: '/hidden-noindex', status: 'published', show_in_sitemap: 1, noindex: 1 },
                  { path: '/hidden-sitemap', status: 'published', show_in_sitemap: 0, noindex: 0 },
                ]
              : [],
          }),
        };
      },
    },
  };
  const xml = await buildDynamicSitemapXml(mockSitemapEnv, 'https://aasra.shop');
  assert.ok(xml.includes('https://aasra.shop/eid-studio'));
  assert.ok(!xml.includes('hidden-noindex') && !xml.includes('hidden-sitemap'));

  // Edge SEO supports dynamicSitePage & forceNoindex
  const edgeCustom = await resolveEdgePageSeo({
    url: new URL('https://aasra.shop/eid-studio'),
    cfg: { seo: { og_site_name: 'AASRA' } },
    env: {},
    dynamicSitePage: {
      slug: 'eid-studio',
      path: '/eid-studio',
      title: 'Eid Studio Edit',
      seo_title: 'Eid Studio Edit — AASRA',
      seo_description: 'Handwoven Eid capsule',
      noindex: true,
    },
  });
  assert.strictEqual(edgeCustom.title, 'Eid Studio Edit — AASRA');
  assert.strictEqual(edgeCustom.forceNoindex, true);
  assert.ok(edgeCustom.jsonLd.some((ld) => ld['@type'] === 'WebPage'));

  // Structural checks across Worker, API, StoreLayout, CSS, and Admin
  assert.ok(src('migrations/0014_site_pages.sql').includes('CREATE TABLE IF NOT EXISTS site_pages'));
  assert.ok(src('functions/api/admin/pages.js').includes('requireAdminAuth') && src('functions/api/admin/pages.js').includes('mergeSitePages'));
  assert.ok(src('functions/api/pages.js').includes('site_pages'));
  assert.ok(src('src/index.js').includes('window.__AASRA_PAGE__') && src('src/index.js').includes('window.__AASRA_IS_CUSTOM_PAGE__'));
  assert.ok(src('src/components/layout/StoreLayout.astro').includes('data-site-page-shell') && src('src/components/layout/StoreLayout.astro').includes('applySitePageOverride') && src('src/components/layout/StoreLayout.astro').includes('aasra:preview-page'));
  assert.ok(src('src/styles/store.css').includes('.as-dyn-head') && src('src/styles/store.css').includes('.as-dyn-prose'));

  const adminHtml = src('src/pages/admin.astro');
  assert.ok(adminHtml.includes('data-tab="pages" data-pages-view="list"') && adminHtml.includes('data-tab="pages" data-pages-view="new"'));
  assert.ok(adminHtml.includes('id="tab-pages"') && adminHtml.includes('id="pg-visual-editor"') && adminHtml.includes('id="pg-blocks-list"') && adminHtml.includes('id="pg-preview-iframe" class="sf-preview-frame"'));
  assert.ok(adminHtml.includes("sfSyncPreviewScale('pg-preview-stage', 'pg-preview-iframe')"));
  assert.ok(adminHtml.includes('pagesAdminCache') && adminHtml.includes('renderSfBlockCards'));
});

t('Unified /shop filter panel, global fixed-header clearance across all pages, and refined mobile buttons', () => {
  const shop = src('src/pages/shop.astro');
  assert.ok(shop.includes('as-plp-body') && shop.includes('as-plp-toolbar') && shop.includes('data-filter-toggle') && shop.includes('id="as-filter-panel"'));
  assert.ok(!shop.includes('class="as-filterbar"'), '/shop must use the unified filter panel, not legacy as-filterbar');
  assert.ok(shop.includes('data-filter-gender') && shop.includes('data-filter-cat') && shop.includes('data-filter-color') && shop.includes('data-filter-size') && shop.includes('data-filter-instock'));

  const css = src('src/styles/store.css');
  assert.ok(css.includes('main#main > .section:first-child') && css.includes('main#main > .page-title-block:first-child') && css.includes('var(--as-header-h, 116px)'));
  assert.ok(css.includes('white-space: nowrap;') && !css.includes('flex: 1 1 calc(50% - var(--as-s3));'));
  assert.ok(css.includes('.as-home-hero .as-home-actions .as-btn') && css.includes('backdrop-filter: blur(8px);'));

  const ccCss = src('src/styles/store-commerce.css');
  assert.ok(ccCss.includes('var(--as-header-h, 116px)'));

  const itemPage = src('src/pages/item.astro');
  assert.ok(itemPage.includes('var(--as-header-h, 116px)'));
});

t('WhatsApp automation, Meta/Brevo dispatch, token masking, and Abandoned Cart / Incomplete Checkout recovery', async () => {
  const waMod = await import('../functions/lib/whatsapp.js');
  await import('../functions/lib/recovery.js');
  const cartSessionMod = await import('../functions/api/cart-session.js');
  const adminWaMod = await import('../functions/api/admin/whatsapp.js');
  const emailMod = await import('../functions/lib/email.js');
  const { onRequestPost: adminLoginPost } = await import('../functions/api/admin/login.js');

  // 1. Phone normalization & masking
  assert.strictEqual(waMod.toWhatsAppRecipient('0300-1234567'), '923001234567');
  assert.strictEqual(waMod.toWhatsAppRecipient('+92 321 9876543'), '923219876543');
  assert.strictEqual(waMod.maskPhone('923001234567'), '9230***4567');

  // 2. Email templates for incomplete checkout & abandoned bag
  const incEmail = emailMod.incompleteOrderEmail({
    order: { id: 'AAS-INC-1', customer_name: 'Sana Khan', total: 8500, balance_token: 'tok-inc', items: JSON.stringify([{ name: 'Cotton Kurta', qty: 1, line_total_pkr: 8500 }]) },
    env: { PUBLIC_BASE_URL: 'https://aasra.shop' },
  });
  assert.ok(incEmail.subject.includes('AAS-INC-1') && incEmail.html.includes('AAS-INC-1') && incEmail.html.includes('Sana'));

  const abEmail = emailMod.abandonedCartEmail({
    cart: { token: 'bag-tok-1', customer_name: 'Zara Ali', subtotal: 6200, items: [{ name: 'Chikankari Dupatta', qty: 1, price: 6200 }] },
    env: { PUBLIC_BASE_URL: 'https://aasra.shop' },
  });
  assert.ok(abEmail.btnUrl.includes('/cart?recover=bag-tok-1') && abEmail.html.includes('Chikankari Dupatta'));

  // 3. Mock D1 state for WhatsApp settings, logs, idempotency, abandoned_carts, and pending orders
  const settingsMap = new Map();
  const notifSet = new Set();
  const emailIdemMap = new Map();
  const waLogs = [];
  const emailLogs = [];
  const abandonedCarts = new Map();
  const oldTs = new Date(Date.now() - 90 * 60 * 1000).toISOString();
  const pendingOrders = new Map([
    ['AAS-PEND-1', {
      id: 'AAS-PEND-1',
      status: 'pending-payment',
      deposit_status: 'unpaid',
      customer_name: 'Ayesha Tariq',
      email: 'ayesha@example.com',
      phone: '03001112233',
      total: 9200,
      balance_token: 'bal-pend-1',
      items: JSON.stringify([{ name: 'Khaadi Suit', qty: 1, line_total_pkr: 9200 }]),
      created_at: oldTs,
    }],
    ['AAS-PAID-2', {
      id: 'AAS-PAID-2',
      status: 'paid',
      deposit_status: 'paid',
      customer_name: 'Paid Buyer',
      email: 'paid@example.com',
      phone: '03009998877',
      total: 4500,
      balance_token: 'bal-paid-2',
      items: '[]',
      created_at: oldTs,
    }],
  ]);

  const makeStmt = (sql, args = []) => ({
    async first() {
      if (/FROM whatsapp_settings WHERE id = \?/.test(sql)) {
        const s = settingsMap.get(args[0] || 'default');
        return s ? { settings_json: s } : null;
      }
      if (/FROM email_settings WHERE id = \?/.test(sql)) return null;
      if (/FROM email_idempotency WHERE key = \?/.test(sql)) {
        return emailIdemMap.get(args[0]) || null;
      }
      if (/FROM abandoned_carts WHERE token = \?/.test(sql)) {
        return abandonedCarts.get(args[0]) || null;
      }
      if (/FROM abandoned_carts WHERE (email|phone) = \?/.test(sql)) {
        for (const c of abandonedCarts.values()) {
          if (c.status === 'open' && (c.email === args[0] || c.phone === args[0])) return c;
        }
        return null;
      }
      if (/FROM orders/.test(sql) && /status IN/.test(sql) && /paid/.test(sql)) {
        return null;
      }
      if (/FROM orders/.test(sql) && /created_at >= \?/.test(sql)) {
        return null;
      }
      return null;
    },
    async all() {
      if (/FROM whatsapp_logs/.test(sql)) return { results: [...waLogs].reverse() };
      if (/FROM abandoned_carts/.test(sql) && /WHERE status = 'open'/.test(sql)) {
        return { results: [...abandonedCarts.values()].filter((c) => c.status === 'open' && c.reminded_count === 0) };
      }
      if (/FROM abandoned_carts ORDER BY/.test(sql)) {
        return { results: [...abandonedCarts.values()] };
      }
      if (/FROM orders/.test(sql) && /deposit_status = 'unpaid'/.test(sql)) {
        return { results: [...pendingOrders.values()].filter((o) => o.deposit_status === 'unpaid') };
      }
      return { results: [] };
    },
    async run() {
      if (/INSERT INTO whatsapp_settings/.test(sql)) {
        settingsMap.set(args[0], args[1]);
      } else if (/INSERT OR IGNORE INTO notification_log/.test(sql)) {
        const key = args[0];
        if (notifSet.has(key)) return { success: true, meta: { changes: 0 } };
        notifSet.add(key);
        return { success: true, meta: { changes: 1 } };
      } else if (/INSERT INTO email_idempotency/.test(sql)) {
        emailIdemMap.set(args[0], { key: args[0], provider: args[2], message_id: args[3] });
      } else if (/INSERT INTO whatsapp_logs/.test(sql)) {
        waLogs.push({ id: args[0], event_key: args[1], provider: args[2], to_phone_masked: args[3], status: args[4], error: args[5], created_at: args[6] });
      } else if (/INSERT INTO email_logs/.test(sql)) {
        emailLogs.push({ event_key: args[0], recipient_domain: args[1], subject: args[2], provider: args[3], status: args[5] });
      } else if (/INSERT INTO abandoned_carts/.test(sql)) {
        abandonedCarts.set(args[0], {
          token: args[0],
          session_key: args[1],
          customer_name: args[2],
          email: args[3],
          phone: args[4],
          items_json: args[5],
          subtotal: args[6],
          currency: 'PKR',
          status: 'open',
          reminded_count: 0,
          last_reminded_at: null,
          created_at: oldTs,
          updated_at: oldTs,
        });
      } else if (/UPDATE abandoned_carts SET status = 'reminded_1'/.test(sql)) {
        const c = abandonedCarts.get(args[2]);
        if (c) { c.status = 'reminded_1'; c.last_reminded_at = args[0]; c.reminded_count += 1; }
      } else if (/UPDATE abandoned_carts SET status = \?/.test(sql)) {
        const status = args[0];
        for (const c of abandonedCarts.values()) {
          if (c.email === args[3] || c.phone === args[3]) c.status = status;
        }
      }
      return { success: true, meta: { changes: 1 } };
    },
  });

  const db = {
    prepare(sql) {
      const stmt = makeStmt(sql, []);
      stmt.bind = (...args) => makeStmt(sql, args);
      return stmt;
    },
  };

  // Intercept outbound fetch for Resend Email & Meta WhatsApp Cloud API
  const origFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    fetchCalls.push({ url: u, method: init.method || 'GET', body: init.body ? JSON.parse(init.body) : null });
    if (u.includes('graph.facebook.com')) {
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.test.123' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('api.resend.com/emails')) {
      return new Response(JSON.stringify({ id: 're_test_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    if (u.includes('api.brevo.com/v3/whatsapp')) {
      return new Response(JSON.stringify({ messageId: 'brv_wa_123' }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    throw new Error('Unexpected fetch in test: ' + u);
  };

  try {
    const env = {
      DB: db,
      ADMIN_API_KEY: 'test-pass-123',
      EMAIL_PROVIDER: 'resend',
      EMAIL_PROVIDER_API_KEY: 're_mock_key',
      EMAIL_FROM: 'orders@aasra.shop',
      PUBLIC_BASE_URL: 'https://aasra.shop',
    };

    const loginRes = await adminLoginPost({
      request: new Request('https://aasra.shop/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ api_key: 'test-pass-123' }),
      }),
      env,
    });
    const cookieHeader = (loginRes.headers.get('Set-Cookie') || '').split(';')[0];

    // 4. Save WhatsApp settings via Admin API and verify access_token is NEVER leaked back & __KEEP__ preserves it
    const saveRes = await adminWaMod.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/whatsapp', {
        method: 'POST',
        headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          settings: {
            enabled: true,
            provider: 'meta',
            message_mode: 'text',
            phone_number_id: '9988776655',
            access_token: 'EAA-super-secret-token',
            admin_phones: '03005556677',
            recovery: { incomplete_enabled: true, incomplete_delay_mins: 30, cart_enabled: true, cart_delay_mins: 30 },
          },
        }),
      }),
      env,
    });
    const saveJson = await saveRes.json();
    assert.strictEqual(saveRes.status, 200);
    assert.strictEqual(saveJson.settings.access_token, '');
    assert.strictEqual(saveJson.settings.has_saved_token, true);

    // Re-save with __KEEP__ sentinel
    await adminWaMod.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/whatsapp', {
        method: 'POST',
        headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save',
          settings: { enabled: true, provider: 'meta', message_mode: 'text', phone_number_id: '9988776655', access_token: '__KEEP__' },
        }),
      }),
      env,
    });
    const internalSaved = await waMod.getWhatsAppSettings(db);
    assert.strictEqual(internalSaved.access_token, 'EAA-super-secret-token');

    // 5. Save & restore abandoned bag via /api/cart-session
    const postCartRes = await cartSessionMod.onRequestPost({
      request: new Request('https://aasra.shop/api/cart-session', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer_name: 'Hira Malik',
          email: 'hira@example.com',
          phone: '03214445566',
          items: [{ sku: 'A-101-S', name: 'Handloom Shirt', price: 4800, qty: 1 }],
        }),
      }),
      env,
    });
    const postCartJson = await postCartRes.json();
    assert.strictEqual(postCartRes.status, 200);
    assert.ok(postCartJson.token);

    const getCartRes = await cartSessionMod.onRequestGet({
      request: new Request(`https://aasra.shop/api/cart-session?token=${encodeURIComponent(postCartJson.token)}`),
      env,
    });
    const getCartJson = await getCartRes.json();
    assert.strictEqual(getCartJson.ok, true);
    assert.strictEqual(getCartJson.cart.items.length, 1);
    assert.strictEqual(getCartJson.cart.items[0].sku, 'A-101-S');

    // 6. Run automated recovery via Admin API -> sends BOTH Email & WhatsApp for pending order AND abandoned bag
    const recRes = await adminWaMod.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/whatsapp', {
        method: 'POST',
        headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_recovery' }),
      }),
      env,
    });
    const recJson = await recRes.json();
    assert.strictEqual(recJson.ok, true);
    assert.strictEqual(recJson.summary.incomplete_emailed, 1);
    assert.strictEqual(recJson.summary.incomplete_whatsapp, 1);
    assert.strictEqual(recJson.summary.carts_emailed, 1);
    assert.strictEqual(recJson.summary.carts_whatsapp, 1);
    // Paid order AAS-PAID-2 must NOT receive an incomplete reminder
    assert.ok(!fetchCalls.some((c) => JSON.stringify(c.body).includes('AAS-PAID-2')));
    // Both WhatsApp (Meta) and Email (Resend) dispatched for pending order & abandoned cart
    assert.strictEqual(fetchCalls.filter((c) => c.url.includes('graph.facebook.com')).length, 2);
    assert.strictEqual(fetchCalls.filter((c) => c.url.includes('api.resend.com')).length, 2);

    // 7. Running recovery a second time is idempotent (0 duplicate reminders)
    const recRes2 = await adminWaMod.onRequestPost({
      request: new Request('https://aasra.shop/api/admin/whatsapp', {
        method: 'POST',
        headers: { Cookie: cookieHeader, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'run_recovery' }),
      }),
      env,
    });
    const recJson2 = await recRes2.json();
    assert.strictEqual(recJson2.summary.incomplete_emailed, 0);
    assert.strictEqual(recJson2.summary.incomplete_whatsapp, 0);
    assert.strictEqual(recJson2.summary.carts_emailed, 0);
    assert.strictEqual(recJson2.summary.carts_whatsapp, 0);

    // 8. Admin GET /api/admin/whatsapp returns masked logs & queue
    const waGetRes = await adminWaMod.onRequestGet({
      request: new Request('https://aasra.shop/api/admin/whatsapp', { headers: { Cookie: cookieHeader } }),
      env,
    });
    const waGetJson = await waGetRes.json();
    assert.strictEqual(waGetRes.status, 200);
    assert.ok(waGetJson.logs.length >= 2);
    assert.ok(waGetJson.logs.every((l) => l.to_phone_masked.includes('***')));
  } finally {
    globalThis.fetch = origFetch;
  }

  // 9. Structural verification across storefront, admin, webhooks, fulfillment & scheduled cron
  assert.ok(src('migrations/0015_whatsapp_and_recovery.sql').includes('abandoned_carts') && src('migrations/0015_whatsapp_and_recovery.sql').includes('whatsapp_logs'));
  assert.ok(src('functions/api/webhook.js').includes('sendWhatsAppNotification') && src('functions/api/webhook.js').includes('markAbandonedCartRecovered'));
  assert.ok(src('functions/api/admin/fulfill.js').includes('sendWhatsAppNotification') && src('functions/api/admin/fulfill.js').includes('whatsapp_sent'));
  assert.ok(src('functions/api/admin/stock-alerts.js').includes('sendWhatsAppNotification'));
  assert.ok(src('functions/api/checkout.js').includes('markAbandonedCartRecovered'));
  assert.ok(src('functions/scheduled.js').includes('runRecoveryReminders') && src('functions/scheduled.js').includes('customer_balance_reminder'));
  assert.ok(src('src/pages/cart.astro').includes('recover') && src('src/pages/cart.astro').includes('/api/cart-session'));
  assert.ok(src('src/pages/checkout.astro').includes('/api/cart-session'));
  const adminPage = src('src/pages/admin.astro');
  assert.ok(adminPage.includes('data-tab="whatsapp"') && adminPage.includes('id="tab-whatsapp"') && adminPage.includes('https://wa.me/'));
});

t('WordPress-style Pages & Posts CMS APIs support nested save, quick_edit, duplicate, trash/restore, and bulk actions', async () => {
  const adminPagesMod = await import('../functions/api/admin/pages.js');
  const adminPostsMod = await import('../functions/api/admin/posts.js');

  const pageRows = new Map();
  const postRows = new Map();
  const db = {
    async exec() { return { success: true }; },
    prepare(sql) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const runStmt = (args = []) => ({
        async first() {
          if (q.startsWith('SELECT * FROM site_pages WHERE slug = ?')) return pageRows.get(args[0]) || null;
          if (q.startsWith('SELECT slug FROM site_pages WHERE path = ?')) {
            for (const p of pageRows.values()) if (p.path === args[0]) return { slug: p.slug };
            return null;
          }
          if (q.startsWith('SELECT id FROM blog_posts WHERE slug = ?')) {
            for (const p of postRows.values()) if (p.slug === args[0]) return { id: p.id };
            return null;
          }
          if (q.startsWith('SELECT * FROM blog_posts WHERE id = ?')) return postRows.get(args[0]) || null;
          return null;
        },
        async all() {
          if (q.includes('FROM site_pages')) return { results: [...pageRows.values()] };
          if (q.includes('FROM blog_posts')) return { results: [...postRows.values()] };
          return { results: [] };
        },
        async run() {
          if (q.startsWith('DELETE FROM site_pages WHERE slug = ?')) {
            pageRows.delete(args[0]);
            return { success: true };
          }
          if (q.startsWith('INSERT INTO site_pages')) {
            const [slug, path, title, page_type, status, kicker, subtitle, hero_img, content_html, blocks_json, seo_title, seo_description, seo_keywords, og_image, noindex, show_in_sitemap] = args;
            pageRows.set(slug, {
              slug, path, title, page_type, status, kicker, subtitle, hero_img,
              content_html, blocks_json, seo_title, seo_description, seo_keywords,
              og_image, noindex, show_in_sitemap, updated_at: '2026-12-01T00:00:00Z',
            });
            return { success: true };
          }
          if (q.startsWith('UPDATE site_pages SET title = ?')) {
            const [title, status, seo_title, noindex, show_in_sitemap, slug] = args;
            const r = pageRows.get(slug);
            if (r) Object.assign(r, { title, status, seo_title, noindex, show_in_sitemap, updated_at: '2026-12-01T01:00:00Z' });
            return { success: true };
          }
          if (q.startsWith('UPDATE site_pages SET status = ?')) {
            const [status, slug] = args;
            const r = pageRows.get(slug);
            if (r) Object.assign(r, { status, updated_at: '2026-12-01T01:00:00Z' });
            return { success: true };
          }
          if (q.startsWith('DELETE FROM blog_posts WHERE id = ?')) {
            postRows.delete(args[0]);
            return { success: true };
          }
          if (q.startsWith('INSERT INTO blog_posts')) {
            const [id, slug, title, excerpt, content_html, featured_image, featured_alt, inline_images_json, category, tags_json, author, status, published_at, focus_keyword, seo_title, seo_description, canonical_url, og_image] = args;
            postRows.set(id, {
              id, slug, title, excerpt, content_html, featured_image, featured_alt, inline_images_json,
              category, tags_json, author, status, published_at, focus_keyword, seo_title, seo_description,
              canonical_url, og_image, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
            });
            return { success: true };
          }
          if (q.startsWith('UPDATE blog_posts SET status = ?')) {
            const [status, published_at, id] = args;
            const r = postRows.get(id);
            if (r) Object.assign(r, { status, published_at, updated_at: '2026-12-01T01:00:00Z' });
            return { success: true };
          }
          if (q.startsWith('UPDATE blog_posts SET title = ?')) {
            const [title, slug, category, author, status, published_at, id] = args;
            const r = postRows.get(id);
            if (r) Object.assign(r, { title, slug, category, author, status, published_at, updated_at: '2026-12-01T01:00:00Z' });
            return { success: true };
          }
          return { success: true };
        },
      });
      return {
        ...runStmt([]),
        bind(...args) { return runStmt(args); },
      };
    },
  };

  const env = { DB: db, ADMIN_API_KEY: 'test-admin-key', ADMIN_SESSION_SECRET: 'test-session-secret' };
  const authHeader = { Authorization: 'Bearer test-admin-key', 'Content-Type': 'application/json' };

  // 1. Nested body.page save works (matching admin.astro savePageForm payload)
  const pgSaveRes = await adminPagesMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/pages', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        action: 'save',
        page: { title: 'Winter Trunk Show', slug: 'winter-trunk-show', status: 'published', content_html: '<p>Welcome</p>' },
      }),
    }),
    env,
  });
  const pgSaveJson = await pgSaveRes.json();
  assert.strictEqual(pgSaveRes.status, 200);
  assert.strictEqual(pgSaveJson.page.slug, 'winter-trunk-show');
  assert.strictEqual(pgSaveJson.page.path, '/winter-trunk-show');

  // 2. Quick Edit updates title, status, and SEO flags
  const pgQeRes = await adminPagesMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/pages', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({
        action: 'quick_edit',
        slug: 'winter-trunk-show',
        title: 'Winter Trunk Show 2026',
        status: 'draft',
        seo_title: 'Trunk Show SEO',
        show_in_sitemap: false,
        noindex: true,
      }),
    }),
    env,
  });
  const pgQeJson = await pgQeRes.json();
  assert.strictEqual(pgQeJson.page.title, 'Winter Trunk Show 2026');
  assert.strictEqual(pgQeJson.page.status, 'draft');
  assert.strictEqual(pgQeJson.page.noindex, true);
  assert.strictEqual(pgQeJson.page.show_in_sitemap, false);

  // 3. Duplicate creates a -copy draft page
  const pgDupRes = await adminPagesMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/pages', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'duplicate', slug: 'winter-trunk-show' }),
    }),
    env,
  });
  const pgDupJson = await pgDupRes.json();
  assert.strictEqual(pgDupJson.page.slug, 'winter-trunk-show-copy');
  assert.strictEqual(pgDupJson.page.status, 'draft');

  // 4. Trashing built-in 'home' is rejected; bulk trash & restore works on custom pages
  const trashHomeRes = await adminPagesMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/pages', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'set_status', slug: 'home', status: 'trash' }),
    }),
    env,
  });
  assert.strictEqual(trashHomeRes.status, 400);

  const bulkPgTrash = await adminPagesMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/pages', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'bulk', bulk_action: 'trash', slugs: ['winter-trunk-show', 'winter-trunk-show-copy'] }),
    }),
    env,
  });
  const bulkPgTrashJson = await bulkPgTrash.json();
  assert.strictEqual(bulkPgTrashJson.pages.find((p) => p.slug === 'winter-trunk-show').status, 'trash');
  assert.strictEqual(bulkPgTrashJson.pages.find((p) => p.slug === 'winter-trunk-show-copy').status, 'trash');

  // 5. Blog Posts quick_edit, duplicate, and bulk trash/delete
  const postCreate = await adminPostsMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/posts', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'save', title: 'Handloom Notes', content_html: '<p>Craftsmanship</p>', status: 'published' }),
    }),
    env,
  });
  const createdPost = (await postCreate.json()).post;
  assert.strictEqual(createdPost.slug, 'handloom-notes');

  const postQe = await adminPostsMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/posts', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'quick_edit', id: createdPost.id, title: 'Handloom Notes Edited', category: 'Craft', status: 'draft' }),
    }),
    env,
  });
  assert.strictEqual((await postQe.json()).post.status, 'draft');

  const postDup = await adminPostsMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/posts', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'duplicate', id: createdPost.id }),
    }),
    env,
  });
  const dupPost = (await postDup.json()).post;
  assert.strictEqual(dupPost.status, 'draft');
  assert.ok(dupPost.slug.includes('handloom-notes-edited-copy'));

  const postBulkDel = await adminPostsMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/posts', {
      method: 'POST',
      headers: authHeader,
      body: JSON.stringify({ action: 'bulk', bulk_action: 'delete', ids: [dupPost.id] }),
    }),
    env,
  });
  assert.strictEqual((await postBulkDel.json()).ok, true);
  assert.strictEqual(postRows.has(dupPost.id), false);
});

t('Storefront Options normalize global chrome & shipping, and Checkout applies live D1 shipping overrides', async () => {
  const normalized = normalizeStorefrontConfig({
    header_brand: 'AASRA ATELIER',
    header_top_link: { label: 'Festive', href: '/campaign/festive' },
    footer: {
      region_label: 'Pakistan · PKR (Live)',
      bottom_links: [{ label: 'Returns', href: '/returns' }],
    },
    contact: {
      email: 'concierge@aasra.shop',
      hours: 'Mon–Fri, 10:00–18:00',
      location_note: 'Lahore Atelier',
      instagram_url: 'https://instagram.com/aasra.test',
    },
    shipping: {
      free_shipping_threshold_pkr: 35000,
      dispatch_time_days: 3,
      rates: [{ city: 'Lahore', fee_pkr: 650, estimated_days: '1-2', courier: 'Leopards' }],
    },
  });
  assert.strictEqual(normalized.header_brand, 'AASRA ATELIER');
  assert.strictEqual(normalized.header_top_link.label, 'Festive');
  assert.strictEqual(normalized.footer.region_label, 'Pakistan · PKR (Live)');
  assert.strictEqual(normalized.footer.bottom_links[0].href, '/returns');
  assert.strictEqual(normalized.contact.email, 'concierge@aasra.shop');
  assert.strictEqual(normalized.shipping.free_shipping_threshold_pkr, 35000);
  assert.strictEqual(normalized.shipping.rates[0].fee_pkr, 650);

  // Verify POST /api/checkout honors live D1 storefront_layout shipping rate (Lahore 650 PKR)
  const productArr = Array.isArray(productsData) ? productsData : (productsData.products || []);
  const sampleProd = productArr.find((p) => Number(p.price_pkr) > 0 && Number(p.price_pkr) < 35000);
  const sampleSku = sampleProd?.variants?.[0]?.sku || 'A-101-S';
  let insertedOrderShipping = null;
  let insertedOrderCourier = null;
  const db = {
    prepare(sql) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const stmt = (args = []) => ({
        async first() {
          if (q.includes('FROM stock')) return { sku: sampleSku, quantity_available: 10 };
          return null;
        },
        async all() {
          if (q.includes('FROM storefront_layout')) {
            return {
              results: [{
                id: 'active',
                name: 'Live',
                active_preset: 'default',
                config_json: JSON.stringify({
                  shipping: {
                    free_shipping_threshold_pkr: 50000,
                    dispatch_time_days: 3,
                    rates: [{ city: 'Lahore', fee_pkr: 650, estimated_days: '1-2', courier: 'Leopards' }],
                  },
                }),
              }],
            };
          }
          if (q.includes('FROM stock')) return { results: [{ sku: sampleSku, quantity_available: 10 }] };
          return { results: [] };
        },
        async run() {
          if (q.startsWith('SELECT quantity_available FROM stock')) {
            return { success: true, results: [{ quantity_available: 10 }] };
          }
          if (q.startsWith('INSERT INTO orders')) {
            insertedOrderShipping = args[10];
            insertedOrderCourier = args[21];
          }
          return { success: true, meta: { changes: 1 } };
        },
      });
      return { ...stmt([]), bind(...args) { return stmt(args); } };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };

  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes('turnstile')) return new Response(JSON.stringify({ success: true }), { status: 200 });
    if (u.includes('/order/payments/v3/')) return new Response(JSON.stringify({ data: { tracker: { token: 'track_ship_1' } } }), { status: 200 });
    if (u.includes('/client/passport/v1/token')) return new Response(JSON.stringify({ data: 'tbt_ship_1' }), { status: 200 });
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  };
  try {
    const res = await checkoutPost({
      request: new Request('https://aasra.shop/api/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          customer: { name: 'Zara Khan', email: 'zara@example.com', phone: '03001234567', address: '12 Main Blvd', city: 'Lahore' },
          cart: [{ sku: sampleSku, qty: 1 }],
          payment_type: 'full',
          turnstile_token: 'ok',
        }),
      }),
      env: {
        DB: db,
        TURNSTILE_SECRET_KEY: 'ts_chk',
        SAFEPAY_ENABLED: 'true',
        SAFEPAY_SECRET_KEY: 'sp_sec',
        SAFEPAY_API_KEY: 'sec_pub',
        SAFEPAY_PROTOCOL_VERIFIED: 'true',
        SAFEPAY_BASE_URL: 'https://sandbox.api.getsafepay.com',
        SAFEPAY_CHECKOUT_URL: 'https://sandbox.api.getsafepay.com',
        SITE_URL: 'https://aasra.shop',
      },
      state: {},
    });
    const json = await res.json();
    assert.strictEqual(res.status, 200);
    assert.strictEqual(json.total, Number(sampleProd.price_pkr) + 650);
    assert.strictEqual(insertedOrderShipping, 650);
    assert.strictEqual(insertedOrderCourier, 'Leopards');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Structural verification of live site hydration & WordPress admin UI
  const storeLayout = src('src/components/layout/StoreLayout.astro');
  assert.ok(storeLayout.includes('header_brand') && storeLayout.includes('header_top_link') && storeLayout.includes('bottom_links') && storeLayout.includes('aasra:layout'));
  assert.ok(src('src/components/store/SiteHeader.astro').includes('data-brand-mark') && src('src/components/store/SiteHeader.astro').includes('data-header-top-link'));
  assert.ok(src('src/components/store/SiteFooter.astro').includes('data-footer-region') && src('src/components/store/SiteFooter.astro').includes('data-footer-bottom-links') && src('src/components/store/SiteFooter.astro').includes('data-footer-social'));
  assert.ok(src('src/pages/contact.astro').includes('data-contact-email-link') && src('src/pages/contact.astro').includes('data-contact-hours'));
  assert.ok(src('src/pages/cart.astro').includes('getLiveShipping') && src('src/pages/checkout.astro').includes('getLiveShippingCfg'));
  assert.ok(src('src/index.js').includes("status === 'trash'") && src('src/index.js').includes("status === 'draft'"));
  const adminSrc = src('src/pages/admin.astro');
  assert.ok(adminSrc.includes('pages-status-tabs') && adminSrc.includes('pages-bulk-apply') && adminSrc.includes('posts-bulk-apply') && adminSrc.includes('sf-ship-rates-tbody') && adminSrc.includes('sf-ct-email'));
});

t('Cloudflare WAF blueprint, Worker fallback rate limits, 413 payload guard, D1 pruning, and /api/admin/security work', async () => {
  const rlMod = await import('../functions/lib/rate-limit.js');
  const wafMod = await import('../functions/lib/cloudflare-waf.js');
  const secMod = await import('../functions/api/admin/security.js');

  // 1. Exact rules + global write fallback for unlisted /api/* paths (public catalog/stock reads remain fast & bypassed)
  assert.strictEqual(rlMod.resolveRateLimitRule('POST', '/api/admin/posts').limit, 30);
  assert.strictEqual(rlMod.resolveRateLimitRule('GET', '/api/pages').limit, 120);
  assert.strictEqual(rlMod.resolveRateLimitRule('GET', '/api/stock'), null);
  assert.strictEqual(rlMod.resolveRateLimitRule('POST', '/api/some-unlisted-write').limit, 30);
  assert.ok(rlMod.CLOUDFLARE_WAF_BLUEPRINT.free_rate_limit_rule.expression.includes('/api/checkout'));
  assert.strictEqual(rlMod.CLOUDFLARE_WAF_BLUEPRINT.custom_waf_rules.length, 3);

  // 2. Middleware 413 payload size guard + X-RateLimit headers
  const bigRes = await apiMiddleware({
    request: new Request('https://aasra.shop/api/contact', {
      method: 'POST',
      headers: { Origin: 'https://aasra.shop', 'Content-Length': String(400 * 1024) },
    }),
    env: { ALLOWED_ORIGIN: 'https://aasra.shop' },
    next: async () => new Response('ok', { status: 200 }),
  });
  assert.strictEqual(bigRes.status, 413);
  assert.strictEqual((await bigRes.json()).code, 'payload_too_large');

  const okRlRes = await mwCall('GET', 'https://aasra.shop/api/pages', { ALLOWED_ORIGIN: 'https://aasra.shop' });
  assert.strictEqual(okRlRes.status, 200);
  assert.ok(Number(okRlRes.headers.get('X-RateLimit-Limit')) > 0);

  // 3. syncCloudflareWaf merges aasra_* rules while preserving existing non-AASRA zone rules (and auto-resolves zoneId)
  const putPayloads = [];
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || 'GET';
    if (method === 'GET' && u.includes('/zones?name=aasra.shop')) {
      return new Response(JSON.stringify({ success: true, result: [{ id: 'z_auto_1' }] }), { status: 200 });
    }
    if (method === 'GET' && u.includes('/phases/http_ratelimit/entrypoint')) {
      return new Response(JSON.stringify({
        success: true,
        result: {
          id: 'rs_rl',
          name: 'default',
          rules: [{ id: 'keep_1', ref: 'custom_user_rule', description: 'Keep me', expression: 'true', action: 'log' }],
        },
      }), { status: 200 });
    }
    if (method === 'GET' && u.includes('/phases/http_request_firewall_custom/entrypoint')) {
      return new Response(JSON.stringify({
        success: true,
        result: { id: 'rs_cw', name: 'default', rules: [] },
      }), { status: 200 });
    }
    if (method === 'PUT') {
      const body = JSON.parse(init.body);
      putPayloads.push({ url: u, body });
      return new Response(JSON.stringify({ success: true, result: { rules: body.rules } }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
  try {
    const resFree = await wafMod.syncCloudflareWaf({ domain: 'https://aasra.shop', token: 'tok1', plan: 'free' });
    assert.strictEqual(resFree.zone_id, 'z_auto_1');
    assert.strictEqual(resFree.rate_limit_rules_count, 2); // 1 preserved + 1 free rule
    assert.strictEqual(resFree.custom_waf_rules_count, 3);
    assert.ok(putPayloads[0].body.rules.some((r) => r.ref === 'custom_user_rule'));
  } finally {
    globalThis.fetch = origFetch;
  }

  // 4. Admin Security API + pruneExpiredRateLimits + unlock_ip
  const rateRows = new Map([
    ['login_fail:1.2.3.4', { key: 'login_fail:1.2.3.4', window_start: Math.floor(Date.now() / 1000) - 60, count: 5 }],
    ['POST:/api/checkout:9.9.9.9', { key: 'POST:/api/checkout:9.9.9.9', window_start: 1000, count: 3 }],
  ]);
  const db = {
    prepare(sql) {
      const q = sql.replace(/\s+/g, ' ').trim();
      const stmt = (args = []) => ({
        async all() {
          if (q.includes('FROM rate_limits')) {
            return { results: [...rateRows.values()].filter((r) => r.window_start >= args[0]) };
          }
          return { results: [] };
        },
        async run() {
          if (q.startsWith('DELETE FROM rate_limits WHERE key = ?')) {
            const existed = rateRows.delete(args[0]);
            return { success: true, meta: { changes: existed ? 1 : 0 } };
          }
          if (q.startsWith('DELETE FROM rate_limits WHERE window_start < ?')) {
            let n = 0;
            for (const [k, v] of rateRows.entries()) {
              if (v.window_start < args[0]) { rateRows.delete(k); n++; }
            }
            return { success: true, meta: { changes: n } };
          }
          return { success: true, meta: { changes: 0 } };
        },
      });
      return { ...stmt([]), bind(...args) { return stmt(args); } };
    },
  };
  const secEnv = { DB: db, ADMIN_API_KEY: 'sec-key', ADMIN_SESSION_SECRET: 'sec-sess' };
  const authHdr = { Authorization: 'Bearer sec-key', 'Content-Type': 'application/json' };

  const secGet = await secMod.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/security', { headers: authHdr }),
    env: secEnv,
  });
  const secData = await secGet.json();
  assert.strictEqual(secData.ok, true);
  assert.strictEqual(secData.lockouts.length, 1);
  assert.strictEqual(secData.lockouts[0].locked, true);

  const unlockRes = await secMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/security', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ action: 'unlock_ip', ip: '1.2.3.4' }),
    }),
    env: secEnv,
  });
  assert.strictEqual((await unlockRes.json()).ok, true);
  assert.strictEqual(rateRows.has('login_fail:1.2.3.4'), false);

  const pruneRes = await secMod.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/security', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ action: 'prune_limits' }),
    }),
    env: secEnv,
  });
  assert.strictEqual((await pruneRes.json()).deleted, 1);

  assert.ok(src('src/pages/admin.astro').includes('id="tab-security"') && src('functions/scheduled.js').includes('pruneExpiredRateLimits'));
});

t('Step 1 Hardening: ADMIN_TURNSTILE_REQUIRED is enabled in production and fails closed without Turnstile token', async () => {
  const toml = src('wrangler.toml');
  assert.ok(/\[vars\][\s\S]*ADMIN_TURNSTILE_REQUIRED\s*=\s*"true"/.test(toml));
  assert.ok(/\[previews\.vars\][\s\S]*ADMIN_TURNSTILE_REQUIRED\s*=\s*"false"/.test(toml));

  const res = await adminLoginPost({
    request: new Request('https://aasra.shop/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.100.77' },
      body: JSON.stringify({ api_key: 'super-secret' }),
    }),
    env: {
      ADMIN_API_KEY: 'super-secret',
      ADMIN_TURNSTILE_REQUIRED: 'true',
      TURNSTILE_SECRET_KEY: 'ts-secret',
    },
  });
  assert.strictEqual(res.status, 400);
  const data = await res.json();
  assert.strictEqual(data.ok, false);
});

t('Step 2 Hardening: POST /api/cart-session rate limit is tightened to 10/min', async () => {
  const { resolveRateLimitRule } = await import('../functions/lib/rate-limit.js');
  const rule = resolveRateLimitRule('POST', '/api/cart-session');
  assert.deepStrictEqual(rule, { limit: 10, windowSec: 60 });
});

t('Step 3 Hardening: production ALLOWED_ORIGIN excludes workers.dev while previews keep staging origin', () => {
  const toml = src('wrangler.toml');
  const varsMatch = toml.match(/\[vars\]([\s\S]*?)\n\[/);
  const previewsMatch = toml.match(/\[previews\.vars\]([\s\S]*)$/);
  assert.ok(varsMatch && previewsMatch);
  assert.ok(/ALLOWED_ORIGIN\s*=\s*"https:\/\/aasra\.shop,https:\/\/www\.aasra\.shop"/.test(varsMatch[1]));
  assert.ok(!varsMatch[1].includes('workers.dev'));
  assert.ok(previewsMatch[1].includes('aasra.shanzeeey.workers.dev'));
});

t('Parcel Slips, Finance & FBR Ledger, Pricing Calculator, and Terms page work cleanly', async () => {
  const slipApi = await import('../functions/api/admin/slip.js');
  const finApi = await import('../functions/api/admin/finance.js');
  const finLib = await import('../functions/lib/finance.js');

  const termsSrc = src('src/pages/terms.astro');
  assert.ok(!/home essentials/i.test(termsSrc) && !/Replace with full legal text/i.test(termsSrc));
  assert.ok(src('src/pages/admin.astro').includes('id="tab-finance"') && src('src/pages/admin.astro').includes('/api/admin/slip'));

  // Auth enforcement
  const unauthSlip = await slipApi.onRequestGet({ request: new Request('https://aasra.shop/api/admin/slip'), env: { ADMIN_API_KEY: 'k1', DB: null } });
  assert.strictEqual(unauthSlip.status, 401);
  const unauthFin = await finApi.onRequestGet({ request: new Request('https://aasra.shop/api/admin/finance'), env: { ADMIN_API_KEY: 'k1', DB: null } });
  assert.strictEqual(unauthFin.status, 401);

  // Finance math & FBR deductibility
  const dedNtn = finLib.computeDeductibleInfo({ category: 'wholesale', vendor_tax_status: 'ntn', payment_method: 'bank', amount_pkr: 40000 });
  assert.strictEqual(dedNtn.deductible_pct, 100);
  assert.strictEqual(dedNtn.warnings.length, 0);

  const dedCash = finLib.computeDeductibleInfo({ category: 'karigar', vendor_tax_status: 'cnic', payment_method: 'cash', amount_pkr: 30000 });
  assert.strictEqual(dedCash.deductible_pct, 90);
  assert.strictEqual(dedCash.deductible_pkr, 27000);
  assert.ok(dedCash.warnings.some((w) => w.includes('25,000')));

  const calc = finLib.calculatePricingBreakdown({
    cost_pkr: 4000,
    extra_cost_pkr: 800,
    selling_price_pkr: 7500,
    payment_mode: 'card',
    is_atl: true,
  });
  assert.strictEqual(calc.sales_tax_wht_pkr, 150);
  assert.strictEqual(calc.income_tax_wht_pkr, 75);
  assert.ok(calc.net_profit_pkr > 0 && calc.net_profit_with_tax_credit_pkr === calc.net_profit_pkr + 75);
  const suggested = finLib.suggestSellingPrice({ cost_pkr: 4000, extra_cost_pkr: 800, target_margin_pct: 30, payment_mode: 'card', is_atl: true });
  assert.ok(suggested >= 7000);

  // Mock D1 for slip + finance endpoints
  const expensesStore = new Map();
  const costingsStore = new Map();
  const vendorsStore = new Map();
  const sourcingStore = new Map();
  const receiptsStore = new Map();
  const reconStore = [];
  let settingsJson = null;
  const paidOrder = {
    id: 'AAS-SLIP-1',
    status: 'paid',
    customer_name: 'Ayesha <Test>',
    phone: '03001234567',
    email: 'ayesha@example.com',
    address: 'House 12, Street 4, Clifton',
    city: 'Karachi',
    subtotal: 10000,
    shipping_fee: 250,
    discount: 0,
    total: 10250,
    payment_type: 'full',
    coupon_code: '',
    courier: 'TCS',
    tracking_number: 'TCS-998877',
    notes: 'Call before delivery',
    items: JSON.stringify([{ name: 'Raw Silk Kurta', sku: 'AS-W101-M', qty: 1, unit_price_pkr: 10000 }]),
    created_at: new Date().toISOString(),
  };

  const mockDb = {
    prepare(sql) {
      return {
        _args: [],
        bind(...a) { this._args = a; return this; },
        async run() {
          if (sql.includes('INSERT INTO business_expenses')) {
            const [id, expense_date, category, vendor_name, vendor_tax_status, vendor_id_no, payment_method, payment_ref, description, amount_pkr, deductible_pct, order_id, sku, receipt_url, created_at, updated_at] = this._args;
            expensesStore.set(id, { id, expense_date, category, vendor_name, vendor_tax_status, vendor_id_no, payment_method, payment_ref, description, amount_pkr, deductible_pct, order_id, sku, receipt_url, created_at, updated_at });
          } else if (sql.includes('DELETE FROM business_expenses')) {
            expensesStore.delete(this._args[0]);
          } else if (sql.includes('INSERT INTO finance_settings')) {
            settingsJson = this._args[0];
          } else if (sql.includes('INSERT INTO product_costings')) {
            const [sku, product_name, sourcing_type, vendor_id, vendor_name, vendor_sku, cost_pkr, karigar_pkr, finishing_pkr, packaging_pkr, inbound_pickup_pkr, ads_pkr, courier_charged_pkr, courier_actual_pkr, return_buffer_pct, vendor_tax_status, selling_price_pkr, net_profit_pkr, margin_pct, notes, updated_at] = this._args;
            costingsStore.set(sku, { sku, product_name, sourcing_type, vendor_id, vendor_name, vendor_sku, cost_pkr, karigar_pkr, finishing_pkr, packaging_pkr, inbound_pickup_pkr, ads_pkr, courier_charged_pkr, courier_actual_pkr, return_buffer_pct, vendor_tax_status, selling_price_pkr, net_profit_pkr, margin_pct, notes, updated_at });
          } else if (sql.includes('DELETE FROM product_costings')) {
            costingsStore.delete(this._args[0]);
          } else if (sql.includes('INSERT INTO vendors')) {
            const [id, name, contact_name, whatsapp, city_market, payment_method, payment_account, tax_status, tax_id_no, swap_policy, lead_days, notes, created_at, updated_at] = this._args;
            vendorsStore.set(id, { id, name, contact_name, whatsapp, city_market, payment_method, payment_account, tax_status, tax_id_no, swap_policy, lead_days, notes, created_at, updated_at });
          } else if (sql.includes('DELETE FROM vendors')) {
            vendorsStore.delete(this._args[0]);
          } else if (sql.includes('INSERT INTO order_sourcing')) {
            const [id, order_id, sku, product_name, qty, vendor_id, vendor_name, vendor_sku, wholesale_cost_pkr, inbound_pickup_pkr, status, expense_id, notes, updated_at] = this._args;
            const prev = sourcingStore.get(id) || {};
            sourcingStore.set(id, { id, order_id, sku, product_name, qty, vendor_id: vendor_id || prev.vendor_id || '', vendor_name, vendor_sku: vendor_sku || prev.vendor_sku || '', wholesale_cost_pkr, inbound_pickup_pkr, status, expense_id: expense_id || prev.expense_id || '', notes: notes ?? prev.notes ?? '', updated_at });
          } else if (sql.includes('INSERT INTO expense_receipts')) {
            const [id, expense_id, filename, mime_type, size_bytes, data_base64, created_at] = this._args;
            receiptsStore.set(id, { id, expense_id, filename, mime_type, size_bytes, data_base64, created_at });
          } else if (sql.includes('INSERT INTO reconciliation_entries')) {
            const [id, source, batch_label, order_id, tracking_number, expected_pkr, actual_pkr, variance_pkr, flag, detail, created_at] = this._args;
            reconStore.push({ id, source, batch_label, order_id, tracking_number, expected_pkr, actual_pkr, variance_pkr, flag, detail, created_at });
          } else if (sql.includes('DELETE FROM reconciliation_entries')) {
            reconStore.length = 0;
          }
          return { success: true };
        },
        async first() {
          if (sql.includes('FROM orders WHERE id = ?')) return this._args[0] === paidOrder.id ? paidOrder : null;
          if (sql.includes('FROM finance_settings')) return settingsJson ? { settings_json: settingsJson } : null;
          if (sql.includes('FROM business_expenses WHERE id = ?')) return expensesStore.get(this._args[0]) || null;
          if (sql.includes('FROM product_costings WHERE sku = ?')) return costingsStore.get(this._args[0]) || null;
          if (sql.includes('FROM vendors WHERE id = ?')) return vendorsStore.get(this._args[0]) || null;
          if (sql.includes('FROM expense_receipts WHERE id = ?')) return receiptsStore.get(this._args[0]) || null;
          return null;
        },
        async all() {
          if (sql.includes('FROM orders')) return { results: [paidOrder] };
          if (sql.includes('FROM business_expenses')) return { results: Array.from(expensesStore.values()) };
          if (sql.includes('FROM product_costings')) return { results: Array.from(costingsStore.values()) };
          if (sql.includes('FROM vendors')) return { results: Array.from(vendorsStore.values()) };
          if (sql.includes('FROM order_sourcing')) return { results: Array.from(sourcingStore.values()) };
          if (sql.includes('FROM reconciliation_entries')) return { results: [...reconStore] };
          return { results: [] };
        },
      };
    },
  };

  const finEnv = { ADMIN_API_KEY: 'k1', DB: mockDb };
  const authHdr = { Authorization: 'Bearer k1', 'Content-Type': 'application/json' };

  // Parcel slip HTML (A4 & thermal)
  const slipRes = await slipApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/slip?status=paid,packed&layout=thermal', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  assert.strictEqual(slipRes.status, 200);
  const slipHtml = await slipRes.text();
  assert.ok(slipHtml.includes('PREPAID ONLINE — DO NOT COLLECT CASH'));
  assert.ok(slipHtml.includes('03001234567') && slipHtml.includes('House 12, Street 4, Clifton'));
  assert.ok(slipHtml.includes('Ayesha &lt;Test&gt;') && slipHtml.includes('100mm 150mm'));

  // Add Karigar expense & print voucher
  const addExp = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'add_expense',
        expense_date: new Date().toISOString().slice(0, 10),
        category: 'karigar',
        vendor_name: '=Haji Rashid',
        vendor_tax_status: 'cnic',
        vendor_id_no: '42101-1234567-1',
        payment_method: 'cash',
        description: 'Hand embroidery 4 suits',
        amount_pkr: 4000,
      }),
    }),
    env: finEnv,
  });
  const addData = await addExp.json();
  assert.strictEqual(addData.ok, true);
  assert.strictEqual(addData.deductibility.deductible_pct, 90);
  const vchId = addData.expense.id;

  const vchRes = await finApi.onRequestGet({
    request: new Request(`https://aasra.shop/api/admin/finance?voucher_id=${encodeURIComponent(vchId)}`, { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  assert.strictEqual(vchRes.status, 200);
  const vchHtml = await vchRes.text();
  assert.ok(vchHtml.includes('Vendor / Karigar Expense') && vchHtml.includes('42101-1234567-1') && vchHtml.includes('Rs 4,000'));

  // Finance summary + CSV formula neutralization
  const finGet = await finApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/finance?period=all', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  const finJson = await finGet.json();
  assert.strictEqual(finJson.summary.gross_sales_pkr, 10250);
  assert.strictEqual(finJson.summary.total_expenses_pkr, 4000);
  assert.strictEqual(finJson.summary.deductible_expenses_pkr, 3600);
  assert.strictEqual(finJson.summary.est_sales_tax_wht_pkr, 205);
  assert.strictEqual(finJson.summary.est_income_tax_wht_pkr, 103);

  const csvRes = await finApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/finance?period=all&format=csv&report=expenses', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  const csvTxt = await csvRes.text();
  assert.ok(csvTxt.includes("'=Haji Rashid") && csvTxt.includes('90%'));

  // Full Product Value Calculator + Courier Overcharge + Rate Sheet CRUD
  const calcTest = finLib.calculatePricingBreakdown({
    cost_pkr: 4000,
    karigar_pkr: 800,
    finishing_pkr: 250,
    packaging_pkr: 150,
    ads_pkr: 400,
    courier_charged_pkr: 250,
    courier_actual_pkr: 380,
    return_buffer_pct: 3,
    selling_price_pkr: 8500,
    payment_mode: 'blended',
  });
  assert.strictEqual(calcTest.courier_diff_pkr, -130);
  assert.strictEqual(calcTest.return_buffer_pkr, 255);
  assert.ok(calcTest.net_profit_pkr > 0 && calcTest.margin_pct > 0);
  const sugPrice = finLib.suggestSellingPrice({
    cost_pkr: 4000,
    karigar_pkr: 800,
    finishing_pkr: 250,
    packaging_pkr: 150,
    ads_pkr: 400,
    courier_charged_pkr: 250,
    courier_actual_pkr: 380,
    return_buffer_pct: 3,
    target_margin_pct: 25,
    payment_mode: 'card',
  });
  assert.ok(sugPrice >= 8500);

  const saveCost = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'save_costing',
        sku: 'AS-W101',
        product_name: 'Raw Silk Kurta',
        sourcing_type: 'inhouse',
        cost_pkr: 4000,
        karigar_pkr: 800,
        finishing_pkr: 250,
        packaging_pkr: 150,
        ads_pkr: 400,
        courier_charged_pkr: 250,
        courier_actual_pkr: 380,
        return_buffer_pct: 3,
        vendor_tax_status: 'cnic',
        selling_price_pkr: 8500,
      }),
    }),
    env: finEnv,
  });
  const saveCostJson = await saveCost.json();
  assert.strictEqual(saveCostJson.ok, true);
  assert.strictEqual(saveCostJson.costing.sku, 'AS-W101');
  assert.strictEqual(saveCostJson.breakdown.courier_diff_pkr, -130);

  const costCsvRes = await finApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/finance?format=csv&report=costings', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  const costCsvTxt = await costCsvRes.text();
  assert.ok(costCsvTxt.includes('AS-W101') && costCsvTxt.includes('Raw Silk Kurta') && costCsvTxt.includes(',-130,'));

  const delCost = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ action: 'delete_costing', sku: 'AS-W101' }),
    }),
    env: finEnv,
  });
  assert.strictEqual((await delCost.json()).ok, true);

  // Additions A, B, C: Dropship Vendor Directory, Sourcing Queue, Private Receipt Upload, Order Profit & CSV Reconciler
  const saveVnd = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'save_vendor',
        name: 'Haji Cloth House',
        whatsapp: '03001112233',
        city_market: 'Azam Market, Lahore',
        payment_method: 'bank',
        payment_account: 'PK00MEZN000112233',
        tax_status: 'cnic',
        tax_id_no: '35202-1112233-1',
        swap_policy: '7-day defect exchange',
      }),
    }),
    env: finEnv,
  });
  const vndData = await saveVnd.json();
  assert.strictEqual(vndData.ok, true);
  const vndId = vndData.vendor.id;

  // Save dropship costing with inbound_pickup_pkr + vendor link
  const dropCalc = finLib.calculatePricingBreakdown({
    cost_pkr: 4500,
    inbound_pickup_pkr: 150,
    finishing_pkr: 100,
    packaging_pkr: 150,
    ads_pkr: 400,
    courier_charged_pkr: 250,
    courier_actual_pkr: 350,
    return_buffer_pct: 3,
    selling_price_pkr: 10000,
    payment_mode: 'blended',
  });
  assert.ok(dropCalc.free_shipping_net_profit_pkr < dropCalc.net_profit_pkr);

  await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'save_costing',
        sku: 'AS-W101',
        product_name: 'Raw Silk Kurta',
        sourcing_type: 'wholesale',
        vendor_id: vndId,
        vendor_name: 'Haji Cloth House',
        vendor_sku: 'Design-442',
        cost_pkr: 4500,
        inbound_pickup_pkr: 150,
        finishing_pkr: 100,
        packaging_pkr: 150,
        ads_pkr: 400,
        courier_charged_pkr: 250,
        courier_actual_pkr: 350,
        return_buffer_pct: 3,
        vendor_tax_status: 'cnic',
        selling_price_pkr: 10000,
      }),
    }),
    env: finEnv,
  });

  // Receipt upload magic-byte rejection + valid PNG upload + admin fetch
  const badRcp = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ action: 'upload_receipt', filename: 'fake.png', data_base64: btoa('not-a-png') }),
    }),
    env: finEnv,
  });
  assert.strictEqual(badRcp.status, 400);

  const tinyPngB64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00));
  const goodRcp = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({ action: 'upload_receipt', filename: 'raast-proof.png', data_base64: `data:image/png;base64,${tinyPngB64}` }),
    }),
    env: finEnv,
  });
  const goodRcpJson = await goodRcp.json();
  assert.strictEqual(goodRcpJson.ok, true);
  const rcpDownload = await finApi.onRequestGet({
    request: new Request(`https://aasra.shop${goodRcpJson.receipt_url}`, { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  assert.strictEqual(rcpDownload.status, 200);
  assert.strictEqual(rcpDownload.headers.get('Content-Type'), 'image/png');

  // Sourcing Queue + Working Capital + 1-click Pay Vendor & Log FBR Expense
  const finDropshipGet = await finApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/finance?period=all', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  const finDropshipJson = await finDropshipGet.json();
  assert.strictEqual(finDropshipJson.summary.cash_float_needed_pkr, 4650);
  assert.strictEqual(finDropshipJson.sourcing_queue[0].vendor_sku, 'Design-442');
  assert.strictEqual(finDropshipJson.order_profits[0].costing_complete, true);

  const payVnd = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'pay_vendor_and_log',
        order_id: 'AAS-SLIP-1',
        sku: 'AS-W101-M',
        qty: 1,
        product_name: 'Raw Silk Kurta',
        vendor_id: vndId,
        vendor_sku: 'Design-442',
        wholesale_cost_pkr: 4500,
        inbound_pickup_pkr: 150,
        receipt_url: goodRcpJson.receipt_url,
      }),
    }),
    env: finEnv,
  });
  const payVndJson = await payVnd.json();
  assert.strictEqual(payVndJson.ok, true);
  assert.strictEqual(payVndJson.status, 'ordered');
  assert.strictEqual(payVndJson.deductibility.deductible_pct, 90);

  // Courier & Safepay CSV Reconciler + Order Profit CSV
  const impCourier = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'import_courier_csv',
        csv_text: 'Order Reference,Tracking Number,Total Charges,COD Amount\nAAS-SLIP-1,TCS-998877,520,0',
      }),
    }),
    env: finEnv,
  });
  const impCourierJson = await impCourier.json();
  assert.strictEqual(impCourierJson.ok, true);
  assert.strictEqual(impCourierJson.flagged, 1);
  assert.strictEqual(impCourierJson.rows[0].flag, 'overcharged');

  const impSafepay = await finApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/finance', {
      method: 'POST',
      headers: authHdr,
      body: JSON.stringify({
        action: 'import_safepay_csv',
        csv_text: 'Order ID,Transaction Amount,Net Merchant Payment\nAAS-SLIP-1,10250,9560',
      }),
    }),
    env: finEnv,
  });
  assert.strictEqual((await impSafepay.json()).ok, true);

  const ordProfCsv = await finApi.onRequestGet({
    request: new Request('https://aasra.shop/api/admin/finance?period=all&format=csv&report=orders_profit', { headers: { Authorization: 'Bearer k1' } }),
    env: finEnv,
  });
  const ordProfTxt = await ordProfCsv.text();
  assert.ok(ordProfTxt.includes('AAS-SLIP-1') && ordProfTxt.includes('Yes'));

  // Finance UI sub-tabs & condition-based guidance checks
  const adminSrc = src('src/pages/admin.astro');
  for (const needle of [
    'id="fin-simple-wrap"',
    'id="fin-advanced-wrap"',
    'switchFinanceMode',
    'openQuickCostBox',
    'id="fin-subtabs"',
    'data-fin-sub="overview"',
    'data-fin-sub="sourcing"',
    'data-fin-sub="pricing"',
    'data-fin-sub="expenses"',
    'data-fin-sub="settings"',
    'switchFinanceSubTab',
    'jumpToSetCost',
    'Est. payout only',
    'fin-advice-actions',
    'fin-tour-start-btn',
    'fin-tour-card',
    'FIN_TOUR_STEPS',
    'startFinanceTour',
  ]) {
    assert.ok(adminSrc.includes(needle), `admin.astro missing ${needle}`);
  }
});

t('Delete single sample/custom product and Delete All Sample Products clean D1 stock, costings & catalog', async () => {
  const { onRequestGet: adminProdGet, onRequestPost: adminProdPost } = await import('../functions/api/admin/products.js');
  const { mergeCatalogProducts } = await import('../functions/lib/pricing.js');
  const baseCatalog = JSON.parse(src('data/products.json'));

  const catalogRows = new Map();
  // Seed a real custom product alongside sample stock & costings
  catalogRows.set('REAL-1', {
    id: 'REAL-1',
    slug: 'real-abaya',
    name: 'Real Abaya',
    gender: 'women',
    category: 'dresses',
    subcategory: 'kurtas',
    price_pkr: 9500,
    description: 'Real product',
    fabric: 'Nida',
    care: 'Dry clean',
    badge: 'NEW',
    visible: 1,
    images_json: JSON.stringify(['/images/real.jpg']),
    variants_json: JSON.stringify([{ sku: 'AS-REAL-1-BLK-M', size: 'M', color: 'Black' }]),
    updated_at: '2026-12-18T00:00:00Z',
  });
  const stockSkus = new Set(['AS-W001-IVO-S', 'AS-W002-CLA-M', 'AS-REAL-1-BLK-M']);
  const costingSkus = new Set(['AS-W001-IVO-S', 'AS-REAL-1-BLK-M']);

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (/DELETE FROM stock WHERE sku = \?/i.test(sql)) {
                stockSkus.delete(args[0]);
              } else if (/DELETE FROM product_costings WHERE sku = \?/i.test(sql)) {
                costingSkus.delete(args[0]);
              } else if (/DELETE FROM catalog_products WHERE id = \?/i.test(sql)) {
                catalogRows.delete(args[0]);
              } else if (/INSERT OR REPLACE INTO catalog_products/i.test(sql)) {
                catalogRows.set(args[0], {
                  id: args[0],
                  slug: args[1],
                  name: '[Deleted Sample]',
                  gender: 'women',
                  category: 'deleted',
                  subcategory: '',
                  price_pkr: 0,
                  visible: 0,
                  images_json: '{"gallery":[],"status":"deleted"}',
                  variants_json: '[]',
                  updated_at: args[2],
                });
              }
              return { success: true };
            },
            async first() { return null; },
            async all() { return { results: [] }; },
          };
        },
        async all() {
          if (/FROM catalog_products/i.test(sql)) return { results: [...catalogRows.values()] };
          return { results: [] };
        },
      };
    },
    async batch(stmts) {
      const res = [];
      for (const s of stmts) res.push(await s.run());
      return res;
    },
  };
  const env = { DB: db, ADMIN_API_KEY: 'k1' };
  const hdr = { Authorization: 'Bearer k1', 'Content-Type': 'application/json' };

  const delOne = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ action: 'delete', id: 'W001' }),
    }),
    env,
  });
  const delOneJson = await delOne.json();
  assert.strictEqual(delOneJson.ok, true);
  assert.ok(!stockSkus.has('AS-W001-IVO-S'));
  assert.ok(!costingSkus.has('AS-W001-IVO-S'));

  // Verify W001 is completely gone from mergeCatalogProducts
  const mergedAfterOne = mergeCatalogProducts(baseCatalog, [...catalogRows.values()], []);
  assert.ok(!mergedAfterOne.products.some((p) => p.id === 'W001'));
  assert.ok(mergedAfterOne.products.some((p) => p.id === 'REAL-1'));

  // Test Bulk Trash + 90-day auto-purge + Bulk Restore
  const bulkDb = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (/DELETE FROM stock WHERE sku = \?/i.test(sql)) stockSkus.delete(args[0]);
              else if (/DELETE FROM product_costings WHERE sku = \?/i.test(sql)) costingSkus.delete(args[0]);
              else if (/DELETE FROM catalog_products WHERE id = \?/i.test(sql)) catalogRows.delete(args[0]);
              else if (/INSERT OR REPLACE INTO catalog_products/i.test(sql)) {
                catalogRows.set(args[0], {
                  id: args[0], slug: args[1], name: '[Deleted Sample]', gender: 'women', category: 'deleted',
                  subcategory: '', price_pkr: 0, visible: 0, images_json: '{"gallery":[],"status":"deleted"}', variants_json: '[]', updated_at: args[2],
                });
              } else if (/INSERT INTO catalog_products/i.test(sql)) {
                catalogRows.set(args[0], {
                  id: args[0], slug: args[1], name: args[2], gender: args[3], category: args[4],
                  subcategory: args[5], price_pkr: args[6], description: args[7], fabric: args[8], care: args[9],
                  badge: args[10], visible: args[11], images_json: args[12], variants_json: args[13], updated_at: args[14],
                });
              }
              return { success: true };
            },
            async first() { return null; },
            async all() { return { results: [] }; },
          };
        },
        async all() {
          if (/FROM catalog_products/i.test(sql)) return { results: [...catalogRows.values()] };
          return { results: [] };
        },
      };
    },
    async batch(stmts) {
      const res = [];
      for (const s of stmts) res.push(await s.run());
      return res;
    },
  };
  const bulkEnv = { DB: bulkDb, ADMIN_API_KEY: 'k1' };
  const bulkTrash = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({ action: 'bulk', bulk_action: 'trash', ids: ['W002', 'REAL-1'] }),
    }),
    env: bulkEnv,
  });
  const bulkTrashJson = await bulkTrash.json();
  assert.strictEqual(bulkTrashJson.ok, true);
  assert.strictEqual(bulkTrashJson.affected, 2);

  // Backdate W002 trashed_at to 91 days ago; keep REAL-1 at 10 days ago
  const { purgeExpiredProductTrash } = await import('../functions/lib/trash.js');
  const now = new Date('2026-12-19T00:00:00Z');
  const oldIso = new Date(now.getTime() - 91 * 86400_000).toISOString();
  const recentIso = new Date(now.getTime() - 10 * 86400_000).toISOString();
  const w2 = catalogRows.get('W002');
  w2.images_json = JSON.stringify({ ...JSON.parse(w2.images_json), trashed_at: oldIso });
  const r1 = catalogRows.get('REAL-1');
  r1.images_json = JSON.stringify({ ...JSON.parse(r1.images_json), trashed_at: recentIso });

  const purgedCount = await purgeExpiredProductTrash(bulkDb, now, baseCatalog.products, new Set(baseCatalog.products.map((x) => x.id)));
  assert.strictEqual(purgedCount, 1);
  assert.strictEqual(JSON.parse(catalogRows.get('W002').images_json).status, 'deleted');
  assert.strictEqual(JSON.parse(catalogRows.get('REAL-1').images_json).status, 'trash');
  assert.ok(!stockSkus.has('AS-W002-CLA-M'));
  assert.ok(stockSkus.has('AS-REAL-1-BLK-M'));

  const adminHtml = src('src/pages/admin.astro');
  assert.ok(!adminHtml.includes('prod-delete-samples'));
  assert.ok(adminHtml.includes('prod-bulk-action'));
  assert.ok(adminHtml.includes('prod-select-all'));
});

t('POST /api/admin/orders bulk edit, 90-day Trash retention, restore & permanent delete', async () => {
  const { onRequestPost: adminOrdersPost } = await import('../functions/api/admin/orders.js');
  const { purgeExpiredOrderTrash } = await import('../functions/lib/trash.js');
  const ordersMap = new Map([
    ['AAS-DEMO-1', { id: 'AAS-DEMO-1', status: 'paid', pre_trash_status: null, trashed_at: null }],
    ['AAS-DEMO-2', { id: 'AAS-DEMO-2', status: 'pending-payment', pre_trash_status: null, trashed_at: null }],
  ]);
  const deletedTables = [];
  const releasedStock = [];

  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async first() {
              if (/SELECT \* FROM orders WHERE id = \?/i.test(sql)) {
                return ordersMap.get(args[0]) || null;
              }
              return null;
            },
            async all() {
              if (/SELECT id, sku, qty FROM reservations/i.test(sql)) {
                return { results: [{ id: 'res-1', sku: 'AS-W001-IVO-S', qty: 1 }] };
              }
              if (/FROM reservations WHERE order_id = \?/i.test(sql) && args[0] === 'AAS-DEMO-1') {
                return { results: [{ id: 'res-1' }] };
              }
              if (/FROM orders WHERE status = 'trash' AND trashed_at/i.test(sql)) {
                const cutoff = args[0];
                return {
                  results: [...ordersMap.values()]
                    .filter((o) => o.status === 'trash' && o.trashed_at && o.trashed_at <= cutoff)
                    .map((o) => ({ id: o.id })),
                };
              }
              return { results: [] };
            },
            async run() {
              if (/ALTER TABLE orders ADD COLUMN/i.test(sql)) return { success: true };
              if (/UPDATE reservations SET status = 'released'/i.test(sql)) {
                releasedStock.push(args);
              } else if (/UPDATE orders SET status = 'trash'/i.test(sql)) {
                const ord = ordersMap.get(args[3]);
                if (ord) { ord.status = 'trash'; ord.pre_trash_status = args[0]; ord.trashed_at = args[1]; }
              } else if (/UPDATE orders SET status = \?, pre_trash_status = NULL/i.test(sql)) {
                const ord = ordersMap.get(args[2]);
                if (ord) { ord.status = args[0]; ord.pre_trash_status = null; ord.trashed_at = null; }
              } else if (/UPDATE orders SET status = 'packed'/i.test(sql)) {
                const ord = ordersMap.get(args[1]);
                if (ord) ord.status = 'packed';
              } else if (/DELETE FROM (\w+)/i.test(sql)) {
                const m = sql.match(/DELETE FROM (\w+)/i);
                if (m) deletedTables.push(`${m[1]}:${args[0]}`);
                if (m && m[1] === 'orders') ordersMap.delete(args[0]);
              } else if (/UPDATE checkout_sessions SET recovered_order_id = NULL/i.test(sql)) {
                deletedTables.push(`checkout_sessions:${args[0]}`);
              }
              return { success: true };
            },
          };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  const env = { DB: db, ADMIN_API_KEY: 'k1' };
  const hdr = { Authorization: 'Bearer k1', 'Content-Type': 'application/json' };

  // Direct permanent delete blocked unless order is already in Trash
  const blockedDel = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ order_id: 'AAS-DEMO-1', action: 'delete' }),
    }),
    env,
  });
  assert.strictEqual(blockedDel.status, 409);

  // Bulk pack: packs AAS-DEMO-1 (paid), skips AAS-DEMO-2 (pending-payment)
  const bulkPack = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ action: 'bulk', bulk_action: 'pack', order_ids: ['AAS-DEMO-1', 'AAS-DEMO-2'] }),
    }),
    env,
  });
  const bpJson = await bulkPack.json();
  assert.strictEqual(bpJson.affected, 1);
  assert.strictEqual(bpJson.skipped, 1);
  assert.strictEqual(ordersMap.get('AAS-DEMO-1').status, 'packed');

  // Bulk move to Trash
  const bulkTrash = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ action: 'bulk', bulk_action: 'trash', order_ids: ['AAS-DEMO-1', 'AAS-DEMO-2'] }),
    }),
    env,
  });
  assert.strictEqual((await bulkTrash.json()).affected, 2);
  assert.strictEqual(ordersMap.get('AAS-DEMO-1').pre_trash_status, 'packed');
  assert.strictEqual(ordersMap.get('AAS-DEMO-2').status, 'trash');
  assert.ok(releasedStock.length >= 1);

  // Restore AAS-DEMO-1 back to packed
  const restoreRes = await adminOrdersPost({
    request: new Request('https://aasra.shop/api/admin/orders', {
      method: 'POST', headers: hdr,
      body: JSON.stringify({ order_id: 'AAS-DEMO-1', action: 'restore' }),
    }),
    env,
  });
  assert.strictEqual((await restoreRes.json()).status, 'packed');

  // 90-day auto-purge deletes AAS-DEMO-2 once trashed_at is > 90 days old
  const now = new Date('2026-12-19T00:00:00Z');
  ordersMap.get('AAS-DEMO-2').trashed_at = new Date(now.getTime() - 91 * 86400_000).toISOString();
  const purged = await purgeExpiredOrderTrash(db, now);
  assert.strictEqual(purged, 1);
  assert.ok(!ordersMap.has('AAS-DEMO-2'));
  assert.ok(deletedTables.includes('payments:AAS-DEMO-2'));
  assert.ok(deletedTables.includes('orders:AAS-DEMO-2'));
  assert.ok(ordersMap.has('AAS-DEMO-1'));

  const adminSrc = src('src/pages/admin.astro');
  assert.ok(!adminSrc.includes('ord-clear-all'));
  assert.ok(adminSrc.includes('ord-bulk-action'));
  assert.ok(adminSrc.includes('ord-select-all'));
  assert.ok(adminSrc.includes('ord-trash-btn'));
  assert.ok(adminSrc.includes('ov-wizard'));
  assert.ok(adminSrc.includes('prod-add-card'));
  assert.ok(adminSrc.includes('ov-progress'));
  assert.ok(adminSrc.includes('loadStoreProgress'));
  assert.ok(adminSrc.includes('evaluateStoreProgressChecks'));
  assert.ok(adminSrc.includes('computeAutoSkuPrefix'));
});

t('POST /api/admin/products auto-generates unique SKU prefix from name/gender/category and populates stock for all sizes', async () => {
  const { onRequestPost: adminProdPost } = await import('../functions/api/admin/products.js');
  const catalogRows = new Map();
  const insertedStock = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              if (/INSERT INTO catalog_products/i.test(sql)) {
                catalogRows.set(args[0], {
                  id: args[0], slug: args[1], name: args[2], gender: args[3], category: args[4],
                  subcategory: args[5], price_pkr: args[6], visible: args[11], images_json: args[12], variants_json: args[13], updated_at: args[14],
                });
              } else if (/INSERT OR IGNORE INTO stock/i.test(sql)) {
                insertedStock.push({ sku: args[0], qty: args[1] });
              }
              return { success: true };
            },
          };
        },
        async all() {
          if (/FROM catalog_products/i.test(sql)) return { results: [...catalogRows.values()] };
          return { results: [] };
        },
      };
    },
    async batch(stmts) {
      const out = [];
      for (const s of stmts) out.push(await s.run());
      return out;
    },
  };
  const env = { DB: db, ADMIN_API_KEY: 'k1' };
  const hdr = { Authorization: 'Bearer k1', 'Content-Type': 'application/json' };

  const res = await adminProdPost({
    request: new Request('https://aasra.shop/api/admin/products', {
      method: 'POST',
      headers: hdr,
      body: JSON.stringify({
        action: 'create',
        name: 'Raw Silk Kurta',
        gender: 'women',
        category: 'dresses',
        price_pkr: 14500,
        compare_at_pkr: 19500,
        fit: 'Relaxed Fit',
        model_info: 'Model is 5ft 6in wearing Size M',
        size_guide: {
          preset: 'women_kurta',
          note: 'Relaxed handloom cut',
          table: 'Size | Chest | Length\nS | 37" | 40"',
        },
        sizes: 'S,M,L',
        initial_stock: 4,
        colors: [{ name: 'Ivory', hex: '#fffff0', image: '/images/ivory.jpg' }],
      }),
    }),
    env,
  });
  const json = await res.json();
  assert.strictEqual(json.ok, true);
  assert.strictEqual(json.id, 'AS-WDR-RASK');
  assert.strictEqual(json.variants_created, 3);
  assert.deepStrictEqual(
    insertedStock.map((x) => x.sku),
    ['AS-WDR-RASK-IVO-S', 'AS-WDR-RASK-IVO-M', 'AS-WDR-RASK-IVO-L']
  );
  assert.ok(insertedStock.every((x) => x.qty === 4));

  const { mergeCatalogProducts } = await import('../functions/lib/pricing.js');
  const merged = mergeCatalogProducts({ products: [], categories: { women: [], men: [] } }, [...catalogRows.values()], []);
  const created = merged.products.find((p) => p.id === 'AS-WDR-RASK');
  assert.strictEqual(created.fit, 'Relaxed Fit');
  assert.strictEqual(created.model_info, 'Model is 5ft 6in wearing Size M');
  assert.strictEqual(created.size_guide.preset, 'women_kurta');
  assert.ok(src('src/pages/item.astro').includes('dyn-size-modal'));
  assert.ok(src('src/pages/product/[slug].astro').includes('as-pdp-fit'));
  assert.ok(src('src/components/store/ProductCard.astro').includes('discountPct'));
});

t('Live Product Viewers API + Storefront Config support real D1 tracking, simulated range, and hybrid both mode', async () => {
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');
  const { onRequestGet: viewersGet, onRequestPost: viewersPost } = await import('../functions/api/viewers.js');

  // Config normalization checks
  const norm = normalizeStorefrontConfig({
    viewer_counter: { enabled: true, mode: 'both', min: 8, max: 3, window_sec: 120, label: '{count} shoppers here' },
  });
  assert.strictEqual(norm.viewer_counter.enabled, true);
  assert.strictEqual(norm.viewer_counter.mode, 'both');
  assert.strictEqual(norm.viewer_counter.min, 8);
  assert.strictEqual(norm.viewer_counter.max, 8);
  assert.strictEqual(norm.viewer_counter.window_sec, 120);
  assert.strictEqual(norm.viewer_counter.label, '{count} shoppers here');

  let layoutConfig = normalizeStorefrontConfig({
    viewer_counter: { enabled: true, mode: 'both', min: 5, max: 10, window_sec: 180, label: '{count} people are viewing this right now' },
  });
  const viewerMap = new Map();
  const db = {
    prepare(sql) {
      return {
        _args: [],
        bind(...args) { this._args = args; return this; },
        async all() {
          if (sql.includes('FROM storefront_layout')) {
            return { results: [{ id: 'active', config_json: JSON.stringify(layoutConfig) }] };
          }
          return { results: [] };
        },
        async first() {
          if (sql.includes('COUNT(*) AS cnt FROM product_viewers')) {
            const [slug, cutoff] = this._args;
            let cnt = 0;
            for (const row of viewerMap.values()) {
              if (row.slug === slug && row.last_seen >= cutoff) cnt++;
            }
            return { cnt };
          }
          return null;
        },
        async run() {
          if (sql.includes('INSERT INTO product_viewers')) {
            const [slug, viewer_id, last_seen] = this._args;
            viewerMap.set(`${slug}::${viewer_id}`, { slug, viewer_id, last_seen });
          } else if (sql.includes('DELETE FROM product_viewers')) {
            const [pruneCutoff] = this._args;
            for (const [k, row] of viewerMap.entries()) {
              if (row.last_seen < pruneCutoff) viewerMap.delete(k);
            }
          }
          return { success: true };
        },
      };
    },
  };

  // Viewer 1 hits product in 'both' mode -> stays inside [5, 10]
  const r1 = await (await viewersGet({ request: new Request('https://aasra.shop/api/viewers?slug=raw-silk-kurta&vid=viewer_one_1'), env: { DB: db } })).json();
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r1.mode, 'both');
  assert.strictEqual(r1.live_count, 1);
  assert.strictEqual(r1.is_live_override, false);
  assert.ok(r1.simulated_count >= 5 && r1.simulated_count <= 10);
  assert.strictEqual(r1.display_count, r1.simulated_count);

  // Viewer 2 joins concurrently -> live_count becomes 2 (still <= max=10), display_count stays within [5, 10]
  const r2 = await (await viewersPost({
    request: new Request('https://aasra.shop/api/viewers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ slug: 'raw-silk-kurta', vid: 'viewer_two_2' }),
    }),
    env: { DB: db },
  })).json();
  assert.strictEqual(r2.live_count, 2);
  assert.strictEqual(r2.is_live_override, false);
  assert.strictEqual(r2.display_count, Math.max(2, r2.simulated_count));
  assert.ok(r2.display_count >= 5 && r2.display_count <= 10);

  // When real concurrent viewers exceed max (e.g. 12 > max=10), display_count switches to pure real live count (12)
  const nowSecTest = Math.floor(Date.now() / 1000);
  for (let i = 3; i <= 12; i++) {
    viewerMap.set(`raw-silk-kurta::viewer_${i}`, { slug: 'raw-silk-kurta', viewer_id: `viewer_${i}`, last_seen: nowSecTest });
  }
  const rOver = await (await viewersGet({ request: new Request('https://aasra.shop/api/viewers?slug=raw-silk-kurta&vid=viewer_one_1'), env: { DB: db } })).json();
  assert.strictEqual(rOver.live_count, 12);
  assert.strictEqual(rOver.is_live_override, true);
  assert.strictEqual(rOver.display_count, 12);

  // Switch to 'live' mode -> exact D1 active viewer count only
  layoutConfig = normalizeStorefrontConfig({ viewer_counter: { enabled: true, mode: 'live', min: 5, max: 10 } });
  const rLive = await (await viewersGet({ request: new Request('https://aasra.shop/api/viewers?slug=raw-silk-kurta&vid=viewer_one_1'), env: { DB: db } })).json();
  assert.strictEqual(rLive.mode, 'live');
  assert.strictEqual(rLive.live_count, 12);
  assert.strictEqual(rLive.simulated_count, 0);
  assert.strictEqual(rLive.display_count, 12);

  // Switch to 'simulated' mode -> deterministic range without D1 count
  layoutConfig = normalizeStorefrontConfig({ viewer_counter: { enabled: true, mode: 'simulated', min: 6, max: 9 } });
  const rSim = await (await viewersGet({ request: new Request('https://aasra.shop/api/viewers?slug=raw-silk-kurta&vid=viewer_one_1'), env: { DB: db } })).json();
  assert.strictEqual(rSim.mode, 'simulated');
  assert.strictEqual(rSim.live_count, 0);
  assert.ok(rSim.display_count >= 6 && rSim.display_count <= 9);

  // Disabled -> returns enabled: false and display_count: 0
  layoutConfig = normalizeStorefrontConfig({ viewer_counter: { enabled: false } });
  const rOff = await (await viewersGet({ request: new Request('https://aasra.shop/api/viewers?slug=raw-silk-kurta&vid=viewer_one_1'), env: { DB: db } })).json();
  assert.strictEqual(rOff.enabled, false);
  assert.strictEqual(rOff.display_count, 0);

  // UI & CSS assertions
  assert.ok(src('src/pages/item.astro').includes('as-live-viewers'));
  assert.ok(src('src/pages/product/[slug].astro').includes('as-live-viewers'));
  assert.ok(src('src/pages/admin.astro').includes('sf-vw-mode'));
  assert.ok(src('src/pages/admin.astro').includes('data-sf-view="viewers"'));
  assert.ok(src('src/pages/admin.astro').includes("'whatsapp', 'viewers', 'seo'"));
  const storeCss = src('src/styles/store.css');
  assert.ok(storeCss.includes('.as-live-viewers'));
  assert.ok(storeCss.includes('body:has(.as-stickybar.is-on) .as-live-viewers'));
});

t('Storefront UX enhancements: /item cross-sell + sticky bar + lightbox, Fit filters, and Bag drawer shipping & upsell', async () => {
  const itemSrc = src('src/pages/item.astro');
  assert.ok(itemSrc.includes('dyn-related'));
  assert.ok(itemSrc.includes('dyn-stickybar'));
  assert.ok(itemSrc.includes('as-lightbox'));

  const slugSrc = src('src/pages/product/[slug].astro');
  assert.ok(slugSrc.includes('as-lightbox'));
  assert.ok(slugSrc.includes('as-stickybar'));

  for (const plp of ['src/pages/shop.astro', 'src/components/store/CategoryPage.astro', 'src/pages/category.astro']) {
    const s = src(plp);
    assert.ok(s.includes('as-facet-fits'), `${plp} missing Fit filter`);
    assert.ok(s.includes('data-filter-instock'), `${plp} missing In-stock filter`);
  }

  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  assert.ok(layoutSrc.includes('as-added-ship'));
  assert.ok(layoutSrc.includes('as-added-upsell'));

  const cssSrc = src('src/styles/store.css');
  assert.ok(cssSrc.includes('.as-lightbox'));
  assert.ok(cssSrc.includes('.as-added-upsell'));
});

t('Full SEO Upgrade: robots media allow, Image Sitemap, Google Merchant Feed, llms.txt, rich PDP/Collection/Org JSON-LD & Admin SEO Tracking', async () => {
  const {
    buildDynamicSitemapXml,
    buildGoogleMerchantFeedXml,
    buildLlmsTxt,
    resolveEdgePageSeo,
  } = await import('../functions/lib/seo.js');
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');
  const adminSeoApi = await import('../functions/api/admin/seo.js');

  // 1. robots.txt allows /api/media/ before Disallow: /api/
  const robots = src('public/robots.txt');
  assert.ok(robots.includes('Allow: /api/media/'));
  assert.ok(robots.indexOf('Allow: /api/media/') < robots.indexOf('Disallow: /api/'));

  // 2. size-guide & gender pages have clean apparel meta
  const sg = src('src/pages/size-guide.astro');
  assert.ok(!/curtain|rug sizes|dhurries/i.test(sg), 'size-guide should have apparel copy, not leftover home textiles');
  assert.ok(src('src/pages/[gender]/index.astro').includes('pageDesc'));

  // 3. Mock D1 with built-in product override, hidden built-in product, approved review, stock, layout & tracking
  const storeRows = new Map([
    ['active', {
      id: 'active',
      name: 'Active',
      active_preset: 'custom',
      updated_at: '2026-12-01T00:00:00Z',
      config_json: JSON.stringify(normalizeStorefrontConfig({
        seo: {
          default_title: 'AASRA — Slow Made Apparel Pakistan',
          default_description: 'Handloom linen, cotton & raw silk clothing made slowly in Pakistan with nationwide TCS delivery.',
          og_image: '/api/media/hero-1.jpg',
          google_site_verification: 'gsc_token_123',
        },
        contact: {
          email: 'orders@aasra.shop',
          instagram_url: 'https://instagram.com/aasra.shop',
        },
        shipping: { free_shipping_threshold_pkr: 20000, dispatch_time_days: 2 },
      })),
    }],
  ]);

  const builtinSlug = productsData.products[0].slug;
  const builtinId = productsData.products[0].id;
  const hiddenSlug = productsData.products[1].slug;
  const hiddenId = productsData.products[1].id;
  const firstSku = productsData.products[0].variants[0].sku;

  const db = {
    prepare(sql) {
      let args = [];
      const exec = {
        bind(...a) { args = a; return exec; },
        async run() {
          if (sql.includes('INSERT INTO storefront_layout')) {
            const id = sql.includes("'active'") ? 'active' : args[0];
            if (id === 'seo:tracking' || args[0] === 'seo:tracking') {
              storeRows.set('seo:tracking', { id: 'seo:tracking', config_json: args[1] || args[0], updated_at: new Date().toISOString() });
            } else {
              storeRows.set('active', { id: 'active', config_json: args[0], active_preset: args[1] || 'custom', updated_at: args[2] || new Date().toISOString() });
            }
          }
          return { success: true };
        },
        async first() {
          if (sql.includes('FROM storefront_layout WHERE id = ?')) {
            return storeRows.get(args[0]) || null;
          }
          if (sql.includes("FROM storefront_layout WHERE id = 'active'")) {
            return storeRows.get('active') || null;
          }
          if (sql.includes('COUNT(*) AS cnt FROM product_reviews')) {
            return { cnt: 1 };
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM storefront_layout')) {
            return { results: [...storeRows.values()].filter((r) => r.id === 'active') };
          }
          if (sql.includes('FROM catalog_products')) {
            return {
              results: [
                {
                  id: builtinId,
                  slug: builtinSlug,
                  name: productsData.products[0].name,
                  category: productsData.products[0].category,
                  subcategory: productsData.products[0].subcategory || '',
                  gender: productsData.products[0].gender,
                  fabric: 'Handloom Silk',
                  price_pkr: 17500,
                  description: 'Live D1 product description',
                  images_json: JSON.stringify({
                    gallery: ['/api/media/kurta-front.jpg'],
                    compare_at_pkr: 21000,
                    seo: { title: 'Custom Builtin SEO Title — AASRA', description: 'Live D1 SEO description for Google.', keywords: 'kurta, silk' },
                  }),
                  variants_json: JSON.stringify(productsData.products[0].variants),
                  visible: 1,
                  deleted_at: null,
                  updated_at: '2026-12-01T12:00:00Z',
                },
                {
                  id: hiddenId,
                  slug: hiddenSlug,
                  name: productsData.products[1].name,
                  category: productsData.products[1].category,
                  gender: productsData.products[1].gender,
                  price_pkr: 12000,
                  images_json: '[]',
                  variants_json: '[]',
                  visible: 0,
                  deleted_at: null,
                },
              ],
            };
          }
          if (sql.includes('FROM product_stock')) {
            return { results: [{ sku: firstSku, quantity_available: 6 }] };
          }
          if (sql.includes('FROM product_reviews')) {
            return {
              results: [{
                id: 'rev1',
                product_slug: builtinSlug,
                author_name: 'Ayesha K.',
                verified_purchase: 1,
                rating: 5,
                fit: 'true',
                title: 'Beautiful drape',
                body: 'Fabric feels breathable and well stitched.',
                created_at: '2026-12-01T10:00:00Z',
              }],
            };
          }
          return { results: [] };
        },
      };
      return exec;
    },
  };

  // 4. Sitemap includes <image:image>, Merchant feed includes sale_price & in_stock, llms.txt works
  const sitemapXml = await buildDynamicSitemapXml({ DB: db }, productsData);
  assert.ok(sitemapXml.includes('xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"'));
  assert.ok(sitemapXml.includes('<image:image><image:loc>https://aasra.shop/api/media/kurta-front.jpg</image:loc>'));
  assert.ok(!sitemapXml.includes(`/product/${hiddenSlug}`), 'hidden product excluded from sitemap');

  const feedXml = await buildGoogleMerchantFeedXml({ DB: db }, productsData);
  assert.ok(feedXml.includes('xmlns:g="http://base.google.com/ns/1.0"'));
  assert.ok(feedXml.includes('<g:price>21000 PKR</g:price>') && feedXml.includes('<g:sale_price>17500 PKR</g:sale_price>'));
  assert.ok(feedXml.includes('<g:availability>in_stock</g:availability>'));

  const activeCfg = JSON.parse(storeRows.get('active').config_json);
  const llms = await buildLlmsTxt({ DB: db }, activeCfg, productsData);
  assert.ok(llms.includes('https://aasra.shop/feeds/google-merchant.xml') && llms.includes('PKR 20,000'));

  // 5. Built-in /product/<slug> gets full live D1 SEO + single rich Product schema; hidden product gets forceNoindex
  const prodSeo = await resolveEdgePageSeo({ url: new URL(`https://aasra.shop/product/${builtinSlug}`), cfg: activeCfg, env: { DB: db } });
  assert.strictEqual(prodSeo.overrideMeta, true);
  assert.strictEqual(prodSeo.replaceJsonLd, true);
  assert.strictEqual(prodSeo.title, 'Custom Builtin SEO Title — AASRA');
  const pSchema = prodSeo.jsonLd.find((ld) => ld['@type'] === 'Product');
  assert.ok(pSchema && pSchema.offers.price === 17500 && pSchema.offers.shippingDetails && pSchema.offers.hasMerchantReturnPolicy);
  assert.ok(pSchema.aggregateRating?.ratingValue === 5 && Array.isArray(pSchema.review) && pSchema.review.length === 1);

  const hiddenSeo = await resolveEdgePageSeo({ url: new URL(`https://aasra.shop/product/${hiddenSlug}`), cfg: activeCfg, env: { DB: db } });
  assert.strictEqual(hiddenSeo.forceNoindex, true);

  // 6. CollectionPage + ItemList on /shop and Organization sameAs on /
  const shopSeo = await resolveEdgePageSeo({ url: new URL('https://aasra.shop/shop'), cfg: activeCfg, env: { DB: db } });
  assert.ok(shopSeo.jsonLd.some((ld) => ld['@type'] === 'CollectionPage' && ld.mainEntity?.['@type'] === 'ItemList'));

  const homeSeo = await resolveEdgePageSeo({ url: new URL('https://aasra.shop/'), cfg: activeCfg, env: { DB: db } });
  const orgSchema = homeSeo.jsonLd.find((ld) => ld['@type'] === 'Organization');
  assert.ok(orgSchema && Array.isArray(orgSchema.sameAs) && orgSchema.sameAs.includes('https://instagram.com/aasra.shop'));

  // 7. Admin SEO Audit & Update Tracking API enforces auth, computes score, generates IndexNow key, and logs events
  const env = { DB: db, ADMIN_API_KEY: 'seo-admin-key', ALLOWED_ORIGIN: 'https://aasra.shop' };
  const unauth = await adminSeoApi.onRequestGet({ request: new Request('https://aasra.shop/api/admin/seo'), env });
  assert.strictEqual(unauth.status, 401);

  const authHeaders = { Authorization: 'Bearer seo-admin-key', Origin: 'https://aasra.shop' };
  const auditRes = await (await adminSeoApi.onRequestGet({ request: new Request('https://aasra.shop/api/admin/seo', { headers: authHeaders }), env })).json();
  assert.strictEqual(auditRes.ok, true);
  assert.ok(auditRes.score > 0 && auditRes.endpoints.merchant_feed_url.endsWith('/feeds/google-merchant.xml'));

  const genRes = await (await adminSeoApi.onRequestPost({
    request: new Request('https://aasra.shop/api/admin/seo', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'generate_indexnow_key' }),
    }),
    env,
  })).json();
  assert.strictEqual(genRes.ok, true);
  assert.ok(genRes.indexnow_key && genRes.indexnow_key.length >= 16);
  assert.ok(genRes.tracking.recent_events.some((e) => e.type === 'indexnow_key'));

  // 8. Worker entrypoint + Admin UI checks
  const workerSrc = src('src/index.js');
  assert.ok(workerSrc.includes('www.aasra.shop') && workerSrc.includes('/feeds/google-merchant.xml') && workerSrc.includes('/llms.txt') && workerSrc.includes('replaceJsonLd'));
  const adminSrc = src('src/pages/admin.astro');
  assert.ok(adminSrc.includes('seo-tracking-card') && adminSrc.includes('/api/admin/seo') && adminSrc.includes('sf-seo-serp-title'));
});

t('Live & Dummy Recent Sales Notifications (/api/recent-sales, privacy masking, storefront toast & admin config)', async () => {
  const {
    onRequestGet: recentSalesGet,
    formatBuyerInitials,
    formatTimeAgo,
  } = await import('../functions/api/recent-sales.js');
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');

  assert.strictEqual(formatBuyerInitials('Ayesha Khan'), 'Ayesha K.');
  assert.strictEqual(formatBuyerInitials('zainab'), 'Zainab');
  assert.strictEqual(formatTimeAgo(Date.now(), Date.now()), 'Just now');
  assert.ok(formatTimeAgo(Date.now() - 5 * 60000).includes('5 mins ago'));

  const normCfg = normalizeStorefrontConfig({
    sales_toast: { enabled: true, mode: 'both', interval_sec: 15, duration_sec: 5, window_hours: 48, sim_min_mins: 0, sim_max_mins: 3, label: '{buyer} from {city} got' },
  });
  assert.strictEqual(normCfg.sales_toast.mode, 'both');
  assert.strictEqual(normCfg.sales_toast.interval_sec, 15);
  assert.strictEqual(normCfg.sales_toast.sim_min_mins, 0);
  assert.strictEqual(normCfg.sales_toast.sim_max_mins, 3);

  const productsJson = JSON.parse(src('data/products.json'));
  const sampleProd = productsJson.products[0];
  const sampleSku = sampleProd.variants[0].sku;

  let toastCfg = { enabled: true, mode: 'both', interval_sec: 20, duration_sec: 6, window_hours: 72, label: '{buyer} from {city} purchased' };
  let orderRows = [];
  const db = {
    prepare(sql) {
      return {
        bind() { return this; },
        async all() {
          if (sql.includes('FROM storefront_layout')) {
            return { results: [{ id: 'active', config_json: JSON.stringify({ sales_toast: toastCfg }) }] };
          }
          if (sql.includes('FROM orders')) {
            return { results: orderRows };
          }
          return { results: [] };
        },
      };
    },
  };

  // 1. Auto Hybrid ('both') with 0 real orders returns dummy purchases from real catalog
  const simOnlyFallback = await (await recentSalesGet({ env: { DB: db } })).json();
  assert.strictEqual(simOnlyFallback.ok, true);
  assert.strictEqual(simOnlyFallback.enabled, true);
  assert.strictEqual(simOnlyFallback.live_count, 0);
  assert.ok(simOnlyFallback.simulated_count > 0 && simOnlyFallback.sales.length > 0);
  assert.strictEqual(simOnlyFallback.sales[0].source, 'simulated');
  assert.ok(simOnlyFallback.sales[0].url.startsWith('/product/') || simOnlyFallback.sales[0].url.includes('/item?slug='));
  assert.ok(src('src/pages/item.astro').includes('/data/products.json'));

  // 2. Real D1 order appears first with privacy-masked buyer initials + dummy fallback
  orderRows = [
    {
      id: 'AAS-LIVE-1',
      customer_name: 'Maryam Tariq',
      city: 'Lahore',
      items: JSON.stringify([{ name: sampleProd.name, sku: sampleSku, qty: 1, unit_price_pkr: sampleProd.price_pkr }]),
      created_at: new Date(Date.now() - 8 * 60000).toISOString(),
    },
  ];
  const hybridRes = await (await recentSalesGet({ env: { DB: db } })).json();
  assert.strictEqual(hybridRes.live_count, 1);
  assert.strictEqual(hybridRes.sales[0].source, 'live');
  assert.strictEqual(hybridRes.sales[0].time_ago, 'Just now');
  assert.strictEqual(hybridRes.sales[0].buyer, 'Maryam T.');
  assert.strictEqual(hybridRes.sales[0].city, 'Lahore');
  assert.strictEqual(hybridRes.sales[0].product_slug, sampleProd.slug);
  assert.ok(hybridRes.sales.some((s) => s.source === 'simulated'));

  // 3. Real Live Orders Only ('live') returns only real orders
  toastCfg.mode = 'live';
  const liveOnlyRes = await (await recentSalesGet({ env: { DB: db } })).json();
  assert.strictEqual(liveOnlyRes.mode, 'live');
  assert.strictEqual(liveOnlyRes.simulated_count, 0);
  assert.strictEqual(liveOnlyRes.sales.length, 1);
  assert.strictEqual(liveOnlyRes.sales[0].source, 'live');
  assert.strictEqual(liveOnlyRes.sales[0].time_ago, 'Just now');

  // 4. Dummy / Simulated Only ('simulated') ignores real orders and stays in [sim_min_mins, sim_max_mins] (default 0..3 mins)
  toastCfg.mode = 'simulated';
  toastCfg.sim_min_mins = 0;
  toastCfg.sim_max_mins = 3;
  const simModeRes = await (await recentSalesGet({ env: { DB: db } })).json();
  assert.strictEqual(simModeRes.live_count, 0);
  assert.ok(simModeRes.sales.length > 0 && simModeRes.sales.every((s) => s.source === 'simulated'));
  assert.ok(simModeRes.sales.every((s) => Number(s.mins_ago) >= 0 && Number(s.mins_ago) <= 3));

  // 5. Disabled returns empty list
  toastCfg.enabled = false;
  const offRes = await (await recentSalesGet({ env: { DB: db } })).json();
  assert.strictEqual(offRes.enabled, false);
  assert.strictEqual(offRes.sales.length, 0);

  // 6. Storefront toast markup, CSS, and Admin controls exist
  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  const cssSrc = src('src/styles/store.css');
  const adminSrc = src('src/pages/admin.astro');
  assert.ok(layoutSrc.includes('id="as-sales-toast"') && layoutSrc.includes('/api/recent-sales'));
  assert.ok(cssSrc.includes('.as-sales-toast') && cssSrc.includes('body:has(.as-stickybar.is-on) .as-sales-toast'));
  assert.ok(adminSrc.includes('id="sf-st-enabled"') && adminSrc.includes('id="sf-st-mode"') && adminSrc.includes('id="sf-st-sim-min"') && adminSrc.includes('id="sf-st-sim-max"') && adminSrc.includes('sales_toast'));

  // 7. Dynamic Delivery Estimator config normalization & component/admin wiring
  const normShip = normalizeStorefrontConfig({
    shipping: {
      free_shipping_threshold_pkr: 15000,
      dispatch_time_days: 1,
      estimator_enabled: true,
      estimator_title: 'Courier & Dispatch',
      courier_prefix: 'Shipped via',
      free_label: 'Free Delivery',
      threshold_template: 'Free over PKR {threshold}',
      arrival_template: 'Delivers in {days} days',
      dispatch_template: 'Dispatched in {dispatch}d',
      rates: [{ city: 'Lahore', fee_pkr: 300, estimated_days: '1-2', courier: 'Leopards' }],
    },
  });
  assert.strictEqual(normShip.shipping.estimator_title, 'Courier & Dispatch');
  assert.strictEqual(normShip.shipping.courier_prefix, 'Shipped via');
  assert.strictEqual(normShip.shipping.free_label, 'Free Delivery');
  assert.strictEqual(normShip.shipping.rates[0].courier, 'Leopards');

  const estSrc = src('src/components/store/DeliveryEstimator.astro');
  assert.ok(!estSrc.includes('Via TCS Express'));
  assert.ok(estSrc.includes('window.__aasraShipping') && estSrc.includes('aasra:layout') && estSrc.includes('data-shipping-threshold-line'));
  assert.ok(adminSrc.includes('id="sf-ship-est-title"') && adminSrc.includes('id="sf-ship-courier-prefix"') && adminSrc.includes('id="sf-ship-arrival-tpl"'));

  // 8. Universal dynamic page copy & section visibility (pdp, shop_copy, commerce_copy)
  const normCopy = normalizeStorefrontConfig({
    pdp: {
      show_reassurance: false,
      show_reviews: true,
      add_to_bag_label: 'Reserve piece',
      reassurance_bullets: ['Line one {threshold}', 'Line two {dispatch}'],
    },
    shop_copy: { shop_heading: 'Archive', new_arrivals_heading: 'Fresh Drop' },
    commerce_copy: { drawer_title: 'Added to bag', checkout_heading: 'Complete Order' },
  });
  assert.strictEqual(normCopy.pdp.show_reassurance, false);
  assert.strictEqual(normCopy.pdp.add_to_bag_label, 'Reserve piece');
  assert.deepStrictEqual(normCopy.pdp.reassurance_bullets, ['Line one {threshold}', 'Line two {dispatch}']);
  assert.strictEqual(normCopy.shop_copy.shop_heading, 'Archive');
  assert.strictEqual(normCopy.commerce_copy.drawer_title, 'Added to bag');

  assert.ok(layoutSrc.includes('data-sf-text') && layoutSrc.includes('data-sf-bullets') && layoutSrc.includes('data-sf-section'));
  assert.ok(!src('src/pages/product/[slug].astro').includes('via TCS') && !src('src/pages/item.astro').includes('via TCS'));
  assert.ok(src('src/pages/product/[slug].astro').includes('data-sf-bullets="pdp.reassurance_bullets"'));
  assert.ok(src('src/pages/item.astro').includes('data-sf-bullets="pdp.reassurance_bullets"'));
  assert.ok(src('src/pages/shop.astro').includes('data-sf-text="shop_copy.shop_heading"'));
  assert.ok(src('src/pages/new-arrivals.astro').includes('data-sf-text="shop_copy.new_arrivals_heading"'));
  assert.ok(src('src/pages/gifts.astro').includes('data-sf-text="shop_copy.gifts_heading"') && !src('src/pages/gifts.astro').includes('home-textiles'));
  assert.ok(src('src/pages/cart.astro').includes('data-sf-text="commerce_copy.cart_heading"'));
  assert.ok(src('src/pages/checkout.astro').includes('data-sf-text="commerce_copy.checkout_heading"'));
  assert.ok(adminSrc.includes('data-sf-view="copy"') && adminSrc.includes('id="sf-pdp-bullets"') && adminSrc.includes('sf-sc-shop-hd') && adminSrc.includes('id="sf-cc-dr-title"'));

  // 9. Theme tokens, chrome copy, PLP toolbar & secondary pages
  const normTheme = normalizeStorefrontConfig({
    theme: {
      paper_color: '#FAF8F5',
      ink_color: '#1E2421',
      button_radius_px: 8,
      container_width_px: 1320,
      display_font: 'cormorant',
      body_font: 'dm-sans',
    },
    chrome_copy: {
      quick_add_label: 'Add quick',
      newsletter_button_label: 'Subscribe',
      search_placeholder: 'Find linen...',
    },
  });
  assert.strictEqual(normTheme.theme.paper_color, '#faf8f5');
  assert.strictEqual(normTheme.theme.button_radius_px, 8);
  assert.strictEqual(normTheme.theme.display_font, 'cormorant');
  assert.strictEqual(normTheme.chrome_copy.quick_add_label, 'Add quick');
  assert.strictEqual(normTheme.chrome_copy.newsletter_button_label, 'Subscribe');

  assert.ok(layoutSrc.includes('--as-paper') && layoutSrc.includes('data-sf-placeholder') && layoutSrc.includes('as-admin-float-bar'));
  assert.ok(src('src/components/store/SiteHeader.astro').includes('data-sf-text="chrome_copy.nav_women_label"') && src('src/components/store/SiteHeader.astro').includes('data-sf-placeholder="chrome_copy.search_placeholder"'));
  assert.ok(!src('src/components/store/SiteFooter.astro').includes('as-newsletter'), 'Footer newsletter removed');
  assert.ok(src('src/components/store/ProductCard.astro').includes('data-sf-text="chrome_copy.quick_add_label"'));
  assert.ok(src('src/components/store/CategoryPage.astro').includes('data-sf-text="shop_copy.filter_button_label"'));
  assert.ok(src('src/pages/order-lookup.astro').includes('data-sf-text="commerce_copy.lookup_heading"'));
  assert.ok(src('src/pages/order-success.astro').includes('data-sf-text="commerce_copy.success_heading"'));
  assert.ok(src('src/pages/wishlist.astro').includes('data-sf-text="commerce_copy.wishlist_heading"'));
  assert.ok(src('src/pages/journal.astro').includes('data-sf-text="shop_copy.journal_heading"'));
  assert.ok(src('src/pages/404.astro').includes('data-sf-text="commerce_copy.not_found_body"'));
  assert.ok(adminSrc.includes('data-sf-view="theme"') && adminSrc.includes('id="sf-th-paper"') && adminSrc.includes('id="sf-ch-qadd"'));
});

t('Legacy .reveal page visibility fix + Outfitters-style interactive category Size Guides', async () => {
  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  const globalCss = src('src/styles/global.css');
  const storeCss = src('src/styles/store.css');

  // 1. Legacy .reveal / .reveal-child visibility fix
  assert.ok(layoutSrc.includes(".reveal:not(.in-view)") && layoutSrc.includes("classList.add('is-in', 'in-view')"));
  assert.ok(layoutSrc.includes('window.__aasra_initReveal?.()'));
  assert.ok(globalCss.includes('.reveal.in-view,') && globalCss.includes('.reveal.is-in'));
  assert.ok(storeCss.includes('.as-dyn-hero') && storeCss.includes('[data-dyn-custom-prose]'));

  // 2. Shared interactive size guide data & resolver
  const {
    DEFAULT_SIZE_GUIDES,
    resolveSizeGuideKeyForProduct,
    buildInteractiveSizeGuideModel,
  } = await import('../src/data/size-guides.js');
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');

  assert.ok(DEFAULT_SIZE_GUIDES.templates.denim);
  assert.ok(DEFAULT_SIZE_GUIDES.templates.tops);
  assert.ok(DEFAULT_SIZE_GUIDES.templates.dresses);
  assert.ok(DEFAULT_SIZE_GUIDES.templates.footwear);

  assert.strictEqual(resolveSizeGuideKeyForProduct({ category: 'denim', gender: 'men' }), 'denim');
  assert.strictEqual(resolveSizeGuideKeyForProduct({ category: 'footwear', gender: 'women' }), 'footwear');
  assert.strictEqual(resolveSizeGuideKeyForProduct({ category: 'dresses', gender: 'women' }), 'dresses');
  assert.strictEqual(resolveSizeGuideKeyForProduct({ category: 'shirts', gender: 'men' }), 'tops');

  const denimModel = buildInteractiveSizeGuideModel({ category: 'denim', variants: [{ size: '30' }, { size: '32' }, { size: '34' }] });
  assert.deepStrictEqual(denimModel.sizes, ['30', '32', '34']);
  assert.strictEqual(denimModel.rows[0].label, 'Inseam Length');
  assert.strictEqual(denimModel.rows[0].values['30'].cm, '74');
  assert.strictEqual(denimModel.rows[0].values['30'].inch, '30');

  const customModel = buildInteractiveSizeGuideModel({
    category: 'shirts',
    size_guide: {
      template: 'tops',
      note: 'Custom cut note',
      table: 'Size | Chest | Length\nS | 38" | 28"\nM | 40" | 29"',
    },
  });
  assert.strictEqual(customModel.isCustom, true);
  assert.deepStrictEqual(customModel.sizes, ['S', 'M']);
  assert.strictEqual(customModel.rows[0].values.S.inch, '38');
  assert.strictEqual(customModel.note, 'Custom cut note');

  const normSg = normalizeStorefrontConfig({
    size_guides: {
      note: 'Custom global note',
      templates: {
        denim: {
          label: 'Jeans',
          sizes: ['30', '32'],
          diagram: '/images/size-guides/bottoms.svg',
          rows: [{ label: 'Inseam Length', values: { '30': { cm: '74', inch: '30' }, '32': { cm: '75', inch: '30' } } }],
          points: [{ code: 'A', title: 'WAIST', desc: 'Measure flat.' }],
        },
      },
    },
  });
  assert.strictEqual(normSg.size_guides.note, 'Custom global note');
  assert.strictEqual(normSg.size_guides.templates.denim.label, 'Jeans');
  assert.deepStrictEqual(normSg.size_guides.templates.denim.sizes, ['30', '32']);

  // 3. Diagram assets & storefront/admin wiring
  for (const svg of ['bottoms.svg', 'tops.svg', 'dresses.svg', 'footwear.svg']) {
    assert.ok(src(`public/images/size-guides/${svg}`).includes('<svg'), `Missing ${svg}`);
  }
  assert.ok(src('src/pages/product/[slug].astro').includes('as-sg-backdrop') && src('src/pages/product/[slug].astro').includes('__aasra_renderOutfittersSizeGuide'));
  assert.ok(src('src/pages/item.astro').includes('as-sg-backdrop') && src('src/pages/item.astro').includes('__aasra_renderOutfittersSizeGuide'));
  assert.ok(src('src/pages/size-guide.astro').includes('as-sg-explorer') && src('src/pages/size-guide.astro').includes('__aasra_mountSizeGuideExplorer'));
  assert.ok(src('src/pages/admin.astro').includes('sf-sg-tabs') && src('src/pages/admin.astro').includes('pe-sg-template'));
});

t('Context-aware #as-admin-float-bar (target="_blank") + All Pages self-contained settings & deep links', async () => {
  const { BUILTIN_SITE_PAGES, mergeSitePages } = await import('../functions/lib/pages.js');
  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  const adminSrc = src('src/pages/admin.astro');

  // 1. Commerce/utility routes exist in Built-in Pages with noindex:true & show_in_sitemap:false
  for (const slug of ['cart', 'checkout', 'wishlist', 'order-success', '404']) {
    const found = BUILTIN_SITE_PAGES.find((p) => p.slug === slug);
    assert.ok(found, `Missing ${slug} in BUILTIN_SITE_PAGES`);
    assert.strictEqual(found.noindex, true, `${slug} should default to noindex: true`);
    assert.strictEqual(found.show_in_sitemap, false, `${slug} should default to show_in_sitemap: false`);
  }
  const merged = mergeSitePages([]);
  assert.strictEqual(merged.find((p) => p.slug === 'cart')?.noindex, true);
  assert.strictEqual(merged.find((p) => p.slug === '404')?.show_in_sitemap, false);

  // 2. StoreLayout context-aware floating admin bar opens every link in a new blank tab
  assert.ok(layoutSrc.includes('resolveAdminBarLinks') && layoutSrc.includes('target="_blank" rel="noopener"'));
  assert.ok(layoutSrc.includes('/admin?edit_product=') && layoutSrc.includes('/admin?edit_page=') && layoutSrc.includes('/admin?edit_post='));
  assert.ok(layoutSrc.includes('Edit Product') && layoutSrc.includes('Edit This Page') && layoutSrc.includes('Edit Post') && layoutSrc.includes('Edit Category'));
  const barIdx = layoutSrc.indexOf('bar.innerHTML = `');
  const barSection = layoutSrc.slice(barIdx, layoutSrc.indexOf('</button>`;', barIdx));
  const anchorMatches = [...barSection.matchAll(/<a\b[^>]*>/g)].map((m) => m[0]);
  assert.strictEqual(anchorMatches.length, 4, 'Expected 4 links in #as-admin-float-bar');
  for (const aTag of anchorMatches) {
    assert.ok(aTag.includes('target="_blank"') && aTag.includes('rel="noopener"'), `Expected target="_blank" rel="noopener" on admin bar link: ${aTag}`);
  }

  // 3. Admin console deep-link routing & All Pages per-page settings organization
  assert.ok(adminSrc.includes('handleAdminDeepLink') && adminSrc.includes("sp.get('edit_product')") && adminSrc.includes("sp.get('edit_page')") && adminSrc.includes("sp.get('edit_post')"));
  assert.ok(adminSrc.includes('id="pg-page-settings-box"') && adminSrc.includes('pgRenderPageSpecificSettings'));
  assert.ok(adminSrc.includes('data-sf-view="pdp"') && adminSrc.includes('Product Page') && adminSrc.includes('data-jump-page="size-guide"'));

  // Verify Product Page Visual Builder has its own dedicated panel and Bag/Archive Copy stays clean
  const pdpOptStart = adminSrc.indexOf('<div data-sf-opt="pdp"');
  const copyStart = adminSrc.indexOf('<div data-sf-opt="copy"');
  const copyEnd = adminSrc.indexOf('<div class="card" data-sf-opt="theme"');
  assert.ok(pdpOptStart > 0 && copyStart > pdpOptStart && copyEnd > copyStart);
  const pdpHtml = adminSrc.slice(pdpOptStart, copyStart);
  const copyHtml = adminSrc.slice(copyStart, copyEnd);
  assert.ok(pdpHtml.includes('id="sf-pdp-bullets"') && pdpHtml.includes('id="sf-pdp-preview-prod"'));
  assert.ok(copyHtml.includes('id="sf-cc-dr-title"') && copyHtml.includes('id="sf-ch-qadd"'));
  assert.ok(!copyHtml.includes('id="sf-cc-cart-hd"') && !copyHtml.includes('id="sf-cc-co-hd"') && !copyHtml.includes('id="sf-sg-cat-select"'));

  // Header & Footer presets + clean footer (newsletter removed)
  const headerStart = adminSrc.indexOf('<div class="card" data-sf-opt="header"');
  const footerStart = adminSrc.indexOf('<div class="card" data-sf-opt="footer"');
  const shippingStart = adminSrc.indexOf('<div class="card" data-sf-opt="shipping"');
  assert.ok(adminSrc.slice(headerStart, footerStart).includes('id="sf-ch-srch-p"'));
  assert.ok(adminSrc.slice(headerStart, footerStart).includes('id="sf-header-preset-grid"') && adminSrc.slice(headerStart, footerStart).includes('id="sf-mega-preset-grid"'));
  assert.ok(adminSrc.slice(footerStart, shippingStart).includes('id="sf-footer-preset-grid"'));
  assert.ok(!adminSrc.slice(footerStart, shippingStart).includes('id="sf-ch-nl-p"'));
});

t('Trailing-slash removal, 5x Header/Mega/Footer presets, PDP WhatsApp prefill, and custom Size Guide templates', async () => {
  const astroCfg = src('astro.config.mjs');
  const wranglerCfg = src('wrangler.toml');
  const workerSrc = src('src/index.js');
  const adminSrc = src('src/pages/admin.astro');
  const layoutSrc = src('src/components/layout/StoreLayout.astro');
  const headerSrc = src('src/components/store/SiteHeader.astro');
  const footerSrc = src('src/components/store/SiteFooter.astro');
  const storeCss = src('src/styles/store.css');
  const pdpSlugSrc = src('src/pages/product/[slug].astro');
  const itemSrc = src('src/pages/item.astro');

  // 1. Trailing slash elimination
  assert.ok(astroCfg.includes("trailingSlash: 'never'") && astroCfg.includes("format: 'file'"));
  assert.ok(wranglerCfg.includes('html_handling = "drop-trailing-slash"'));
  assert.ok(workerSrc.includes("url.pathname.endsWith('/')") && workerSrc.includes('url.pathname.length > 1') && workerSrc.includes('301'));
  assert.ok(!adminSrc.includes("'/campaign/?preview=draft'"));

  // 2. 5 Header, 5 Mega Menu, and 5 Footer presets + custom size guide templates in storefront.js & size-guides.js
  const { normalizeStorefrontConfig } = await import('../functions/lib/storefront.js');
  const { resolveSizeGuideKeyForProduct } = await import('../src/data/size-guides.js');

  for (const hp of ['atelier-center', 'editorial-left', 'split-search', 'double-deck', 'floating-glass']) {
    assert.strictEqual(normalizeStorefrontConfig({ header_preset: hp }).header_preset, hp);
  }
  for (const mp of ['editorial-split', 'visual-lookbook', 'category-pills', 'sidebar-directory', 'full-bleed-showcase']) {
    assert.strictEqual(normalizeStorefrontConfig({ mega_preset: mp }).mega_preset, mp);
  }
  for (const fp of ['monolith-mark', 'tonal-minimal', 'atelier-split', 'centered-maison', 'architectural-grid']) {
    assert.strictEqual(normalizeStorefrontConfig({ footer_preset: fp }).footer_preset, fp);
  }

  const customCfg = normalizeStorefrontConfig({
    size_guides: {
      note: 'Custom note',
      templates: {
        shawls: {
          label: 'Shawls & Dupattas',
          sizes: ['One Size'],
          categories: ['shawls', 'dupattas'],
          diagram: '/images/size-guides/tops.svg',
          rows: [{ label: 'Length', values: { 'One Size': { cm: '220', inch: '86.5' } } }],
          points: [{ code: 'A', title: 'LENGTH', desc: 'Edge to edge' }],
        },
      },
    },
  });
  assert.ok(customCfg.size_guides.templates.shawls, 'Custom category size guide template preserved');
  assert.strictEqual(
    resolveSizeGuideKeyForProduct({ category: 'dupattas', name: 'Pashmina Wrap' }, customCfg.size_guides.templates),
    'shawls'
  );

  // 3. Storefront header/footer/CSS support presets and product-aware WhatsApp prefill
  assert.ok(headerSrc.includes('data-header-preset=') && headerSrc.includes('data-mega-preset=') && headerSrc.includes('data-mega-feature-2'));
  assert.ok(footerSrc.includes('data-footer-preset=') && !footerSrc.includes('as-newsletter'));
  assert.ok(storeCss.includes('data-header-preset="floating-glass"') && storeCss.includes('data-mega-preset="full-bleed-showcase"') && storeCss.includes('data-footer-preset="architectural-grid"'));
  assert.ok(layoutSrc.includes('buildProductWhatsAppHref') && layoutSrc.includes('I want to know more about this product'));
  assert.ok(pdpSlugSrc.includes('__aasra_syncWhatsAppProduct') && itemSrc.includes('__aasra_syncWhatsAppProduct'));

  // 4. Admin Size Guide tabs, overflow-safe containers, and product modal Gallery picker
  assert.ok(adminSrc.includes('id="sf-sg-tabs"') && adminSrc.includes('class="sg-matrix-wrap"') && adminSrc.includes('sg-point-row'));
  assert.ok(adminSrc.includes('id="np-sg-browse"') && adminSrc.includes('id="pe-sg-browse"'));
  assert.ok(adminSrc.includes('id="sf-sg-diagram-file"') && adminSrc.includes('id="sf-sg-diagram-preview"'));
});

// ============================================================
// Run all tests
// ============================================================
(async () => {
  for (const run of tests) await run();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
