/**
 * Founder Accounting, Expense / Karigar Vouchers, Pricing Calculator & FBR Helper.
 *
 * Helps a solo founder manage Pakistan e-commerce finances in /admin without
 * external accounting software:
 *  - Tracks sales, estimated Safepay fees, 2% Sales Tax WHT, and 1%/2% Income Tax credit
 *  - Logs expenses & generates printable Karigar/Tailor payment vouchers (Sec 21(q) aware)
 *  - Calculates real margins for in-house & wholesale/dropship items
 *  - Exports FBR-ready CSV summaries
 */

import { sanitizeString } from './validation.js';
import { generateCspNonce } from './security.js';

export const EXPENSE_CATEGORIES = {
  fabric: { label: 'Fabric & Materials', isPurchase: true },
  karigar: { label: 'Karigar / Embroidery / Stitching', isPurchase: true },
  wholesale: { label: 'Wholesale / Dropship Stock', isPurchase: true },
  courier: { label: 'Courier Bill (TCS / Leopards / PostEx)', isPurchase: false },
  packaging: { label: 'Packaging, Bags & Tags', isPurchase: true },
  marketing: { label: 'Ads & Marketing (Meta / TikTok / Google)', isPurchase: false },
  software: { label: 'Domain, Email & Tools', isPurchase: false },
  other: { label: 'Other Business Expense', isPurchase: false },
};

export const VALID_TAX_STATUSES = ['ntn', 'cnic', 'none'];
export const VALID_PAYMENT_METHODS = ['bank', 'wallet', 'card', 'cash'];
export const VALID_SOURCING_STATUSES = ['to_buy', 'ordered', 'qc_ready', 'defect_swap'];
export const MAX_RECEIPT_BYTES = 2 * 1024 * 1024; // 2 MB per receipt/Raast screenshot

export const DEFAULT_FINANCE_SETTINGS = {
  is_atl: true,
  card_share_pct: 70,
  card_fee_pct: 2.9,
  card_fixed_pkr: 30,
  wallet_fee_pct: 1.5,
  fee_fed_pct: 16,
  sales_tax_wht_pct: 2,
  target_margin_pct: 30,
  business_ntn: '',
  business_address: '',
  business_phone: '',
};

