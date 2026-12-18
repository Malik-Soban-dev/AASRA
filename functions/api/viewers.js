/**
 * GET / POST /api/viewers
 *
 * Tracks live concurrent product page viewers in D1 (`product_viewers`) and
 * blends with the Storefront Options `viewer_counter` config:
 *   - mode: 'live'      -> real active viewers only
 *   - mode: 'simulated' -> deterministic natural baseline within [min, max]
 *   - mode: 'both'      -> fluctuates within [min, max] by default, and switches to
 *                          pure real live count once real viewers exceed `max`
 */
import { normalizeStorefrontConfig, resolveEffectiveStorefrontConfig } from '../lib/storefront.js';

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate',
    },
  });
}

function cleanSlug(val) {
  return String(val || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/g, '')
    .slice(0, 120);
}

function cleanViewerId(val) {
  const s = String(val || '').trim().replace(/[^a-zA-Z0-9_-]/g, '');
  if (s.length >= 6 && s.length <= 64) return s;
  return 'v_' + Math.random().toString(36).slice(2, 12);
}

/**
 * Deterministic-yet-organic pseudo-random number in [min, max] keyed by slug
 * and a 20-second time bucket so consecutive polls don't jump erratically.
 */
export function computeSimulatedCount(slug, min, max, nowSec) {
  const lo = Math.max(0, Math.min(min, max));
  const hi = Math.max(lo, Math.max(min, max));
  if (hi <= lo) return lo;
  const bucket = Math.floor(nowSec / 20);
  const key = `${slug}:${bucket}`;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const span = hi - lo + 1;
  return lo + (Math.abs(h) % span);
}

async function ensureViewerTable(db) {
  try {
    await db
      .prepare(
        `CREATE TABLE IF NOT EXISTS product_viewers (
          slug TEXT NOT NULL,
          viewer_id TEXT NOT NULL,
          last_seen INTEGER NOT NULL,
          PRIMARY KEY (slug, viewer_id)
        )`
      )
      .run();
  } catch {}
}

async function loadViewerConfig(db) {
  const fallback = normalizeStorefrontConfig({}).viewer_counter;
  if (!db) return fallback;
  try {
    const res = await db.prepare('SELECT id, config_json FROM storefront_layout').all();
    const resolved = resolveEffectiveStorefrontConfig(res?.results || [], { previewDraft: false });
    return resolved?.config?.viewer_counter || fallback;
  } catch {
    return fallback;
  }
}

async function handleViewers({ request, env }) {
  const url = new URL(request.url);
  let slug = cleanSlug(url.searchParams.get('slug'));
  let vid = url.searchParams.get('vid') || '';

  if (request.method === 'POST') {
    try {
      const body = await request.json();
      if (body?.slug) slug = cleanSlug(body.slug);
      if (body?.vid) vid = String(body.vid);
    } catch {}
  }

  if (!slug) {
    return json({ ok: false, error: 'slug is required' }, 400);
  }

  const viewerId = cleanViewerId(vid);
  const nowSec = Math.floor(Date.now() / 1000);
  const cfg = await loadViewerConfig(env?.DB);

  if (!cfg.enabled) {
    return json({
      ok: true,
      enabled: false,
      mode: cfg.mode,
      slug,
      live_count: 0,
      simulated_count: 0,
      display_count: 0,
      min: cfg.min,
      max: cfg.max,
      label: cfg.label,
    });
  }

  const windowSec = Math.max(30, Math.min(900, Number(cfg.window_sec) || 180));
  const cutoff = nowSec - windowSec;
  const pruneCutoff = nowSec - Math.max(windowSec * 2, 600);
  let liveCount = 1;

  if (env?.DB && cfg.mode !== 'simulated') {
    const runPresence = async () => {
      await env.DB
        .prepare(
          `INSERT INTO product_viewers (slug, viewer_id, last_seen)
           VALUES (?, ?, ?)
           ON CONFLICT(slug, viewer_id) DO UPDATE SET last_seen = excluded.last_seen`
        )
        .bind(slug, viewerId, nowSec)
        .run();
      await env.DB.prepare('DELETE FROM product_viewers WHERE last_seen < ?').bind(pruneCutoff).run();
      const row = await env.DB
        .prepare('SELECT COUNT(*) AS cnt FROM product_viewers WHERE slug = ? AND last_seen >= ?')
        .bind(slug, cutoff)
        .first();
      return Math.max(1, Number(row?.cnt) || 1);
    };
    try {
      liveCount = await runPresence();
    } catch {
      await ensureViewerTable(env.DB);
      try {
        liveCount = await runPresence();
      } catch {
        liveCount = 1;
      }
    }
  } else if (cfg.mode === 'simulated') {
    liveCount = 0;
  }

  const simulatedCount = cfg.mode === 'live' ? 0 : computeSimulatedCount(slug, cfg.min, cfg.max, nowSec);

  let displayCount = 0;
  let isLiveOverride = false;
  if (cfg.mode === 'live') {
    displayCount = liveCount;
    isLiveOverride = true;
  } else if (cfg.mode === 'simulated') {
    displayCount = simulatedCount;
  } else {
    // 'both': constantly fluctuates inside [min, max] by default, and switches to
    // the exact real live count once real active viewers exceed `max`.
    if (cfg.max <= 0 || liveCount > cfg.max) {
      displayCount = liveCount;
      isLiveOverride = true;
    } else {
      displayCount = Math.max(liveCount, simulatedCount);
    }
  }

  return json({
    ok: true,
    enabled: true,
    mode: cfg.mode,
    slug,
    live_count: liveCount,
    simulated_count: simulatedCount,
    display_count: displayCount,
    is_live_override: isLiveOverride,
    min: cfg.min,
    max: cfg.max,
    window_sec: windowSec,
    label: cfg.label,
  });
}

export async function onRequestGet(context) {
  return handleViewers(context);
}

export async function onRequestPost(context) {
  return handleViewers(context);
}
