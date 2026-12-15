/**
 * Founder Finance, Expense / Karigar Vouchers & FBR Tax Ledger API:
 *   GET    /api/admin/finance                     -> JSON ledger, profit summary, WHT estimates & settings
 *   GET    /api/admin/finance?voucher_id=...      -> Printable Karigar / Vendor Payment Voucher (HTML)
 *   GET    /api/admin/finance?format=csv&report=expenses|sales_tax -> FBR CSV export
 *   POST   /api/admin/finance                     -> add_expense | delete_expense | save_settings
 *   DELETE /api/admin/finance?id=...              -> delete expense
 */

import {
  requireAdminAuth,
  jsonResponse,
  errorResponse,
} from '../../lib/admin-auth.js';
import { sanitizeString } from '../../lib/validation.js';
import { recordAuditEvent } from '../../lib/security.js';
import {
  EXPENSE_CATEGORIES,
  VALID_PAYMENT_METHODS,
  VALID_TAX_STATUSES,
  buildKarigarVoucherHtml,
  calculatePricingBreakdown,
  computeDeductibleInfo,
  ensureFinanceTables,
  estimateOrderGatewayAndTax,
  getFinanceSettings,
  saveFinanceSettings,
} from '../../lib/finance.js';

function newExpenseId() {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `VCH-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${hex.toUpperCase()}`;
}

function resolveDateRange(url) {
  const period = (url.searchParams.get('period') || 'this_month').trim();
  const now = new Date();
  const yyyy = now.getUTCFullYear();
  const mm = now.getUTCMonth(); // 0-based
  const pad = (n) => String(n).padStart(2, '0');
  const today = `${yyyy}-${pad(mm + 1)}-${pad(now.getUTCDate())}`;

  if (period === 'all') {
    return { period, fromDate: '2000-01-01', toDate: '2099-12-31' };
  }
  if (period === 'last_30d') {
    const start = new Date(now.getTime() - 29 * 86400_000).toISOString().slice(0, 10);
    return { period, fromDate: start, toDate: today };
  }
  if (period === 'last_month') {
    const prev = new Date(Date.UTC(yyyy, mm - 1, 1));
    const end = new Date(Date.UTC(yyyy, mm, 0));
    return {
      period,
      fromDate: prev.toISOString().slice(0, 10),
      toDate: end.toISOString().slice(0, 10),
    };
  }
  if (period === 'fy_current') {
    // Pakistan fiscal / tax year runs July 1 -> June 30
    const fyStartYear = mm >= 6 ? yyyy : yyyy - 1;
    return {
      period,
      fromDate: `${fyStartYear}-07-01`,
      toDate: `${fyStartYear + 1}-06-30`,
    };
  }
  if (period === 'custom') {
    const f = (url.searchParams.get('from') || '').trim();
    const t = (url.searchParams.get('to') || '').trim();
    const valid = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);
    return {
      period: 'custom',
      fromDate: valid(f) ? f : `${yyyy}-${pad(mm + 1)}-01`,
      toDate: valid(t) ? t : today,
    };
  }
  return {
    period: 'this_month',
    fromDate: `${yyyy}-${pad(mm + 1)}-01`,
    toDate: today,
  };
}