export async function ensureFinanceTables(db) {
  if (!db) return;
  try {
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS business_expenses (
        id TEXT PRIMARY KEY,
        expense_date TEXT NOT NULL,
        category TEXT NOT NULL,
        vendor_name TEXT NOT NULL,
        vendor_tax_status TEXT NOT NULL DEFAULT 'cnic',
        vendor_id_no TEXT NOT NULL DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'bank',
        payment_ref TEXT NOT NULL DEFAULT '',
        description TEXT NOT NULL DEFAULT '',
        amount_pkr INTEGER NOT NULL,
        deductible_pct INTEGER NOT NULL DEFAULT 100,
        order_id TEXT NOT NULL DEFAULT '',
        sku TEXT NOT NULL DEFAULT '',
        receipt_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS finance_settings (
        id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS product_costings (
        sku TEXT PRIMARY KEY,
        product_name TEXT NOT NULL,
        sourcing_type TEXT NOT NULL DEFAULT 'inhouse',
        vendor_id TEXT NOT NULL DEFAULT '',
        vendor_name TEXT NOT NULL DEFAULT '',
        vendor_sku TEXT NOT NULL DEFAULT '',
        cost_pkr INTEGER NOT NULL DEFAULT 0,
        karigar_pkr INTEGER NOT NULL DEFAULT 0,
        finishing_pkr INTEGER NOT NULL DEFAULT 0,
        packaging_pkr INTEGER NOT NULL DEFAULT 0,
        inbound_pickup_pkr INTEGER NOT NULL DEFAULT 0,
        ads_pkr INTEGER NOT NULL DEFAULT 0,
        courier_charged_pkr INTEGER NOT NULL DEFAULT 0,
        courier_actual_pkr INTEGER NOT NULL DEFAULT 0,
        return_buffer_pct REAL NOT NULL DEFAULT 0,
        vendor_tax_status TEXT NOT NULL DEFAULT 'cnic',
        selling_price_pkr INTEGER NOT NULL DEFAULT 0,
        net_profit_pkr INTEGER NOT NULL DEFAULT 0,
        margin_pct REAL NOT NULL DEFAULT 0,
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      )`
    ).run();
    for (const colSql of [
      "ALTER TABLE product_costings ADD COLUMN vendor_id TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE product_costings ADD COLUMN vendor_name TEXT NOT NULL DEFAULT ''",
      "ALTER TABLE product_costings ADD COLUMN vendor_sku TEXT NOT NULL DEFAULT ''",
      'ALTER TABLE product_costings ADD COLUMN inbound_pickup_pkr INTEGER NOT NULL DEFAULT 0',
    ]) {
      try { await db.prepare(colSql).run(); } catch {}
    }
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS vendors (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        contact_name TEXT NOT NULL DEFAULT '',
        whatsapp TEXT NOT NULL DEFAULT '',
        city_market TEXT NOT NULL DEFAULT '',
        payment_method TEXT NOT NULL DEFAULT 'bank',
        payment_account TEXT NOT NULL DEFAULT '',
        tax_status TEXT NOT NULL DEFAULT 'cnic',
        tax_id_no TEXT NOT NULL DEFAULT '',
        swap_policy TEXT NOT NULL DEFAULT '',
        lead_days INTEGER NOT NULL DEFAULT 1,
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS order_sourcing (
        id TEXT PRIMARY KEY,
        order_id TEXT NOT NULL,
        sku TEXT NOT NULL,
        product_name TEXT NOT NULL DEFAULT '',
        qty INTEGER NOT NULL DEFAULT 1,
        vendor_id TEXT NOT NULL DEFAULT '',
        vendor_name TEXT NOT NULL DEFAULT '',
        vendor_sku TEXT NOT NULL DEFAULT '',
        wholesale_cost_pkr INTEGER NOT NULL DEFAULT 0,
        inbound_pickup_pkr INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'to_buy',
        expense_id TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS expense_receipts (
        id TEXT PRIMARY KEY,
        expense_id TEXT NOT NULL DEFAULT '',
        filename TEXT NOT NULL,
        mime_type TEXT NOT NULL,
        size_bytes INTEGER NOT NULL DEFAULT 0,
        data_base64 TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`
    ).run();
    await db.prepare(
      `CREATE TABLE IF NOT EXISTS reconciliation_entries (
        id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        batch_label TEXT NOT NULL DEFAULT '',
        order_id TEXT NOT NULL DEFAULT '',
        tracking_number TEXT NOT NULL DEFAULT '',
        expected_pkr INTEGER NOT NULL DEFAULT 0,
        actual_pkr INTEGER NOT NULL DEFAULT 0,
        variance_pkr INTEGER NOT NULL DEFAULT 0,
        flag TEXT NOT NULL DEFAULT 'ok',
        detail TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`
    ).run();
  } catch {}
}

export function normalizeFinanceSettings(raw = {}) {
  const s = raw && typeof raw === 'object' ? raw : {};
  const clamp = (val, min, max, def) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= min && n <= max ? n : def;
  };
  return {
    is_atl: s.is_atl !== false && String(s.is_atl) !== 'false',
    card_share_pct: clamp(s.card_share_pct, 0, 100, DEFAULT_FINANCE_SETTINGS.card_share_pct),
    card_fee_pct: clamp(s.card_fee_pct, 0, 15, DEFAULT_FINANCE_SETTINGS.card_fee_pct),
    card_fixed_pkr: clamp(s.card_fixed_pkr, 0, 500, DEFAULT_FINANCE_SETTINGS.card_fixed_pkr),
    wallet_fee_pct: clamp(s.wallet_fee_pct, 0, 15, DEFAULT_FINANCE_SETTINGS.wallet_fee_pct),
    fee_fed_pct: clamp(s.fee_fed_pct, 0, 30, DEFAULT_FINANCE_SETTINGS.fee_fed_pct),
    sales_tax_wht_pct: clamp(s.sales_tax_wht_pct, 0, 18, DEFAULT_FINANCE_SETTINGS.sales_tax_wht_pct),
    target_margin_pct: clamp(s.target_margin_pct, 1, 90, DEFAULT_FINANCE_SETTINGS.target_margin_pct),
    business_ntn: sanitizeString(String(s.business_ntn || ''), 40),
    business_address: sanitizeString(String(s.business_address || ''), 240),
    business_phone: sanitizeString(String(s.business_phone || ''), 40),
  };
}

export async function getFinanceSettings(db) {
  if (!db) return { ...DEFAULT_FINANCE_SETTINGS };
  try {
    await ensureFinanceTables(db);
    const row = await db.prepare("SELECT settings_json FROM finance_settings WHERE id = 'default'").first();
    if (row && row.settings_json) {
      return normalizeFinanceSettings(JSON.parse(row.settings_json));
    }
  } catch {}
  return { ...DEFAULT_FINANCE_SETTINGS };
}

export async function saveFinanceSettings(db, raw) {
  await ensureFinanceTables(db);
  const clean = normalizeFinanceSettings(raw);
  const now = new Date().toISOString();
  await db.prepare(
    `INSERT INTO finance_settings (id, settings_json, updated_at)
     VALUES ('default', ?, ?)
     ON CONFLICT(id) DO UPDATE SET settings_json = excluded.settings_json, updated_at = excluded.updated_at`
  ).bind(JSON.stringify(clean), now).run();
  return clean;
}

/**
 * Computes FBR deductible % and practical warnings for an expense entry.
 * Under Finance Act 2025 Section 21(q), 10% of purchases from non-NTN suppliers
 * can be disallowed, leaving 90% deductible. Cash payments above Rs 25,000
 * trigger a Section 21(l) bank-payment warning.
 */
