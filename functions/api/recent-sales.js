/**
 * GET /api/recent-sales
 *
 * Returns recent purchase notifications for the storefront toast widget,
 * combining real D1 orders with simulated/dummy purchases on active listed
 * products depending on `sales_toast` settings in `storefront_layout`:
 *   - mode: 'live'      -> real confirmed/paid D1 orders only
 *   - mode: 'simulated' -> dummy purchases generated from active listed products
 *   - mode: 'both'      -> prioritizes real recent orders; blends dummy sales on
 *                          listed products until 5+ real orders exist in window
 */
import { normalizeStorefrontConfig, resolveEffectiveStorefrontConfig } from '../lib/storefront.js';
import { syncCatalogFromDb } from '../lib/pricing.js';
import defaultProductsData from '../../data/products.json' with { type: 'json' };

const BASE_PRODUCT_SLUGS = new Set(
  (((defaultProductsData && defaultProductsData.default) || defaultProductsData)?.products || [])
    .map((p) => p?.slug)
    .filter(Boolean)
);

function resolveProductUrl(slug) {
  return BASE_PRODUCT_SLUGS.has(slug)
    ? `/product/${encodeURIComponent(slug)}`
    : `/item?slug=${encodeURIComponent(slug)}`;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

const SIM_BUYERS = [
  { name: 'Ayesha K.', city: 'Lahore' },
  { name: 'Zainab M.', city: 'Karachi' },
  { name: 'Hamza R.', city: 'Islamabad' },
  { name: 'Hira T.', city: 'Lahore' },
  { name: 'Saad A.', city: 'Karachi' },
  { name: 'Maham N.', city: 'Rawalpindi' },
  { name: 'Bilal S.', city: 'Islamabad' },
  { name: 'Sana Q.', city: 'Faisalabad' },
  { name: 'Usman F.', city: 'Multan' },
  { name: 'Noor Z.', city: 'Lahore' },
  { name: 'Fawad H.', city: 'Karachi' },
  { name: 'Eman W.', city: 'Peshawar' },
];

export function formatBuyerInitials(fullName) {
  const parts = String(fullName || '')
    .trim()
    .replace(/\s+/g, ' ')
    .split(' ')
    .filter(Boolean);
  if (!parts.length) return 'A shopper';
  const first = parts[0].replace(/[^a-zA-Z'-]/g, '');
  if (!first) return 'A shopper';
  const capFirst = first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
  if (parts.length === 1) return capFirst;
  const lastChar = parts[parts.length - 1].replace(/[^a-zA-Z]/g, '').charAt(0).toUpperCase();
  return lastChar ? `${capFirst} ${lastChar}.` : capFirst;
}

export function formatTimeAgo(isoOrSec, nowMs = Date.now()) {
  let ms = 0;
  if (typeof isoOrSec === 'number') {
    ms = isoOrSec > 1e12 ? isoOrSec : isoOrSec * 1000;
  } else {
    ms = Date.parse(String(isoOrSec || ''));
  }
  if (!Number.isFinite(ms) || ms <= 0) return 'Recently';
  const diffMin = Math.max(0, Math.round((nowMs - ms) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin} min${diffMin === 1 ? '' : 's'} ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr} hour${diffHr === 1 ? '' : 's'} ago`;
  const diffDay = Math.round(diffHr / 24);
  return `${diffDay} day${diffDay === 1 ? '' : 's'} ago`;
}

function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

function resolveProductImage(p) {
  if (!p) return '/images/placeholder.svg';
  const c0 = Array.isArray(p.colors) && p.colors[0];
  if (c0?.image) return c0.image;
  if (Array.isArray(c0?.images) && c0.images[0]) return c0.images[0];
  if (Array.isArray(p.images) && p.images[0]) return p.images[0];
  return '/images/placeholder.svg';
}

export function buildSimulatedSales(products, nowMs = Date.now(), count = 6, minMins = 0, maxMins = 30) {
  const list = (Array.isArray(products) ? products : []).filter(
    (p) => p && p.visible !== false && !p.deleted_at && p.slug && p.name
  );
  if (!list.length) return [];
  const lo = Math.max(0, Math.min(1440, Math.round(Number(minMins) || 0)));
  const hi = Math.max(lo, Math.min(1440, Math.round(Number.isFinite(Number(maxMins)) ? Number(maxMins) : 30)));
  const span = hi - lo + 1;
  const bucket = Math.floor(nowMs / 180000); // rotates every 3 mins
  const total = Math.min(count, Math.max(1, list.length), 8);
  const out = [];
  const usedSlugs = new Set();

  for (let i = 0; i < total; i++) {
    const pIdxBase = hashSeed(`p:${bucket}:${i}`) % list.length;
    let p = list[pIdxBase];
    if (usedSlugs.has(p.slug) && list.length > usedSlugs.size) {
      for (let step = 1; step < list.length; step++) {
        const cand = list[(pIdxBase + step) % list.length];
        if (!usedSlugs.has(cand.slug)) {
          p = cand;
          break;
        }
      }
    }
    usedSlugs.add(p.slug);
    const buyer = SIM_BUYERS[hashSeed(`b:${bucket}:${i}`) % SIM_BUYERS.length];
    const minsAgo = lo + (hashSeed(`t:${bucket}:${i}`) % span);
    out.push({
      id: `sim-${bucket}-${i}`,
      source: 'simulated',
      buyer: buyer.name,
      city: buyer.city,
      product_name: p.name,
      product_slug: p.slug,
      url: resolveProductUrl(p.slug),
      image: resolveProductImage(p),
      price_pkr: Number(p.price_pkr) || 0,
      time_ago: formatTimeAgo(nowMs - minsAgo * 60000, nowMs),
      mins_ago: minsAgo,
    });
  }
  return out;
}

async function loadSalesToastConfig(db) {
  const fallback = normalizeStorefrontConfig({}).sales_toast;
  if (!db) return fallback;
  try {
    const res = await db.prepare('SELECT id, config_json FROM storefront_layout').all();
    const resolved = resolveEffectiveStorefrontConfig(res?.results || [], { previewDraft: false });
    return resolved?.config?.sales_toast || fallback;
  } catch {
    return fallback;
  }
}

async function loadLiveOrders(db, activeProducts, windowHours, nowMs) {
  if (!db) return [];
  const cutoffIso = new Date(nowMs - Math.max(1, windowHours) * 3600 * 1000).toISOString();
  const validStatuses = "('paid', 'packed', 'shipped', 'delivered', 'deposit-paid')";
  let rows = [];
  try {
    const res = await db
      .prepare(
        `SELECT id, customer_name, city, items, created_at
         FROM orders
         WHERE status IN ${validStatuses}
           AND created_at >= ?
           AND deleted_at IS NULL
         ORDER BY created_at DESC
         LIMIT 20`
      )
      .bind(cutoffIso)
      .all();
    rows = res?.results || [];
  } catch {
    try {
      const res = await db
        .prepare(
          `SELECT id, customer_name, city, items, created_at
           FROM orders
           WHERE status IN ${validStatuses}
             AND created_at >= ?
           ORDER BY created_at DESC
           LIMIT 20`
        )
        .bind(cutoffIso)
        .all();
      rows = res?.results || [];
    } catch {
      return [];
    }
  }

  const bySku = new Map();
  const byName = new Map();
  for (const p of activeProducts) {
    if (!p) continue;
    byName.set(String(p.name || '').trim().toLowerCase(), p);
    for (const v of (Array.isArray(p.variants) ? p.variants : [])) {
      if (v?.sku) bySku.set(String(v.sku).trim().toUpperCase(), p);
    }
  }

  const out = [];
  for (const row of rows) {
    let items = [];
    try {
      items = JSON.parse(row.items || '[]');
    } catch {}
    if (!Array.isArray(items) || !items.length) continue;
    let matchedProd = null;
    let matchedItem = items[0];
    for (const it of items) {
      const skuKey = String(it?.sku || '').trim().toUpperCase();
      const nameKey = String(it?.name || '').trim().toLowerCase();
      const found = (skuKey && bySku.get(skuKey)) || (nameKey && byName.get(nameKey));
      if (found) {
        matchedProd = found;
        matchedItem = it;
        break;
      }
    }
    if (!matchedProd) continue;
    const cityClean = String(row.city || '').trim().slice(0, 40) || 'Pakistan';
    out.push({
      id: `live-${row.id}`,
      source: 'live',
      buyer: formatBuyerInitials(row.customer_name),
      city: cityClean,
      product_name: matchedProd.name || matchedItem?.name || 'AASRA Piece',
      product_slug: matchedProd.slug,
      url: resolveProductUrl(matchedProd.slug),
      image: resolveProductImage(matchedProd),
      price_pkr: Number(matchedProd.price_pkr || matchedItem?.unit_price_pkr) || 0,
      time_ago: formatTimeAgo(row.created_at, nowMs),
    });
    if (out.length >= 10) break;
  }
  return out;
}

export async function onRequestGet({ env }) {
  const nowMs = Date.now();
  const cfg = await loadSalesToastConfig(env?.DB);

  if (!cfg.enabled) {
    return json({
      ok: true,
      enabled: false,
      mode: cfg.mode,
      interval_sec: cfg.interval_sec,
      duration_sec: cfg.duration_sec,
      window_hours: cfg.window_hours,
      label: cfg.label,
      live_count: 0,
      simulated_count: 0,
      is_live_only: false,
      sales: [],
    });
  }

  const catalog = await syncCatalogFromDb(env?.DB).catch(() => ({ products: [] }));
  const activeProducts = (catalog?.products || []).filter(
    (p) => p && p.visible !== false && !p.deleted_at
  );

  let liveSales = [];
  if (cfg.mode !== 'simulated') {
    liveSales = await loadLiveOrders(env?.DB, activeProducts, cfg.window_hours, nowMs);
  }

  let simSales = [];
  if (cfg.mode === 'simulated') {
    simSales = buildSimulatedSales(activeProducts, nowMs, 8, cfg.sim_min_mins, cfg.sim_max_mins);
  } else if (cfg.mode === 'both' && liveSales.length < 5) {
    const liveSlugs = new Set(liveSales.map((s) => s.product_slug));
    const otherProducts = activeProducts.filter((p) => !liveSlugs.has(p.slug));
    simSales = buildSimulatedSales(
      otherProducts.length ? otherProducts : activeProducts,
      nowMs,
      6 - liveSales.length,
      cfg.sim_min_mins,
      cfg.sim_max_mins
    );
  }

  const sales = cfg.mode === 'live'
    ? liveSales
    : cfg.mode === 'simulated'
      ? simSales
      : [...liveSales, ...simSales];

  return json({
    ok: true,
    enabled: true,
    mode: cfg.mode,
    interval_sec: cfg.interval_sec,
    duration_sec: cfg.duration_sec,
    window_hours: cfg.window_hours,
    sim_min_mins: cfg.sim_min_mins,
    sim_max_mins: cfg.sim_max_mins,
    label: cfg.label,
    live_count: liveSales.length,
    simulated_count: simSales.length,
    is_live_only: cfg.mode === 'live' || (cfg.mode === 'both' && liveSales.length >= 5),
    sales,
  });
}