function csvCell(v, neutralizeFormula = false) {
  let s = String(v ?? '');
  if (neutralizeFormula && /^[=+\-@\t\r]/.test(s)) {
    s = `'${s}`;
  }
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

export async function onRequestGet({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureFinanceTables(env.DB);
  const url = new URL(request.url);
  const settings = await getFinanceSettings(env.DB);

  // Printable Karigar / Vendor Payment Voucher
  const voucherId = (url.searchParams.get('voucher_id') || '').trim();
  if (voucherId) {
    const exp = await env.DB.prepare('SELECT * FROM business_expenses WHERE id = ?').bind(voucherId).first();
    if (!exp) return errorResponse('voucher not found', 404, 'not_found');
    const { html, nonce } = buildKarigarVoucherHtml(exp, settings);
    return new Response(html, {
      status: 200,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'self';`,
      },
    });
  }

  const { period, fromDate, toDate } = resolveDateRange(url);
  const fromIso = `${fromDate}T00:00:00.000Z`;
  const toIso = `${toDate}T23:59:59.999Z`;

  const [ordersRes, expensesRes, costingsRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, status, subtotal, shipping_fee, discount, total, payment_type, coupon_code, customer_name, city, created_at
       FROM orders
       WHERE status IN ('paid', 'packed', 'shipped', 'delivered')
         AND created_at >= ? AND created_at <= ?
       ORDER BY created_at DESC LIMIT 1000`
    ).bind(fromIso, toIso).all(),
    env.DB.prepare(
      `SELECT * FROM business_expenses
       WHERE expense_date >= ? AND expense_date <= ?
       ORDER BY expense_date DESC, created_at DESC LIMIT 1000`
    ).bind(fromDate, toDate).all(),
    env.DB.prepare('SELECT * FROM product_costings ORDER BY updated_at DESC LIMIT 500').all().catch(() => ({ results: [] })),
  ]);

  const paidOrders = (ordersRes && ordersRes.results) || [];
  const expenses = (expensesRes && expensesRes.results) || [];
  const costings = (costingsRes && costingsRes.results) || [];

  const format = (url.searchParams.get('format') || '').trim().toLowerCase();
  if (format === 'csv') {
    const report = (url.searchParams.get('report') || 'expenses').trim();
    const lines = [];
    if (report === 'costings') {
      lines.push('SKU,Product Name,Sourcing,Material/Wholesale (PKR),Karigar (PKR),Finishing (PKR),Packaging (PKR),Ads CPA (PKR),Delivery Charged (PKR),Actual Courier Bill (PKR),Courier Variance (PKR),Return Buffer %,Vendor Tax,Selling Price (PKR),Net Profit (PKR),Margin %,Updated At');
      for (const c of costings) {
        const shipDiff = (Number(c.courier_charged_pkr) || 0) - (Number(c.courier_actual_pkr) || 0);
        lines.push([
          csvCell(c.sku, true),
          csvCell(c.product_name, true),
          csvCell(c.sourcing_type),
          csvCell(c.cost_pkr),
          csvCell(c.karigar_pkr),
          csvCell(c.finishing_pkr),
          csvCell(c.packaging_pkr),
          csvCell(c.ads_pkr),
          csvCell(c.courier_charged_pkr),
          csvCell(c.courier_actual_pkr),
          csvCell(shipDiff),
          csvCell(c.return_buffer_pct),
          csvCell(c.vendor_tax_status),
          csvCell(c.selling_price_pkr),
          csvCell(c.net_profit_pkr),
          csvCell(`${c.margin_pct}%`),
          csvCell(c.updated_at),
        ].join(','));
      }
    } else if (report === 'sales_tax') {
      lines.push('Order ID,Date,Status,Customer,City,Subtotal (PKR),Shipping (PKR),Discount (PKR),Gross Paid (PKR),Est Safepay Fee+FED (PKR),FBR Sales Tax WHT 2% (PKR),FBR Income Tax Credit (PKR),Est Net Bank Settlement (PKR)');
      for (const o of paidOrders) {
        const est = estimateOrderGatewayAndTax(o, settings);
        lines.push([
          csvCell(o.id),
          csvCell(String(o.created_at || '').slice(0, 10)),
          csvCell(o.status),
          csvCell(o.customer_name, true),
          csvCell(o.city, true),
          csvCell(o.subtotal),
          csvCell(o.shipping_fee),
          csvCell(o.discount),
          csvCell(est.gross_pkr),
          csvCell(est.safepay_fee_pkr),
          csvCell(est.sales_tax_wht_pkr),
          csvCell(est.income_tax_wht_pkr),
          csvCell(est.net_settled_pkr),
        ].join(','));
      }
    } else {
      lines.push('Voucher ID,Date,Category,Vendor / Karigar,Tax ID Type,CNIC / NTN,Payment Method,Bank / Ref #,Description,Paid Amount (PKR),FBR Deductible %,FBR Deductible (PKR),Order ID,SKU');
      for (const e of expenses) {
        const amt = Math.round(Number(e.amount_pkr) || 0);
        const pct = Number(e.deductible_pct) || 100;
        const ded = Math.round((amt * pct) / 100);
        lines.push([
          csvCell(e.id),
          csvCell(e.expense_date),
          csvCell((EXPENSE_CATEGORIES[e.category] || EXPENSE_CATEGORIES.other).label),
          csvCell(e.vendor_name, true),
          csvCell(e.vendor_tax_status),
          csvCell(e.vendor_id_no, true),
          csvCell(e.payment_method),
          csvCell(e.payment_ref, true),
          csvCell(e.description, true),
          csvCell(amt),
          csvCell(`${pct}%`),
          csvCell(ded),
          csvCell(e.order_id, true),
          csvCell(e.sku, true),
        ].join(','));
      }
    }
    return new Response(lines.join('\r\n') + '\r\n', {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="aasra-fbr-${report}-${fromDate}-to-${toDate}.csv"`,
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }

  let grossSalesPkr = 0;
  let shippingCollectedPkr = 0;
  let estSafepayFeesPkr = 0;
  let estSalesTaxWhtPkr = 0;
  let estIncomeTaxWhtPkr = 0;
  let estNetSettledPkr = 0;

  for (const o of paidOrders) {
    const est = estimateOrderGatewayAndTax(o, settings);
    grossSalesPkr += est.gross_pkr;
    shippingCollectedPkr += Math.max(0, Math.round(Number(o.shipping_fee) || 0));
    estSafepayFeesPkr += est.safepay_fee_pkr;
    estSalesTaxWhtPkr += est.sales_tax_wht_pkr;
    estIncomeTaxWhtPkr += est.income_tax_wht_pkr;
    estNetSettledPkr += est.net_settled_pkr;
  }

  let totalExpensesPkr = 0;
  let deductibleExpensesPkr = 0;
  let cashWarningCount = 0;
  const byCategory = {};

  for (const e of expenses) {
    const amt = Math.max(0, Math.round(Number(e.amount_pkr) || 0));
    const pct = Math.max(0, Math.min(100, Number(e.deductible_pct) || 100));
    const ded = Math.round((amt * pct) / 100);
    totalExpensesPkr += amt;
    deductibleExpensesPkr += ded;
    if (e.payment_method === 'cash' && amt > 25000) cashWarningCount++;
    byCategory[e.category] = (byCategory[e.category] || 0) + amt;
  }

  const netCashProfitPkr = grossSalesPkr - estSafepayFeesPkr - estSalesTaxWhtPkr - totalExpensesPkr;
  const realTaxableProfitPkr = grossSalesPkr - estSafepayFeesPkr - estSalesTaxWhtPkr - deductibleExpensesPkr;
  const profitMarginPct = grossSalesPkr > 0 ? Number(((netCashProfitPkr / grossSalesPkr) * 100).toFixed(1)) : 0;

  return jsonResponse({
    ok: true,
    period,
    range: { from: fromDate, to: toDate },
    summary: {
      paid_orders_count: paidOrders.length,
      gross_sales_pkr: grossSalesPkr,
      shipping_collected_pkr: shippingCollectedPkr,
      est_safepay_fees_pkr: estSafepayFeesPkr,
      est_sales_tax_wht_pkr: estSalesTaxWhtPkr,
      est_income_tax_wht_pkr: estIncomeTaxWhtPkr,
      income_tax_rate_pct: settings.is_atl ? 1 : 2,
      est_net_bank_settled_pkr: estNetSettledPkr,
      total_expenses_pkr: totalExpensesPkr,
      deductible_expenses_pkr: deductibleExpensesPkr,
      net_profit_pkr: netCashProfitPkr,
      real_taxable_profit_pkr: realTaxableProfitPkr,
      profit_margin_pct: profitMarginPct,
      cash_warning_count: cashWarningCount,
      by_category: byCategory,
    },
    expenses,
    costings,
    settings,
    categories: EXPENSE_CATEGORIES,
  });
}

export async function onRequestPost({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureFinanceTables(env.DB);
  let body;
  try {
    body = await request.json();
  } catch {
    return errorResponse('invalid JSON body', 400, 'invalid_json');
  }

  const action = String(body?.action || '').trim();

  if (action === 'save_settings') {
    const saved = await saveFinanceSettings(env.DB, body.settings || body);
    await recordAuditEvent(env.DB, request, 'finance_settings_updated', `atl=${saved.is_atl}`);
    return jsonResponse({ ok: true, settings: saved });
  }

  if (action === 'delete_expense') {
    const id = sanitizeString(String(body.id || ''), 80);
    if (!id) return errorResponse('expense id is required', 400, 'missing_id');
    await env.DB.prepare('DELETE FROM business_expenses WHERE id = ?').bind(id).run();
    await recordAuditEvent(env.DB, request, 'finance_expense_deleted', id);
    return jsonResponse({ ok: true, deleted: id });
  }

  if (action === 'save_costing') {
    const sku = sanitizeString(String(body.sku || ''), 80);
    const productName = sanitizeString(String(body.product_name || ''), 140);
    if (!sku || !productName) return errorResponse('sku and product_name are required', 400, 'missing_fields');
    const settings = await getFinanceSettings(env.DB);
    const sourcingType = body.sourcing_type === 'wholesale' ? 'wholesale' : 'inhouse';
    const vendorTaxStatus = VALID_TAX_STATUSES.includes(body.vendor_tax_status) ? body.vendor_tax_status : 'cnic';
    const paymentMode = ['card', 'wallet', 'blended'].includes(body.payment_mode) ? body.payment_mode : 'card';
    const num = (v) => Math.max(0, Math.round(Number(v) || 0));
    const costPkr = num(body.cost_pkr);
    const karigarPkr = num(body.karigar_pkr);
    const finishingPkr = num(body.finishing_pkr);
    const packagingPkr = num(body.packaging_pkr);
    const adsPkr = num(body.ads_pkr);
    const courierChargedPkr = num(body.courier_charged_pkr);
    const courierActualPkr = num(body.courier_actual_pkr);
    const returnBufferPct = Math.max(0, Math.min(50, Number(body.return_buffer_pct) || 0));
    const sellingPricePkr = num(body.selling_price_pkr);
    const notes = sanitizeString(String(body.notes || ''), 240);

    const calc = calculatePricingBreakdown({
      cost_pkr: costPkr,
      karigar_pkr: karigarPkr,
      finishing_pkr: finishingPkr,
      packaging_pkr: packagingPkr,
      ads_pkr: adsPkr,
      courier_charged_pkr: courierChargedPkr,
      courier_actual_pkr: courierActualPkr,
      return_buffer_pct: returnBufferPct,
      selling_price_pkr: sellingPricePkr,
      payment_mode: paymentMode,
      card_share_pct: settings.card_share_pct,
      card_fee_pct: settings.card_fee_pct,
      card_fixed_pkr: settings.card_fixed_pkr,
      wallet_fee_pct: settings.wallet_fee_pct,
      is_atl: settings.is_atl,
      fee_fed_pct: settings.fee_fed_pct,
      sales_tax_wht_pct: settings.sales_tax_wht_pct,
    });

    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO product_costings
        (sku, product_name, sourcing_type, cost_pkr, karigar_pkr, finishing_pkr, packaging_pkr,
         ads_pkr, courier_charged_pkr, courier_actual_pkr, return_buffer_pct, vendor_tax_status,
         selling_price_pkr, net_profit_pkr, margin_pct, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku) DO UPDATE SET
         product_name = excluded.product_name,
         sourcing_type = excluded.sourcing_type,
         cost_pkr = excluded.cost_pkr,
         karigar_pkr = excluded.karigar_pkr,
         finishing_pkr = excluded.finishing_pkr,
         packaging_pkr = excluded.packaging_pkr,
         ads_pkr = excluded.ads_pkr,
         courier_charged_pkr = excluded.courier_charged_pkr,
         courier_actual_pkr = excluded.courier_actual_pkr,
         return_buffer_pct = excluded.return_buffer_pct,
         vendor_tax_status = excluded.vendor_tax_status,
         selling_price_pkr = excluded.selling_price_pkr,
         net_profit_pkr = excluded.net_profit_pkr,
         margin_pct = excluded.margin_pct,
         notes = excluded.notes,
         updated_at = excluded.updated_at`
    ).bind(
      sku, productName, sourcingType, costPkr, karigarPkr, finishingPkr, packagingPkr,
      adsPkr, courierChargedPkr, courierActualPkr, returnBufferPct, vendorTaxStatus,
      sellingPricePkr, calc.net_profit_pkr, calc.margin_pct, notes, now
    ).run();

    await recordAuditEvent(env.DB, request, 'finance_costing_saved', `${sku} Rs ${sellingPricePkr}`);
    const saved = await env.DB.prepare('SELECT * FROM product_costings WHERE sku = ?').bind(sku).first();
    return jsonResponse({ ok: true, costing: saved, breakdown: calc });
  }

  if (action === 'delete_costing') {
    const sku = sanitizeString(String(body.sku || ''), 80);
    if (!sku) return errorResponse('sku is required', 400, 'missing_sku');
    await env.DB.prepare('DELETE FROM product_costings WHERE sku = ?').bind(sku).run();
    await recordAuditEvent(env.DB, request, 'finance_costing_deleted', sku);
    return jsonResponse({ ok: true, deleted: sku });
  }

  if (action === 'add_expense') {
    const expenseDate = /^\d{4}-\d{2}-\d{2}$/.test(String(body.expense_date || '').trim())
      ? String(body.expense_date).trim()
      : new Date().toISOString().slice(0, 10);
    const category = EXPENSE_CATEGORIES[body.category] ? body.category : 'other';
    const vendorName = sanitizeString(String(body.vendor_name || ''), 120);
    const vendorTaxStatus = VALID_TAX_STATUSES.includes(body.vendor_tax_status) ? body.vendor_tax_status : 'cnic';
    const vendorIdNo = sanitizeString(String(body.vendor_id_no || ''), 40);
    const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : 'bank';
    const paymentRef = sanitizeString(String(body.payment_ref || ''), 100);
    const description = sanitizeString(String(body.description || ''), 300);
    const amountPkr = Math.round(Number(body.amount_pkr) || 0);
    const orderId = sanitizeString(String(body.order_id || ''), 60);
    const sku = sanitizeString(String(body.sku || ''), 60);
    const receiptUrl = sanitizeString(String(body.receipt_url || ''), 300);

    if (!vendorName) return errorResponse('vendor or worker name is required', 400, 'missing_vendor');
    if (amountPkr <= 0 || amountPkr > 100_000_000) {
      return errorResponse('amount_pkr must be a positive number', 400, 'invalid_amount');
    }

    const deductInfo = computeDeductibleInfo({
      category,
      vendor_tax_status: vendorTaxStatus,
      payment_method: paymentMethod,
      amount_pkr: amountPkr,
    });

    const id = newExpenseId();
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO business_expenses
        (id, expense_date, category, vendor_name, vendor_tax_status, vendor_id_no,
         payment_method, payment_ref, description, amount_pkr, deductible_pct,
         order_id, sku, receipt_url, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      id, expenseDate, category, vendorName, vendorTaxStatus, vendorIdNo,
      paymentMethod, paymentRef, description, amountPkr, deductInfo.deductible_pct,
      orderId, sku, receiptUrl, now, now
    ).run();

    await recordAuditEvent(env.DB, request, 'finance_expense_added', `${id} Rs ${amountPkr} (${category})`);
    const created = await env.DB.prepare('SELECT * FROM business_expenses WHERE id = ?').bind(id).first();
    return jsonResponse({ ok: true, expense: created, deductibility: deductInfo });
  }

  return errorResponse('unknown finance action', 400, 'invalid_action');
}

export async function onRequestDelete({ request, env }) {
  const auth = await requireAdminAuth(request, env);
  if (!auth.ok) return auth.response;

  await ensureFinanceTables(env.DB);
  const url = new URL(request.url);
  const id = sanitizeString(String(url.searchParams.get('id') || ''), 80);
  if (!id) return errorResponse('expense id is required', 400, 'missing_id');

  await env.DB.prepare('DELETE FROM business_expenses WHERE id = ?').bind(id).run();
  await recordAuditEvent(env.DB, request, 'finance_expense_deleted', id);
  return jsonResponse({ ok: true, deleted: id });
}