export function computeDeductibleInfo({ category, vendor_tax_status, payment_method, amount_pkr }) {
  const catMeta = EXPENSE_CATEGORIES[category] || EXPENSE_CATEGORIES.other;
  const amount = Math.max(0, Math.round(Number(amount_pkr) || 0));
  const taxStatus = VALID_TAX_STATUSES.includes(vendor_tax_status) ? vendor_tax_status : 'cnic';
  const payMethod = VALID_PAYMENT_METHODS.includes(payment_method) ? payment_method : 'bank';
  const warnings = [];

  let deductiblePct = 100;
  if (catMeta.isPurchase && taxStatus !== 'ntn') {
    deductiblePct = 90;
    if (taxStatus === 'none') {
      warnings.push('Save at least a CNIC photo + signed Payment Voucher for this vendor so FBR accepts 90% of this cost.');
    }
  }
  if (payMethod === 'cash' && amount > 25000) {
    warnings.push('Cash payment exceeds Rs 25,000: pay via Bank Transfer / Raast / JazzCash next time so FBR cannot disallow it under Section 21.');
  }
  if (payMethod === 'cash' && amount > 0 && amount <= 25000) {
    warnings.push('Cash expense: print & sign the Karigar/Payment Voucher for your monthly FBR folder.');
  }

  return {
    deductible_pct: deductiblePct,
    deductible_pkr: Math.round((amount * deductiblePct) / 100),
    warnings,
  };
}

export function estimateOrderGatewayAndTax(order, settings = DEFAULT_FINANCE_SETTINGS) {
  const s = normalizeFinanceSettings(settings);
  const gross = Math.max(0, Math.round(Number(order?.total) || 0));
  const cardShare = s.card_share_pct / 100;
  const walletShare = 1 - cardShare;

  const baseCardFee = gross * (s.card_fee_pct / 100) + (gross > 0 ? s.card_fixed_pkr : 0);
  const baseWalletFee = gross * (s.wallet_fee_pct / 100);
  const blendedBaseFee = baseCardFee * cardShare + baseWalletFee * walletShare;
  const safepayFeeWithFed = Math.round(blendedBaseFee * (1 + s.fee_fed_pct / 100));

  const salesTaxWht = Math.round(gross * (s.sales_tax_wht_pct / 100));
  const incomeTaxPct = s.is_atl ? 1 : 2;
  const incomeTaxWht = Math.round(gross * (incomeTaxPct / 100));
  const netSettled = Math.max(0, gross - safepayFeeWithFed - salesTaxWht - incomeTaxWht);

  return {
    gross_pkr: gross,
    safepay_fee_pkr: safepayFeeWithFed,
    sales_tax_wht_pkr: salesTaxWht,
    income_tax_wht_pkr: incomeTaxWht,
    income_tax_pct: incomeTaxPct,
    net_settled_pkr: netSettled,
  };
}

/**
 * Full-detail product / wholesale / dropship value, courier-variance & profit calculator.
 * Computes Safepay MDR + FED, 2% Sales Tax WHT, and 1%/2% Income Tax WHT on
 * the full checkout total (selling_price_pkr + courier_charged_pkr), matching
 * Safepay's real settlement calculation.
 */
