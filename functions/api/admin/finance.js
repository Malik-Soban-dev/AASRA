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
  VALID_SOURCING_STATUSES,
  VALID_TAX_STATUSES,
  buildKarigarVoucherHtml,
  calculatePricingBreakdown,
  computeDeductibleInfo,
  computeOrderUnitProfit,
  ensureFinanceTables,
  estimateOrderGatewayAndTax,
  findCostingForSku,
  getFinanceSettings,
  parseOrderItems,
  reconcileCourierCsv,
  reconcileSafepayCsv,
  saveFinanceSettings,
  validateReceiptUpload,
} from '../../lib/finance.js';

function newShortId(prefix) {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${prefix}-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${hex.toUpperCase()}`;
}

function newExpenseId() {
  return newShortId('VCH');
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

  // Private Admin-Only Receipt / Raast Screenshot download
  const receiptId = (url.searchParams.get('receipt_id') || '').trim();
  if (receiptId) {
    const rcp = await env.DB.prepare('SELECT filename, mime_type, data_base64 FROM expense_receipts WHERE id = ?').bind(receiptId).first();
    if (!rcp) return errorResponse('receipt not found', 404, 'not_found');
    const bin = atob(rcp.data_base64 || '');
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Response(bytes, {
      status: 200,
      headers: {
        'Content-Type': rcp.mime_type || 'application/octet-stream',
        'Content-Disposition': `inline; filename="${String(rcp.filename || 'receipt').replace(/"/g, '')}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Robots-Tag': 'noindex, nofollow',
        'Content-Security-Policy': "default-src 'none'; sandbox",
      },
    });
  }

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

  const [ordersRes, activeQueueOrdersRes, expensesRes, costingsRes, vendorsRes, sourcingRes, reconRes] = await Promise.all([
    env.DB.prepare(
      `SELECT id, status, subtotal, shipping_fee, discount, total, payment_type, coupon_code, customer_name, city, tracking_number, items, created_at
       FROM orders
       WHERE status IN ('paid', 'packed', 'shipped', 'delivered')
         AND created_at >= ? AND created_at <= ?
       ORDER BY created_at DESC LIMIT 1000`
    ).bind(fromIso, toIso).all(),
    env.DB.prepare(
      `SELECT id, status, customer_name, city, items, created_at
       FROM orders
       WHERE status IN ('paid', 'packed')
       ORDER BY created_at ASC LIMIT 500`
    ).all().catch(() => ({ results: [] })),
    env.DB.prepare(
      `SELECT * FROM business_expenses
       WHERE expense_date >= ? AND expense_date <= ?
       ORDER BY expense_date DESC, created_at DESC LIMIT 1000`
    ).bind(fromDate, toDate).all(),
    env.DB.prepare('SELECT * FROM product_costings ORDER BY updated_at DESC LIMIT 500').all().catch(() => ({ results: [] })),
    env.DB.prepare('SELECT * FROM vendors ORDER BY name ASC LIMIT 300').all().catch(() => ({ results: [] })),
    env.DB.prepare('SELECT * FROM order_sourcing ORDER BY updated_at DESC LIMIT 1000').all().catch(() => ({ results: [] })),
    env.DB.prepare('SELECT * FROM reconciliation_entries ORDER BY created_at DESC LIMIT 500').all().catch(() => ({ results: [] })),
  ]);

  const paidOrders = (ordersRes && ordersRes.results) || [];
  const activeQueueOrders = (activeQueueOrdersRes && activeQueueOrdersRes.results) || [];
  const expenses = (expensesRes && expensesRes.results) || [];
  const costings = (costingsRes && costingsRes.results) || [];
  const vendors = (vendorsRes && vendorsRes.results) || [];
  const sourcingRows = (sourcingRes && sourcingRes.results) || [];
  const reconciliations = (reconRes && reconRes.results) || [];

  const vendorById = new Map(vendors.map((v) => [v.id, v]));
  const sourcingByKey = new Map(sourcingRows.map((s) => [s.id, s]));

  // Build Daily Buy-on-Order Sourcing Queue across all unshipped (paid/packed) orders
  const sourcingQueue = [];
  let cashFloatNeededPkr = 0;
  let toBuyItemsCount = 0;

  for (const ord of activeQueueOrders) {
    const items = parseOrderItems(ord.items);
    for (const it of items) {
      const sku = String(it.sku || it.product_id || '').trim() || 'UNKNOWN';
      const qty = Math.max(1, Number(it.qty || it.quantity || 1));
      const key = `SRC-${ord.id}::${sku}`;
      const saved = sourcingByKey.get(key);
      const costing = findCostingForSku(sku, costings);
      const vendorId = saved?.vendor_id || costing?.vendor_id || '';
      const vendor = vendorById.get(vendorId) || null;
      const vendorName = saved?.vendor_name || vendor?.name || costing?.vendor_name || '';
      const vendorSku = saved?.vendor_sku || costing?.vendor_sku || '';
      const wholesalePkr = saved ? Number(saved.wholesale_cost_pkr) || 0 : Number(costing?.cost_pkr) || 0;
      const inboundPkr = saved ? Number(saved.inbound_pickup_pkr) || 0 : Number(costing?.inbound_pickup_pkr) || 0;
      const status = saved?.status || 'to_buy';
      const rowTotalNeed = (wholesalePkr + inboundPkr) * qty;
      if (status === 'to_buy') {
        toBuyItemsCount += qty;
        cashFloatNeededPkr += rowTotalNeed;
      }
      sourcingQueue.push({
        id: key,
        order_id: ord.id,
        order_status: ord.status,
        order_date: String(ord.created_at || '').slice(0, 10),
        customer_name: ord.customer_name || '',
        city: ord.city || '',
        sku,
        product_name: saved?.product_name || it.name || costing?.product_name || sku,
        qty,
        vendor_id: vendorId,
        vendor_name: vendorName,
        vendor_whatsapp: vendor?.whatsapp || '',
        vendor_payment_method: vendor?.payment_method || 'bank',
        vendor_payment_account: vendor?.payment_account || '',
        vendor_tax_status: vendor?.tax_status || costing?.vendor_tax_status || 'cnic',
        vendor_tax_id_no: vendor?.tax_id_no || '',
        vendor_sku: vendorSku,
        wholesale_cost_pkr: wholesalePkr,
        inbound_pickup_pkr: inboundPkr,
        total_need_pkr: rowTotalNeed,
        status,
        expense_id: saved?.expense_id || '',
        notes: saved?.notes || '',
      });
    }
  }

  // Order-Level True Profit (Addition C)
  const orderProfits = paidOrders.map((o) => computeOrderUnitProfit(o, costings, settings, reconciliations));
  const unitProfitTotalPkr = orderProfits.reduce((acc, p) => acc + (p.net_profit_pkr || 0), 0);
  const uncostedOrdersCount = orderProfits.filter((p) => !p.costing_complete).length;
  const courierOverchargeCount = reconciliations.filter((r) => r.source === 'courier' && (r.flag === 'overcharged' || r.flag === 'cod_mismatch')).length;

  const format = (url.searchParams.get('format') || '').trim().toLowerCase();
  if (format === 'csv') {
    const report = (url.searchParams.get('report') || 'expenses').trim();
    const lines = [];
    if (report === 'costings') {
      lines.push('SKU,Product Name,Sourcing,Vendor Name,Vendor SKU,Material/Wholesale (PKR),Inbound Pickup (PKR),Karigar (PKR),Finishing/QC (PKR),Packaging (PKR),Ads CPA (PKR),Delivery Charged (PKR),Actual Courier Bill (PKR),Courier Variance (PKR),Return Buffer %,Vendor Tax,Selling Price (PKR),Net Profit (PKR),Margin %,Updated At');
      for (const c of costings) {
        const shipDiff = (Number(c.courier_charged_pkr) || 0) - (Number(c.courier_actual_pkr) || 0);
        lines.push([
          csvCell(c.sku, true),
          csvCell(c.product_name, true),
          csvCell(c.sourcing_type),
          csvCell(c.vendor_name || '', true),
          csvCell(c.vendor_sku || '', true),
          csvCell(c.cost_pkr),
          csvCell(c.inbound_pickup_pkr || 0),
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
    } else if (report === 'orders_profit') {
      lines.push('Order ID,Date,Status,Customer,City,Gross Paid (PKR),Bank Settled (PKR),Safepay+WHT (PKR),Matched Vendor COGS+Pickup (PKR),Ads+Return Reserve (PKR),Courier Bill (PKR),Courier Diff (PKR),True Net Profit (PKR),Margin %,Costing Complete');
      for (const op of orderProfits) {
        lines.push([
          csvCell(op.order_id),
          csvCell(String(op.created_at || '').slice(0, 10)),
          csvCell(op.status),
          csvCell(op.customer_name, true),
          csvCell(op.city, true),
          csvCell(op.gross_pkr),
          csvCell(op.bank_settled_pkr),
          csvCell(op.gateway_and_wht_pkr),
          csvCell(op.item_cogs_pkr),
          csvCell(op.ads_and_reserve_pkr),
          csvCell(op.courier_actual_pkr),
          csvCell(op.courier_diff_pkr),
          csvCell(op.net_profit_pkr),
          csvCell(`${op.margin_pct}%`),
          csvCell(op.costing_complete ? 'Yes' : 'Needs SKU Cost'),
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
      cash_float_needed_pkr: cashFloatNeededPkr,
      to_buy_items_count: toBuyItemsCount,
      unit_profit_total_pkr: unitProfitTotalPkr,
      uncosted_orders_count: uncostedOrdersCount,
      courier_overcharge_count: courierOverchargeCount,
    },
    expenses,
    costings,
    vendors,
    sourcing_queue: sourcingQueue,
    order_profits: orderProfits,
    reconciliations,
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

  if (action === 'save_vendor') {
    const name = sanitizeString(String(body.name || ''), 120);
    if (!name) return errorResponse('vendor name is required', 400, 'missing_vendor_name');
    const id = sanitizeString(String(body.id || ''), 60) || newShortId('VND');
    const contactName = sanitizeString(String(body.contact_name || ''), 100);
    const whatsapp = sanitizeString(String(body.whatsapp || ''), 40);
    const cityMarket = sanitizeString(String(body.city_market || ''), 100);
    const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method) ? body.payment_method : 'bank';
    const paymentAccount = sanitizeString(String(body.payment_account || ''), 120);
    const taxStatus = VALID_TAX_STATUSES.includes(body.tax_status) ? body.tax_status : 'cnic';
    const taxIdNo = sanitizeString(String(body.tax_id_no || ''), 40);
    const swapPolicy = sanitizeString(String(body.swap_policy || ''), 160);
    const leadDays = Math.max(0, Math.min(30, Math.round(Number(body.lead_days) || 1)));
    const notes = sanitizeString(String(body.notes || ''), 240);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO vendors
        (id, name, contact_name, whatsapp, city_market, payment_method, payment_account,
         tax_status, tax_id_no, swap_policy, lead_days, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         contact_name = excluded.contact_name,
         whatsapp = excluded.whatsapp,
         city_market = excluded.city_market,
         payment_method = excluded.payment_method,
         payment_account = excluded.payment_account,
         tax_status = excluded.tax_status,
         tax_id_no = excluded.tax_id_no,
         swap_policy = excluded.swap_policy,
         lead_days = excluded.lead_days,
         notes = excluded.notes,
         updated_at = excluded.updated_at`
    ).bind(
      id, name, contactName, whatsapp, cityMarket, paymentMethod, paymentAccount,
      taxStatus, taxIdNo, swapPolicy, leadDays, notes, now, now
    ).run();

    await recordAuditEvent(env.DB, request, 'finance_vendor_saved', `${id} ${name}`);
    const vendor = await env.DB.prepare('SELECT * FROM vendors WHERE id = ?').bind(id).first();
    return jsonResponse({ ok: true, vendor });
  }

  if (action === 'delete_vendor') {
    const id = sanitizeString(String(body.id || ''), 60);
    if (!id) return errorResponse('vendor id is required', 400, 'missing_id');
    await env.DB.prepare('DELETE FROM vendors WHERE id = ?').bind(id).run();
    await recordAuditEvent(env.DB, request, 'finance_vendor_deleted', id);
    return jsonResponse({ ok: true, deleted: id });
  }

  if (action === 'upload_receipt') {
    const check = validateReceiptUpload({
      filename: body.filename,
      mime_type: body.mime_type,
      data_base64: body.data_base64,
    });
    if (!check.ok) return errorResponse(check.error, 400, 'invalid_receipt');
    const id = newShortId('RCP');
    const expenseId = sanitizeString(String(body.expense_id || ''), 80);
    const now = new Date().toISOString();
    await env.DB.prepare(
      `INSERT INTO expense_receipts (id, expense_id, filename, mime_type, size_bytes, data_base64, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    ).bind(id, expenseId, check.filename, check.mime_type, check.size_bytes, check.data_base64, now).run();
    const receiptUrl = `/api/admin/finance?receipt_id=${encodeURIComponent(id)}`;
    if (expenseId) {
      await env.DB.prepare('UPDATE business_expenses SET receipt_url = ?, updated_at = ? WHERE id = ?')
        .bind(receiptUrl, now, expenseId).run();
    }
    await recordAuditEvent(env.DB, request, 'finance_receipt_uploaded', `${id} (${check.size_bytes} bytes)`);
    return jsonResponse({ ok: true, receipt_id: id, receipt_url: receiptUrl, filename: check.filename, size_bytes: check.size_bytes });
  }

  if (action === 'update_sourcing') {
    const orderId = sanitizeString(String(body.order_id || ''), 60);
    const sku = sanitizeString(String(body.sku || ''), 80);
    if (!orderId || !sku) return errorResponse('order_id and sku are required', 400, 'missing_fields');
    const id = `SRC-${orderId}::${sku}`;
    const status = VALID_SOURCING_STATUSES.includes(body.status) ? body.status : 'to_buy';
    const qty = Math.max(1, Math.round(Number(body.qty) || 1));
    const productName = sanitizeString(String(body.product_name || sku), 140);
    const vendorId = sanitizeString(String(body.vendor_id || ''), 60);
    const vendorName = sanitizeString(String(body.vendor_name || ''), 120);
    const vendorSku = sanitizeString(String(body.vendor_sku || ''), 80);
    const wholesalePkr = Math.max(0, Math.round(Number(body.wholesale_cost_pkr) || 0));
    const inboundPkr = Math.max(0, Math.round(Number(body.inbound_pickup_pkr) || 0));
    const expenseId = sanitizeString(String(body.expense_id || ''), 80);
    const notes = sanitizeString(String(body.notes || ''), 240);
    const now = new Date().toISOString();

    await env.DB.prepare(
      `INSERT INTO order_sourcing
        (id, order_id, sku, product_name, qty, vendor_id, vendor_name, vendor_sku,
         wholesale_cost_pkr, inbound_pickup_pkr, status, expense_id, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         vendor_id = CASE WHEN excluded.vendor_id != '' THEN excluded.vendor_id ELSE order_sourcing.vendor_id END,
         vendor_name = CASE WHEN excluded.vendor_name != '' THEN excluded.vendor_name ELSE order_sourcing.vendor_name END,
         vendor_sku = CASE WHEN excluded.vendor_sku != '' THEN excluded.vendor_sku ELSE order_sourcing.vendor_sku END,
         wholesale_cost_pkr = CASE WHEN excluded.wholesale_cost_pkr > 0 THEN excluded.wholesale_cost_pkr ELSE order_sourcing.wholesale_cost_pkr END,
         inbound_pickup_pkr = CASE WHEN excluded.inbound_pickup_pkr > 0 THEN excluded.inbound_pickup_pkr ELSE order_sourcing.inbound_pickup_pkr END,
         expense_id = CASE WHEN excluded.expense_id != '' THEN excluded.expense_id ELSE order_sourcing.expense_id END,
         notes = excluded.notes,
         updated_at = excluded.updated_at`
    ).bind(
      id, orderId, sku, productName, qty, vendorId, vendorName, vendorSku,
      wholesalePkr, inboundPkr, status, expenseId, notes, now
    ).run();
    await recordAuditEvent(env.DB, request, 'finance_sourcing_updated', `${orderId} ${sku} -> ${status}`);
    return jsonResponse({ ok: true, id, status });
  }

  if (action === 'pay_vendor_and_log') {
    const orderId = sanitizeString(String(body.order_id || ''), 60);
    const sku = sanitizeString(String(body.sku || ''), 80);
    if (!orderId || !sku) return errorResponse('order_id and sku are required', 400, 'missing_fields');
    const qty = Math.max(1, Math.round(Number(body.qty) || 1));
    const vendorId = sanitizeString(String(body.vendor_id || ''), 60);
    const vendor = vendorId ? await env.DB.prepare('SELECT * FROM vendors WHERE id = ?').bind(vendorId).first() : null;
    const vendorName = sanitizeString(String(body.vendor_name || vendor?.name || ''), 120) || 'Wholesale Supplier';
    const vendorSku = sanitizeString(String(body.vendor_sku || ''), 80);
    const productName = sanitizeString(String(body.product_name || sku), 140);
    const vendorTaxStatus = VALID_TAX_STATUSES.includes(body.vendor_tax_status || vendor?.tax_status)
      ? (body.vendor_tax_status || vendor?.tax_status)
      : 'cnic';
    const vendorIdNo = sanitizeString(String(body.vendor_id_no || vendor?.tax_id_no || ''), 40);
    const paymentMethod = VALID_PAYMENT_METHODS.includes(body.payment_method || vendor?.payment_method)
      ? (body.payment_method || vendor?.payment_method)
      : 'bank';
    const paymentRef = sanitizeString(String(body.payment_ref || vendor?.payment_account || ''), 100);
    const wholesaleUnit = Math.max(0, Math.round(Number(body.wholesale_cost_pkr) || 0));
    const inboundUnit = Math.max(0, Math.round(Number(body.inbound_pickup_pkr) || 0));
    const totalPaid = Math.round(Number(body.amount_pkr) || (wholesaleUnit + inboundUnit) * qty);
    if (totalPaid <= 0) return errorResponse('Enter a positive wholesale amount before logging payment', 400, 'invalid_amount');
    const receiptUrl = sanitizeString(String(body.receipt_url || ''), 300);

    const deductInfo = computeDeductibleInfo({
      category: 'wholesale',
      vendor_tax_status: vendorTaxStatus,
      payment_method: paymentMethod,
      amount_pkr: totalPaid,
    });
    const expId = newExpenseId();
    const now = new Date().toISOString();
    const today = now.slice(0, 10);
    const desc = sanitizeString(
      `Dropship sourcing (${qty}x ${productName}${vendorSku ? ' / Vendor code ' + vendorSku : ''}) for ${orderId}`,
      300
    );

    await env.DB.prepare(
      `INSERT INTO business_expenses
        (id, expense_date, category, vendor_name, vendor_tax_status, vendor_id_no,
         payment_method, payment_ref, description, amount_pkr, deductible_pct,
         order_id, sku, receipt_url, created_at, updated_at)
       VALUES (?, ?, 'wholesale', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).bind(
      expId, today, vendorName, vendorTaxStatus, vendorIdNo,
      paymentMethod, paymentRef, desc, totalPaid, deductInfo.deductible_pct,
      orderId, sku, receiptUrl, now, now
    ).run();

    const srcId = `SRC-${orderId}::${sku}`;
    const newStatus = VALID_SOURCING_STATUSES.includes(body.status) ? body.status : 'ordered';
    await env.DB.prepare(
      `INSERT INTO order_sourcing
        (id, order_id, sku, product_name, qty, vendor_id, vendor_name, vendor_sku,
         wholesale_cost_pkr, inbound_pickup_pkr, status, expense_id, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)
       ON CONFLICT(id) DO UPDATE SET
         status = excluded.status,
         expense_id = excluded.expense_id,
         vendor_id = CASE WHEN excluded.vendor_id != '' THEN excluded.vendor_id ELSE order_sourcing.vendor_id END,
         vendor_name = excluded.vendor_name,
         wholesale_cost_pkr = excluded.wholesale_cost_pkr,
         inbound_pickup_pkr = excluded.inbound_pickup_pkr,
         updated_at = excluded.updated_at`
    ).bind(
      srcId, orderId, sku, productName, qty, vendorId, vendorName, vendorSku,
      wholesaleUnit, inboundUnit, newStatus, expId, now
    ).run();

    await recordAuditEvent(env.DB, request, 'finance_vendor_paid', `${orderId} ${sku} Rs ${totalPaid} (${expId})`);
    return jsonResponse({ ok: true, expense_id: expId, sourcing_id: srcId, status: newStatus, deductibility: deductInfo });
  }

  if (action === 'import_courier_csv' || action === 'import_safepay_csv') {
    const csvText = String(body.csv_text || '');
    if (!csvText.trim()) return errorResponse('csv_text is required', 400, 'missing_csv');
    const batchLabel = sanitizeString(String(body.batch_label || ''), 80) || new Date().toISOString().slice(0, 10);
    const [ordersRes, costingsRes] = await Promise.all([
      env.DB.prepare(
        `SELECT id, status, subtotal, shipping_fee, discount, total, payment_type, tracking_number, items, created_at
         FROM orders ORDER BY created_at DESC LIMIT 1000`
      ).all(),
      env.DB.prepare('SELECT * FROM product_costings LIMIT 500').all().catch(() => ({ results: [] })),
    ]);
    const orders = (ordersRes && ordersRes.results) || [];
    const costings = (costingsRes && costingsRes.results) || [];
    const settings = await getFinanceSettings(env.DB);

    const rows = action === 'import_courier_csv'
      ? reconcileCourierCsv(csvText, orders, costings)
      : reconcileSafepayCsv(csvText, orders, settings);

    if (!rows.length) return errorResponse('No data rows found in CSV (need header row + at least 1 row)', 400, 'empty_csv');

    const now = new Date().toISOString();
    for (const r of rows) {
      const id = newShortId(action === 'import_courier_csv' ? 'RCN-C' : 'RCN-S');
      await env.DB.prepare(
        `INSERT INTO reconciliation_entries
          (id, source, batch_label, order_id, tracking_number, expected_pkr, actual_pkr, variance_pkr, flag, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).bind(id, r.source, batchLabel, r.order_id, r.tracking_number, r.expected_pkr, r.actual_pkr, r.variance_pkr, r.flag, r.detail, now).run();
    }

    const flagged = rows.filter((r) => r.flag !== 'ok').length;
    await recordAuditEvent(env.DB, request, `finance_${action}`, `${rows.length} rows (${flagged} flagged)`);
    return jsonResponse({ ok: true, imported: rows.length, flagged, rows });
  }

  if (action === 'clear_reconciliations') {
    const source = String(body.source || '').trim();
    if (source === 'courier' || source === 'safepay') {
      await env.DB.prepare('DELETE FROM reconciliation_entries WHERE source = ?').bind(source).run();
    } else {
      await env.DB.prepare('DELETE FROM reconciliation_entries').run();
    }
    return jsonResponse({ ok: true });
  }

  if (action === 'save_costing') {
    const sku = sanitizeString(String(body.sku || ''), 80);
    const productName = sanitizeString(String(body.product_name || ''), 140);
    if (!sku || !productName) return errorResponse('sku and product_name are required', 400, 'missing_fields');
    const settings = await getFinanceSettings(env.DB);
    const sourcingType = body.sourcing_type === 'wholesale' ? 'wholesale' : 'inhouse';
    const vendorId = sanitizeString(String(body.vendor_id || ''), 60);
    const vendorName = sanitizeString(String(body.vendor_name || ''), 120);
    const vendorSku = sanitizeString(String(body.vendor_sku || ''), 80);
    const vendorTaxStatus = VALID_TAX_STATUSES.includes(body.vendor_tax_status) ? body.vendor_tax_status : 'cnic';
    const paymentMode = ['card', 'wallet', 'blended'].includes(body.payment_mode) ? body.payment_mode : 'card';
    const num = (v) => Math.max(0, Math.round(Number(v) || 0));
    const costPkr = num(body.cost_pkr);
    const karigarPkr = num(body.karigar_pkr);
    const finishingPkr = num(body.finishing_pkr);
    const packagingPkr = num(body.packaging_pkr);
    const inboundPickupPkr = num(body.inbound_pickup_pkr);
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
      inbound_pickup_pkr: inboundPickupPkr,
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
        (sku, product_name, sourcing_type, vendor_id, vendor_name, vendor_sku,
         cost_pkr, karigar_pkr, finishing_pkr, packaging_pkr, inbound_pickup_pkr,
         ads_pkr, courier_charged_pkr, courier_actual_pkr, return_buffer_pct, vendor_tax_status,
         selling_price_pkr, net_profit_pkr, margin_pct, notes, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(sku) DO UPDATE SET
         product_name = excluded.product_name,
         sourcing_type = excluded.sourcing_type,
         vendor_id = excluded.vendor_id,
         vendor_name = excluded.vendor_name,
         vendor_sku = excluded.vendor_sku,
         cost_pkr = excluded.cost_pkr,
         karigar_pkr = excluded.karigar_pkr,
         finishing_pkr = excluded.finishing_pkr,
         packaging_pkr = excluded.packaging_pkr,
         inbound_pickup_pkr = excluded.inbound_pickup_pkr,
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
      sku, productName, sourcingType, vendorId, vendorName, vendorSku,
      costPkr, karigarPkr, finishingPkr, packagingPkr, inboundPickupPkr,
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
