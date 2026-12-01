/**
 * GET /api/stock?skus=SKU1,SKU2,...
 *
 * Availability lookup for the storefront size selector and quick-shop cards.
 * Reads the D1 `stock` table (sku, quantity_available) seeded by scripts/seed-d1.js.
 *
 * Graceful degradation: when D1 is not bound (local dev before `wrangler d1 create`
 * + uncommenting the binding in wrangler.toml), returns stock: null and the client
 * falls back to the generic "Availability confirmed when your order is reviewed" note.
 *
 * Never exposes more than quantities; read-only, no auth required.
 */

const MAX_SKUS = 50;

/** Parse and sanitize a comma-separated sku list. Exported for tests. */
export function parseSkus(raw) {
  if (!raw) return [];
  return [...new Set(
    raw.split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0 && s.length <= 64)
  )].slice(0, MAX_SKUS);
}

/** Parse parallel comma-separated skus and optional qtys. Exported for tests. */
export function parseSkuQtys(rawSkus, rawQtys) {
  if (!rawSkus) return { skus: [], qtys: {}, hasQtys: false };
  const skuList = rawSkus.split(',').map((s) => s.trim());
  const hasQtys = typeof rawQtys === 'string' && rawQtys.trim().length > 0;
  const qtyList = hasQtys ? rawQtys.split(',').map((q) => Number.parseInt(q.trim(), 10)) : [];
  const skus = [];
  const qtys = {};
  const seen = new Set();
  for (let i = 0; i < skuList.length && skus.length < MAX_SKUS; i++) {
    const sku = skuList[i];
    if (!sku || sku.length > 64 || seen.has(sku)) continue;
    seen.add(sku);
    skus.push(sku);
    if (hasQtys) {
      const q = qtyList[i];
      qtys[sku] = Number.isInteger(q) && q >= 1 ? q : 1;
    }
  }
  return { skus, qtys, hasQtys };
}

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}

/**
 * Shoppers see a status, not a count (KNOWN_ISSUES #22).
 * 0 = out, 1 to 3 = low, more than 3 = in_stock.
 */
export function stockStatus(quantity) {
  const n = Number(quantity) || 0;
  if (n <= 0) return 'out';
  if (n <= 3) return 'low';
  return 'in_stock';
}

/**
 * Check whether a requested bag quantity fits available stock without exposing the count.
 * Returns 'out' | 'exceeds' | 'at_limit' | 'ok'.
 */
export function availabilityStatus(quantity, requestedQty) {
  const avail = Number(quantity) || 0;
  const req = Number(requestedQty) || 1;
  if (avail <= 0) return 'out';
  if (req > avail) return 'exceeds';
  if (req === avail) return 'at_limit';
  return 'ok';
}

export async function onRequestGet(context) {
  const { env } = context;
  const url = context.url || new URL(context.request.url);

  const { skus, qtys, hasQtys } = parseSkuQtys(url.searchParams.get('skus'), url.searchParams.get('qtys'));
  if (skus.length === 0) {
    return jsonResponse({ ok: false, error: 'skus parameter is required', code: 'missing_skus' }, 400);
  }

  // D1 not bound yet (see wrangler.toml) — tell the client to fall back.
  if (!env || !env.DB) {
    return jsonResponse({ ok: true, stock: null, availability: null, reason: 'stock_unavailable' });
  }

  try {
    const placeholders = skus.map(() => '?').join(',');
    const stmt = env.DB.prepare(
      `SELECT sku, quantity_available FROM stock WHERE sku IN (${placeholders})`
    ).bind(...skus);
    const { results } = await stmt.all();

    const quantities = Object.fromEntries(skus.map((sku) => [sku, 0]));
    for (const row of results || []) {
      quantities[row.sku] = Number(row.quantity_available) || 0;
    }

    const stock = {};
    for (const sku of skus) {
      stock[sku] = stockStatus(quantities[sku]);
    }

    if (!hasQtys) {
      return jsonResponse({ ok: true, stock });
    }

    const availability = {};
    for (const sku of skus) {
      availability[sku] = availabilityStatus(quantities[sku], qtys[sku]);
    }
    return jsonResponse({ ok: true, stock, availability });
  } catch (err) {
    // Missing table or transient DB error — degrade gracefully.
    return jsonResponse({ ok: true, stock: null, availability: null, reason: 'stock_unavailable' });
  }
}