export function calculatePricingBreakdown({
  cost_pkr = 0,
  karigar_pkr = 0,
  finishing_pkr = 0,
  packaging_pkr = 0,
  inbound_pickup_pkr = 0,
  ads_pkr = 0,
  extra_cost_pkr = 0,
  courier_charged_pkr = 0,
  courier_actual_pkr = 0,
  shipping_subsidy_pkr = 0,
  return_buffer_pct = 0,
  selling_price_pkr = 0,
  payment_mode = 'card',
  card_share_pct = 70,
  card_fee_pct = 2.9,
  card_fixed_pkr = 30,
  wallet_fee_pct = 1.5,
  is_atl = true,
  fee_fed_pct = 16,
  sales_tax_wht_pct = 2,
} = {}) {
  const productCost = Math.max(0, Number(cost_pkr) || 0);
  const karigarCost = Math.max(0, Number(karigar_pkr) || 0);
  const finishingCost = Math.max(0, Number(finishing_pkr) || 0);
  const packagingCost = Math.max(0, Number(packaging_pkr) || 0);
  const inboundPickupCost = Math.max(0, Number(inbound_pickup_pkr) || 0);
  const adsCost = Math.max(0, Number(ads_pkr) || 0);
  const legacyExtra = Math.max(0, Number(extra_cost_pkr) || 0);

  const price = Math.max(0, Number(selling_price_pkr) || 0);
  const shipCharged = Math.max(0, Number(courier_charged_pkr) || 0);
  const shipActual = Math.max(0, Number(courier_actual_pkr) || 0);
  const shipSubsidy = Math.max(0, Number(shipping_subsidy_pkr) || 0);
  const retPct = Math.max(0, Math.min(50, Number(return_buffer_pct) || 0));
  const returnBuffer = Math.round(price * (retPct / 100));

  const customerPaysTotal = Math.round(price + shipCharged);
  const makingCost = Math.round(productCost + karigarCost + finishingCost + packagingCost + inboundPickupCost + legacyExtra);
  const totalCost = Math.round(makingCost + adsCost + shipActual + shipSubsidy + returnBuffer);

  const cardShare = payment_mode === 'wallet'
    ? 0
    : payment_mode === 'blended'
      ? Math.max(0, Math.min(100, Number(card_share_pct) || 70)) / 100
      : 1;
  const walletShare = 1 - cardShare;

  const computeGateway = (grossAmt) => {
    const baseCard = grossAmt * (card_fee_pct / 100) + (grossAmt > 0 ? card_fixed_pkr : 0);
    const baseWallet = grossAmt * (wallet_fee_pct / 100);
    const raw = baseCard * cardShare + baseWallet * walletShare;
    const fee = Math.round(raw * (1 + fee_fed_pct / 100));
    const st = Math.round(grossAmt * (sales_tax_wht_pct / 100));
    const it = Math.round(grossAmt * ((is_atl ? 1 : 2) / 100));
    return { fee, st, it, net: Math.round(grossAmt - fee - st - it) };
  };

  const gw = computeGateway(customerPaysTotal);
  const safepayFee = gw.fee;
  const salesTaxWht = gw.st;
  const incomeTaxWht = gw.it;
  const netBankCash = gw.net;
  const courierDiff = Math.round(shipCharged - shipActual);
  const netProfit = Math.round(netBankCash - totalCost);
  const netProfitIfOptOutCredit = Math.round(netProfit + incomeTaxWht);
  const marginPct = price > 0 ? Number(((netProfit / price) * 100).toFixed(1)) : 0;

  // Free-shipping simulation (customer pays Rs 0 shipping, seller absorbs full courier_actual_pkr)
  const gwFree = computeGateway(Math.round(price));
  const freeShippingNetProfit = Math.round(gwFree.net - totalCost);
  const freeShippingMarginPct = price > 0 ? Number(((freeShippingNetProfit / price) * 100).toFixed(1)) : 0;

  return {
    selling_price_pkr: Math.round(price),
    courier_charged_pkr: Math.round(shipCharged),
    courier_actual_pkr: Math.round(shipActual),
    courier_diff_pkr: courierDiff,
    customer_pays_total_pkr: customerPaysTotal,
    inbound_pickup_pkr: Math.round(inboundPickupCost),
    making_cost_pkr: makingCost,
    ads_pkr: Math.round(adsCost),
    return_buffer_pkr: returnBuffer,
    total_cost_pkr: totalCost,
    safepay_fee_pkr: safepayFee,
    sales_tax_wht_pkr: salesTaxWht,
    income_tax_wht_pkr: incomeTaxWht,
    net_bank_cash_pkr: netBankCash,
    net_profit_pkr: netProfit,
    net_profit_with_tax_credit_pkr: netProfitIfOptOutCredit,
    margin_pct: marginPct,
    free_shipping_net_profit_pkr: freeShippingNetProfit,
    free_shipping_margin_pct: freeShippingMarginPct,
  };
}

