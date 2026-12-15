/**
 * Printable Parcel Packing Slip & Dispatch Label builder for AASRA.
 *
 * Unlike customer invoices (/api/invoice), parcel slips include the full
 * street address and full phone number for the courier rider, a bold
 * "PREPAID — DO NOT COLLECT CASH" banner, and a packing SKU checklist.
 */

import { invoiceConfig } from './invoice.js';
import { generateCspNonce } from './security.js';

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseItems(itemsJson) {
  let arr = [];
  try {
    arr = typeof itemsJson === 'string' ? JSON.parse(itemsJson || '[]') : itemsJson;
  } catch {}
  return Array.isArray(arr) ? arr : [];
}

function moneyPKR(n) {
  return `Rs ${Math.round(Number(n) || 0).toLocaleString('en-PK')}`;
}

export function buildPackingSlipsHtml(orders, { layout = 'a4', env = {}, financeSettings = null } = {}) {
  const cleanLayout = layout === 'thermal' ? 'thermal' : 'a4';
  const cfg = invoiceConfig(env);
  const senderAddress = (financeSettings && financeSettings.business_address) || cfg.businessAddress || 'Online Atelier, Pakistan';
  const senderPhone = cfg.businessPhone || (financeSettings && financeSettings.business_phone) || '';
  const senderEmail = cfg.businessEmail || 'orders@aasra.shop';
  const nonce = generateCspNonce();

  const cardsHtml = (orders || []).map((order) => {
    const items = parseItems(order.items);
    const totalPieces = items.reduce((sum, it) => sum + Math.max(1, Number(it.qty || it.quantity || 1)), 0);
    const isCod = order.payment_type === 'cod';
    const orderDate = order.created_at ? new Date(order.created_at).toLocaleDateString('en-PK') : '';

    const itemRows = items.map((it) => {
      const qty = Math.max(1, Number(it.qty || it.quantity || 1));
      return `
        <tr>
          <td class="chk"><span class="box"></span></td>
          <td>${escapeHtml(it.name || it.sku || 'Garment')}</td>
          <td class="mono">${escapeHtml(it.sku || '—')}</td>
          <td class="num"><strong>${qty}</strong></td>
        </tr>
      `;
    }).join('');

    return `
      <article class="slip">
        <header class="slip-head">
          <div>
            <div class="brand">${escapeHtml(cfg.businessName || 'AASRA')}</div>
            <div class="sub">Parcel Packing Slip &amp; Dispatch Label</div>
          </div>
          <div class="ord-box">
            <div class="lbl">Order Reference</div>
            <div class="ord-id mono">${escapeHtml(order.id)}</div>
            <div class="muted">${escapeHtml(orderDate)} · ${totalPieces} pc${totalPieces === 1 ? '' : 's'}</div>
          </div>
        </header>

        <div class="pay-banner ${isCod ? 'is-cod' : 'is-prepaid'}">
          ${isCod
            ? `COD — COLLECT ${escapeHtml(moneyPKR(order.total))}`
            : 'PREPAID ONLINE — DO NOT COLLECT CASH (Rs 0 COD)'}
        </div>

        <div class="addr-grid">
          <div class="addr-card ship-to">
            <div class="lbl">Deliver To (Customer)</div>
            <div class="name">${escapeHtml(order.customer_name)}</div>
            <div class="phone mono">${escapeHtml(order.phone)}</div>
            <div class="street">${escapeHtml(order.address)}</div>
            <div class="city"><strong>${escapeHtml(order.city)}</strong>, Pakistan</div>
          </div>
          <div class="addr-card ship-from">
            <div class="lbl">Return / From</div>
            <div class="name">${escapeHtml(cfg.businessName || 'AASRA')}</div>
            <div>${escapeHtml(senderAddress)}</div>
            ${senderPhone ? `<div class="mono">${escapeHtml(senderPhone)}</div>` : ''}
            <div>${escapeHtml(senderEmail)}</div>
            ${order.courier || order.tracking_number
              ? `<div class="cour"><strong>Courier:</strong> ${escapeHtml(order.courier || 'TCS')}${order.tracking_number ? ` · <span class="mono">${escapeHtml(order.tracking_number)}</span>` : ''}</div>`
              : `<div class="cour muted">Courier: ${escapeHtml(order.courier || 'Pending booking')}</div>`}
          </div>
        </div>

        ${order.notes ? `<div class="note"><strong>Customer Note:</strong> ${escapeHtml(order.notes)}</div>` : ''}

        <table class="pack-table">
          <thead>
            <tr>
              <th class="chk">Pack</th>
              <th>Item</th>
              <th>SKU / Size</th>
              <th class="num">Qty</th>
            </tr>
          </thead>
          <tbody>
            ${itemRows || '<tr><td colspan="4" class="muted">No items recorded</td></tr>'}
          </tbody>
        </table>

        <footer class="slip-foot">
          <span>Order Total: ${escapeHtml(moneyPKR(order.total))} (Prepaid)</span>
          <span>Packed By: ____________</span>
          <span>Thank you for trusting AASRA</span>
        </footer>
      </article>
    `;
  }).join('');

  return {
    nonce,
    html: `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="robots" content="noindex, nofollow" />
<title>AASRA Parcel Slips (${orders.length})</title>
<style>
  @page {
    size: ${cleanLayout === 'thermal' ? '100mm 150mm' : 'A4 portrait'};
    margin: ${cleanLayout === 'thermal' ? '5mm' : '12mm'};
  }
  * { box-sizing: border-box; }
  body {
    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
    color: #111;
    background: #f5f3ee;
    margin: 0;
    padding: 16px;
    font-size: ${cleanLayout === 'thermal' ? '10px' : '12px'};
    line-height: 1.4;
  }
  .toolbar {
    max-width: ${cleanLayout === 'thermal' ? '420px' : '780px'};
    margin: 0 auto 14px;
    display: flex;
    gap: 8px;
    flex-wrap: wrap;
    align-items: center;
    justify-content: space-between;
    background: #fff;
    border: 1px solid #ddd6ca;
    padding: 10px 14px;
    border-radius: 8px;
  }
  .btn {
    border: 1px solid #181615;
    background: #181615;
    color: #fff;
    padding: 7px 14px;
    border-radius: 6px;
    font-size: 12px;
    font-weight: 600;
    cursor: pointer;
    text-decoration: none;
  }
  .btn-ghost {
    background: #fff;
    color: #181615;
  }
  .slips-wrap {
    max-width: ${cleanLayout === 'thermal' ? '390px' : '780px'};
    margin: 0 auto;
    display: flex;
    flex-direction: column;
    gap: 16px;
  }
  .slip {
    background: #fff;
    border: 1.5px solid #111;
    padding: ${cleanLayout === 'thermal' ? '10px' : '16px 18px'};
    page-break-after: always;
    break-after: page;
  }
  .slip:last-child {
    page-break-after: auto;
    break-after: auto;
  }
  .slip-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    border-bottom: 1.5px solid #111;
    padding-bottom: 8px;
    margin-bottom: 10px;
  }
  .brand {
    font-family: Georgia, 'Times New Roman', serif;
    font-size: ${cleanLayout === 'thermal' ? '18px' : '22px'};
    letter-spacing: 0.1em;
    font-weight: 700;
  }
  .sub { font-size: 10px; color: #555; text-transform: uppercase; letter-spacing: 0.08em; }
  .ord-box { text-align: right; }
  .ord-id { font-size: ${cleanLayout === 'thermal' ? '13px' : '15px'}; font-weight: 700; }
  .lbl { font-size: 9px; text-transform: uppercase; letter-spacing: 0.09em; color: #555; font-weight: 700; margin-bottom: 2px; }
  .pay-banner {
    text-align: center;
    font-weight: 800;
    letter-spacing: 0.05em;
    padding: ${cleanLayout === 'thermal' ? '5px 8px' : '7px 10px'};
    border: 1.5px solid #111;
    margin-bottom: 10px;
    font-size: ${cleanLayout === 'thermal' ? '11px' : '12px'};
  }
  .is-prepaid { background: #111; color: #fff; }
  .is-cod { background: #fff3cd; color: #111; }
  .addr-grid {
    display: grid;
    grid-template-columns: ${cleanLayout === 'thermal' ? '1fr' : '1.35fr 1fr'};
    gap: 10px;
    margin-bottom: 10px;
  }
  .addr-card {
    border: 1px solid #999;
    padding: 8px 10px;
  }
  .addr-card .name { font-size: ${cleanLayout === 'thermal' ? '13px' : '15px'}; font-weight: 700; }
  .addr-card .phone { font-size: ${cleanLayout === 'thermal' ? '12px' : '13px'}; font-weight: 700; margin: 2px 0; }
  .addr-card .street { margin-top: 3px; }
  .cour { margin-top: 6px; padding-top: 5px; border-top: 1px dashed #ccc; font-size: 11px; }
  .note {
    background: #f8f6f2;
    border: 1px solid #ccc;
    padding: 6px 8px;
    margin-bottom: 10px;
    font-size: 11px;
  }
  .pack-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 10px;
  }
  .pack-table th, .pack-table td {
    border-bottom: 1px solid #ccc;
    padding: 5px 4px;
    text-align: left;
  }
  .pack-table th {
    border-bottom: 1.5px solid #111;
    font-size: 9px;
    text-transform: uppercase;
    letter-spacing: 0.08em;
  }
  .chk { width: 28px; text-align: center !important; }
  .box { display: inline-block; width: 12px; height: 12px; border: 1.5px solid #111; vertical-align: middle; }
  .num { text-align: right !important; width: 42px; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
  .muted { color: #555; }
  .slip-foot {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    flex-wrap: wrap;
    border-top: 1px dashed #888;
    padding-top: 7px;
    font-size: 10px;
    color: #333;
  }
  @media print {
    body { background: #fff; padding: 0; }
    .no-print { display: none !important; }
    .slips-wrap { max-width: none; gap: 0; }
    .slip { border: 1.5px solid #000; margin: 0; }
  }
</style>
</head>
<body>
  <div class="toolbar no-print">
    <div><strong>${orders.length} Parcel Slip${orders.length === 1 ? '' : 's'}</strong> · Layout: ${cleanLayout === 'thermal' ? '4×6 Thermal' : 'A4'}</div>
    <div style="display:flex; gap:8px;">
      <button type="button" id="print-slips-btn" class="btn">Print Now</button>
    </div>
  </div>
  <div class="slips-wrap">
    ${cardsHtml || '<div class="slip"><p>No matching orders found.</p></div>'}
  </div>
  <script nonce="${nonce}">
    document.getElementById('print-slips-btn')?.addEventListener('click', function () { window.print(); });
  </script>
</body>
</html>`,
  };
}