export function suggestSellingPrice({
  cost_pkr = 0,
  karigar_pkr = 0,
  finishing_pkr = 0,
  packaging_pkr = 0,
  inbound_pickup_pkr = 0,
  ads_pkr = 0,
  extra_cost_pkr = 0,
  courier_charged_pkr = 0,
  courier_actual_pkr = 0,
  shipping_subsidy_pkr = 0,
  return_buffer_pct = 0,
  target_margin_pct = 30,
  payment_mode = 'card',
  card_share_pct = 70,
  card_fee_pct = 2.9,
  card_fixed_pkr = 30,
  wallet_fee_pct = 1.5,
  is_atl = true,
  fee_fed_pct = 16,
  sales_tax_wht_pct = 2,
} = {}) {
  const shipCharged = Math.max(0, Number(courier_charged_pkr) || 0);
  const shipActual = Math.max(0, Number(courier_actual_pkr) || 0);
  const fixedCosts =
    Math.max(0, Number(cost_pkr) || 0) +
    Math.max(0, Number(karigar_pkr) || 0) +
    Math.max(0, Number(finishing_pkr) || 0) +
    Math.max(0, Number(packaging_pkr) || 0) +
    Math.max(0, Number(inbound_pickup_pkr) || 0) +
    Math.max(0, Number(ads_pkr) || 0) +
    Math.max(0, Number(extra_cost_pkr) || 0) +
    Math.max(0, Number(shipping_subsidy_pkr) || 0) +
    shipActual;

  const targetMargin = Math.min(85, Math.max(1, Number(target_margin_pct) || 30)) / 100;
  const retRate = Math.max(0, Math.min(50, Number(return_buffer_pct) || 0)) / 100;
  const cardShare = payment_mode === 'wallet'
    ? 0
    : payment_mode === 'blended'
      ? Math.max(0, Math.min(100, Number(card_share_pct) || 70)) / 100
      : 1;
  const walletShare = 1 - cardShare;

  const feeRate = ((card_fee_pct / 100) * cardShare + (wallet_fee_pct / 100) * walletShare) * (1 + fee_fed_pct / 100);
  const fixedFee = (card_fixed_pkr * cardShare) * (1 + fee_fed_pct / 100);
  const whtRate = (sales_tax_wht_pct / 100) + ((is_atl ? 1 : 2) / 100);
  const shipDeduction = shipCharged * (feeRate + whtRate);

  const denom = 1 - feeRate - whtRate - retRate - targetMargin;
  const numerator = fixedCosts + fixedFee + shipDeduction - shipCharged;
  if (denom <= 0.05) return Math.ceil(Math.max(0, numerator) / 0.1);
  const raw = Math.max(0, numerator) / denom;
  return Math.ceil(raw / 50) * 50;
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildKarigarVoucherHtml(expense, settings = DEFAULT_FINANCE_SETTINGS) {
  const s = normalizeFinanceSettings(settings);
  const nonce = generateCspNonce();
  const catLabel = (EXPENSE_CATEGORIES[expense.category] || EXPENSE_CATEGORIES.other).label;
  const amount = Math.round(Number(expense.amount_pkr) || 0);
  const deductiblePct = Number(expense.deductible_pct) || 100;
  const deductiblePkr = Math.round((amount * deductiblePct) / 100);
  const payLabel = {
    bank: 'Bank Transfer / Raast / IBFT',
    wallet: 'JazzCash / Easypaisa / Mobile Wallet',
    card: 'Business Debit / Credit Card',
    cash: 'Cash Payment',
  }[expense.payment_method] || expense.payment_method;

  return {
    nonce,
    html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="robots" content="noindex, nofollow" />
<title>Payment Voucher ${escapeHtml(expense.id)} — AASRA</title>
<style>
  @page { size: A4 portrait; margin: 16mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; color: #181615; margin: 0; padding: 20px; background: #f6f4ef; font-size: 13px; line-height: 1.5; }
  .sheet { max-width: 720px; margin: 0 auto; background: #fff; border: 1.5px solid #181615; padding: 24px 28px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #181615; padding-bottom: 12px; margin-bottom: 16px; }
  .brand { font-family: Georgia, serif; font-size: 22px; letter-spacing: 0.1em; font-weight: 700; }
  .sub { font-size: 11px; text-transform: uppercase; letter-spacing: 0.1em; color: #555; }
  .meta { text-align: right; font-size: 12px; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
  .box { border: 1px solid #ccc; padding: 10px 12px; }
  .lbl { font-size: 10px; text-transform: uppercase; letter-spacing: 0.08em; color: #666; font-weight: 700; margin-bottom: 3px; }
  .amt-box { background: #f8f6f2; border: 1.5px solid #181615; padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; margin-bottom: 18px; }
  .amt-val { font-size: 20px; font-weight: 800; }
  .sigs { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; margin-top: 38px; }
  .sig-line { border-top: 1px solid #181615; padding-top: 6px; font-size: 11px; color: #444; }
  .thumb { display: inline-block; width: 64px; height: 64px; border: 1px dashed #888; text-align: center; line-height: 64px; font-size: 10px; color: #777; margin-top: 8px; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .no-print { max-width: 720px; margin: 0 auto 12px; display: flex; justify-content: flex-end; gap: 8px; }
  .btn { background: #181615; color: #fff; border: none; padding: 8px 16px; border-radius: 6px; font-weight: 600; cursor: pointer; }
  @media print { body { background: #fff; padding: 0; } .no-print { display: none; } .sheet { border: 1.5px solid #000; } }
</style>
</head>
<body>
  <div class="no-print"><button type="button" id="print-voucher-btn" class="btn">Print Payment Voucher</button></div>
  <div class="sheet">
    <div class="head">
      <div>
        <div class="brand">AASRA</div>
        <div class="sub">Vendor / Karigar Expense &amp; Payment Voucher (FBR Record)</div>
        ${s.business_address ? `<div style="font-size:11px;color:#555;margin-top:4px;">${escapeHtml(s.business_address)}</div>` : ''}
        ${s.business_ntn ? `<div style="font-size:11px;color:#555;">Business NTN: <span class="mono">${escapeHtml(s.business_ntn)}</span></div>` : ''}
      </div>
      <div class="meta">
        <div class="lbl">Voucher Number</div>
        <div class="mono"><strong>${escapeHtml(expense.id)}</strong></div>
        <div class="lbl" style="margin-top:6px;">Payment Date</div>
        <div><strong>${escapeHtml(expense.expense_date)}</strong></div>
      </div>
    </div>

    <div class="grid">
      <div class="box">
        <div class="lbl">Paid To (Vendor / Karigar / Artisan)</div>
        <div style="font-size:15px;font-weight:700;">${escapeHtml(expense.vendor_name)}</div>
        <div style="margin-top:4px;">Tax ID Type: <strong>${escapeHtml(String(expense.vendor_tax_status || '').toUpperCase())}</strong></div>
        <div>CNIC / NTN: <span class="mono">${escapeHtml(expense.vendor_id_no || 'Not provided')}</span></div>
      </div>
      <div class="box">
        <div class="lbl">Payment Details</div>
        <div><strong>Category:</strong> ${escapeHtml(catLabel)}</div>
        <div><strong>Method:</strong> ${escapeHtml(payLabel)}</div>
        <div><strong>Bank / Ref #:</strong> <span class="mono">${escapeHtml(expense.payment_ref || '—')}</span></div>
        ${expense.order_id || expense.sku ? `<div><strong>Order / SKU:</strong> <span class="mono">${escapeHtml([expense.order_id, expense.sku].filter(Boolean).join(' · '))}</span></div>` : ''}
      </div>
    </div>

    <div class="box" style="margin-bottom:16px;">
      <div class="lbl">Work / Goods Description</div>
      <div>${escapeHtml(expense.description || catLabel)}</div>
    </div>

    <div class="amt-box">
      <div>
        <div class="lbl">Total Paid Amount</div>
        <div style="font-size:11px;color:#555;">FBR Deductible (${deductiblePct}%): Rs ${deductiblePkr.toLocaleString('en-PK')}</div>
      </div>
      <div class="amt-val">Rs ${amount.toLocaleString('en-PK')}</div>
    </div>

    <p style="font-size:11px;color:#555;">
      I confirm receipt of the above amount in full settlement for the stitching, embroidery, materials, or wholesale goods described above.
    </p>

    <div class="sigs">
      <div>
        <div class="thumb">Thumbprint</div>
        <div class="sig-line" style="margin-top:16px;">Recipient Signature / CNIC Verification</div>
      </div>
      <div style="display:flex;flex-direction:column;justify-content:flex-end;">
        <div class="sig-line">Authorized By (AASRA Owner / Proprietor)</div>
      </div>
    </div>
  </div>
  <script nonce="${nonce}">
    document.getElementById('print-voucher-btn')?.addEventListener('click', function () { window.print(); });
  </script>
</body>
</html>`,
  };
}

export function parseOrderItems(itemsJson) {
  let arr = [];
  try {
    arr = typeof itemsJson === 'string' ? JSON.parse(itemsJson || '[]') : Array.isArray(itemsJson) ? itemsJson : [];
  } catch {
    arr = [];
  }
  return Array.isArray(arr) ? arr : [];
}

/**
 * Matches exact SKU (e.g. AS-W101-M) or falls back to base SKU without trailing size (-XS/-S/-M/-L/-XL/-XXL).
 */
export function findCostingForSku(sku, costingsList = []) {
  const clean = String(sku || '').trim().toUpperCase();
  if (!clean) return null;
  const list = Array.isArray(costingsList) ? costingsList : Array.from(costingsList.values ? costingsList.values() : []);
  const exact = list.find((c) => String(c.sku || '').trim().toUpperCase() === clean);
  if (exact) return exact;
  const base = clean.replace(/-(XXS|XS|S|M|L|XL|XXL|2XL|3XL|FREE|STD|\d+)$/i, '');
  if (base && base !== clean) {
    const byBase = list.find((c) => String(c.sku || '').trim().toUpperCase() === base);
    if (byBase) return byBase;
  }
  return null;
}

/**
 * Computes true unit-economics profit for an individual order using Rate Sheet costings
 * and any imported Courier / Safepay reconciliation rows.
 */
export function computeOrderUnitProfit(order, costingsList = [], settings = DEFAULT_FINANCE_SETTINGS, reconEntries = []) {
  const items = parseOrderItems(order?.items);
  const estGw = estimateOrderGatewayAndTax(order, settings);

  const safepayRecon = reconEntries.find((r) => r.source === 'safepay' && r.order_id === order.id);
  const courierRecon = reconEntries.find((r) => r.source === 'courier' && r.order_id === order.id);

  const grossPaid = estGw.gross_pkr;
  const bankSettled = safepayRecon ? Number(safepayRecon.actual_pkr) : estGw.net_settled_pkr;
  const gatewayAndTaxCost = Math.max(0, grossPaid - bankSettled);

  let itemCostTotal = 0;
  let inboundTotal = 0;
  let adsTotal = 0;
  let returnReserveTotal = 0;
  let estimatedCourierFromRateSheet = 0;
  let matchedCount = 0;
  let unmatchedCount = 0;

  for (const it of items) {
    const qty = Math.max(1, Number(it.qty || it.quantity || 1));
    const unitPrice = Number(it.unit_price_pkr ?? it.price_pkr ?? it.price ?? 0);
    const c = findCostingForSku(it.sku || it.product_id, costingsList);
    if (c) {
      matchedCount += 1;
      const unitMaking =
        (Number(c.cost_pkr) || 0) +
        (Number(c.karigar_pkr) || 0) +
        (Number(c.finishing_pkr) || 0) +
        (Number(c.packaging_pkr) || 0);
      itemCostTotal += unitMaking * qty;
      inboundTotal += (Number(c.inbound_pickup_pkr) || 0) * qty;
      adsTotal += (Number(c.ads_pkr) || 0) * qty;
      returnReserveTotal += Math.round((unitPrice * ((Number(c.return_buffer_pct) || 0) / 100)) * qty);
      estimatedCourierFromRateSheet = Math.max(estimatedCourierFromRateSheet, Number(c.courier_actual_pkr) || 0);
    } else {
      unmatchedCount += 1;
    }
  }

  const shippingCollected = Math.max(0, Math.round(Number(order?.shipping_fee) || 0));
  const actualCourier = courierRecon
    ? Math.max(0, Number(courierRecon.actual_pkr) || 0)
    : (estimatedCourierFromRateSheet > 0 ? estimatedCourierFromRateSheet : shippingCollected);

  const totalOrderCosts = Math.round(itemCostTotal + inboundTotal + adsTotal + returnReserveTotal + actualCourier);
  const netProfit = Math.round(bankSettled - totalOrderCosts);
  const marginPct = grossPaid > 0 ? Number(((netProfit / grossPaid) * 100).toFixed(1)) : 0;
  const courierDiff = Math.round(shippingCollected - actualCourier);

  return {
    order_id: order.id,
    created_at: order.created_at,
    status: order.status,
    customer_name: order.customer_name || '',
    city: order.city || '',
    gross_pkr: grossPaid,
    shipping_collected_pkr: shippingCollected,
    discount_pkr: Math.max(0, Math.round(Number(order?.discount) || 0)),
    bank_settled_pkr: bankSettled,
    gateway_and_wht_pkr: gatewayAndTaxCost,
    item_cogs_pkr: Math.round(itemCostTotal + inboundTotal),
    ads_and_reserve_pkr: Math.round(adsTotal + returnReserveTotal),
    courier_actual_pkr: actualCourier,
    courier_diff_pkr: courierDiff,
    net_profit_pkr: netProfit,
    margin_pct: marginPct,
    costing_complete: unmatchedCount === 0 && matchedCount > 0,
    unmatched_skus: unmatchedCount,
    reconciled_safepay: Boolean(safepayRecon),
    reconciled_courier: Boolean(courierRecon),
  };
}

export function validateReceiptUpload({ filename = '', mime_type = '', data_base64 = '' }) {
  const b64 = String(data_base64 || '').replace(/^data:[^;]+;base64,/, '').replace(/\s+/g, '');
  if (!b64) return { ok: false, error: 'Receipt file data is empty' };
  let bytes;
  try {
    const bin = atob(b64);
    if (bin.length > MAX_RECEIPT_BYTES) {
      return { ok: false, error: 'Receipt exceeds 2 MB limit' };
    }
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch {
    return { ok: false, error: 'Invalid base64 receipt data' };
  }

  const isJpg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.length >= 4 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp =
    bytes.length >= 12 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  const isPdf = bytes.length >= 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;

  let detectedMime = '';
  if (isJpg) detectedMime = 'image/jpeg';
  else if (isPng) detectedMime = 'image/png';
  else if (isWebp) detectedMime = 'image/webp';
  else if (isPdf) detectedMime = 'application/pdf';
  else return { ok: false, error: 'Only JPG, PNG, WebP, or PDF receipts are allowed' };

  return {
    ok: true,
    filename: sanitizeString(String(filename || `receipt.${detectedMime === 'application/pdf' ? 'pdf' : 'jpg'}`), 120) || 'receipt',
    mime_type: detectedMime || mime_type,
    size_bytes: bytes.length,
    data_base64: b64,
  };
}

export function parseCsvRows(csvText = '') {
  const rows = [];
  const text = String(csvText || '').replace(/^\uFEFF/, '');
  let cur = [];
  let val = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        val += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        val += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      cur.push(val.trim());
      val = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      cur.push(val.trim());
      if (cur.some((c) => c !== '')) rows.push(cur);
      cur = [];
      val = '';
    } else {
      val += ch;
    }
  }
  if (val.length || cur.length) {
    cur.push(val.trim());
    if (cur.some((c) => c !== '')) rows.push(cur);
  }
  if (rows.length < 2) return [];

  const headers = rows[0].map((h) => h.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, ''));
  return rows.slice(1).map((cols) => {
    const obj = {};
    headers.forEach((h, idx) => {
      if (h) obj[h] = cols[idx] ?? '';
    });
    return obj;
  });
}

function pickField(row, candidates = []) {
  for (const key of candidates) {
    if (row[key] !== undefined && String(row[key]).trim() !== '') return String(row[key]).trim();
  }
  for (const [k, v] of Object.entries(row)) {
    if (candidates.some((c) => k.includes(c)) && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

function numVal(raw) {
  const n = Number(String(raw || '').replace(/[^0-9.\-]/g, ''));
  return Number.isFinite(n) ? Math.round(n) : 0;
}

export function reconcileCourierCsv(csvText, orders = [], costingsList = []) {
  const parsed = parseCsvRows(csvText);
  const byOrderId = new Map();
  const byTracking = new Map();
  for (const o of orders) {
    if (o.id) byOrderId.set(String(o.id).trim().toUpperCase(), o);
    if (o.tracking_number) byTracking.set(String(o.tracking_number).trim().toUpperCase(), o);
  }

  return parsed.map((row) => {
    const ref = pickField(row, ['order_reference', 'order_ref', 'order_id', 'booked_packet_order_id', 'order_reference_number', 'reference']);
    const tracking = pickField(row, ['tracking_number', 'tracking', 'cn_no', 'consignment_no', 'booked_packet_cn', 'airway_bill']);
    const actualCharges = numVal(pickField(row, ['total_charges', 'net_charges', 'shipping_charges', 'courier_charges', 'charges', 'freight', 'amount', 'bill']));
    const codCollected = numVal(pickField(row, ['cod_amount', 'booked_packet_collect_amount', 'cash_collected']));

    const order =
      (ref && byOrderId.get(ref.toUpperCase())) ||
      (tracking && byTracking.get(tracking.toUpperCase())) ||
      null;

    if (!order) {
      return {
        source: 'courier',
        order_id: ref || '',
        tracking_number: tracking || '',
        expected_pkr: 0,
        actual_pkr: actualCharges,
        variance_pkr: -actualCharges,
        flag: 'unmatched',
        detail: 'No matching AASRA order found',
      };
    }

    const items = parseOrderItems(order.items);
    let expectedCourier = Math.max(0, Math.round(Number(order.shipping_fee) || 0));
    for (const it of items) {
      const c = findCostingForSku(it.sku || it.product_id, costingsList);
      if (c && Number(c.courier_actual_pkr) > 0) {
        expectedCourier = Math.max(expectedCourier, Math.round(Number(c.courier_actual_pkr)));
      }
    }

    const variance = expectedCourier - actualCharges;
    let flag = 'ok';
    const notes = [];
    if (codCollected > 0 && order.payment_type !== 'cod') {
      flag = 'cod_mismatch';
      notes.push(`Prepaid order shows COD Rs ${codCollected} on courier sheet`);
    } else if (variance < -20) {
      flag = 'overcharged';
      notes.push(`Courier billed Rs ${Math.abs(variance)} more than expected (Rs ${expectedCourier})`);
    }
    return {
      source: 'courier',
      order_id: order.id,
      tracking_number: tracking || order.tracking_number || '',
      expected_pkr: expectedCourier,
      actual_pkr: actualCharges,
      variance_pkr: variance,
      flag,
      detail: notes.join('; ') || 'Matches expected courier slab',
    };
  });
}

export function reconcileSafepayCsv(csvText, orders = [], settings = DEFAULT_FINANCE_SETTINGS) {
  const parsed = parseCsvRows(csvText);
  const byOrderId = new Map();
  for (const o of orders) {
    if (o.id) byOrderId.set(String(o.id).trim().toUpperCase(), o);
  }

  return parsed.map((row) => {
    const ref = pickField(row, ['order_id', 'order_reference', 'merchant_reference', 'reference', 'order']);
    const tracker = pickField(row, ['tracker', 'transaction_id', 'safepay_id']);
    const grossCsv = numVal(pickField(row, ['transaction_amount', 'gross_amount', 'amount', 'gross']));
    const netCsv = numVal(pickField(row, ['net_merchant_payment', 'net_settlement', 'net_amount', 'settled_amount', 'net_payout', 'net']));

    const order = ref ? byOrderId.get(ref.toUpperCase()) : null;
    if (!order) {
      return {
        source: 'safepay',
        order_id: ref || '',
        tracking_number: tracker || '',
        expected_pkr: 0,
        actual_pkr: netCsv,
        variance_pkr: 0,
        flag: 'unmatched',
        detail: 'No matching AASRA order found',
      };
    }

    const est = estimateOrderGatewayAndTax(order, settings);
    const actualSettled = netCsv > 0 ? netCsv : grossCsv;
    const variance = actualSettled - est.net_settled_pkr;
    const flag = variance < -25 ? 'under_settled' : 'ok';
    return {
      source: 'safepay',
      order_id: order.id,
      tracking_number: tracker || '',
      expected_pkr: est.net_settled_pkr,
      actual_pkr: actualSettled,
      variance_pkr: variance,
      flag,
      detail:
        flag === 'under_settled'
          ? `Settled Rs ${Math.abs(variance)} less than estimated (check MDR/WHT)`
          : 'Within expected Safepay MDR + WHT range',
    };
  });
}

